// Thin wrapper around Ollama's local HTTP API (/api/chat), used from the
// extension host. Supports streaming so the webview can show tokens as they
// arrive. Tool-calling is implemented ourselves via prompting (see
// systemPrompt.cjs) so this works with any chat-capable model, not just ones
// with "native" function calling.

'use strict';

const CONNECT_RETRIES = 1; // one retry beyond the initial attempt, for transient connection hiccups only
const RETRY_DELAY_MS = 400;
const IDLE_TIMEOUT_MS = 90_000;
// Before the first byte the model may still be loading from disk and
// evaluating a long prompt on CPU, which legitimately takes longer than any
// gap between two streamed tokens.
const FIRST_BYTE_TIMEOUT_MS = 180_000;

// Room left for the model's own reply on top of the prompt budget. A
// write_file of a whole module is the largest thing a reply carries.
const REPLY_HEADROOM_TOKENS = 4096;
const MIN_NUM_CTX = 8192;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The context window to ask Ollama for.
 *
 * Without an explicit num_ctx Ollama uses its own default (4096 on a small
 * GPU), regardless of how much history Cortex decided to send — the prompt
 * is then silently cut from the front, and the first thing lost is the tool
 * protocol in the system prompt. Sizing the window from the same budget the
 * context manager trims to keeps the two in agreement. Rounded to 1024 so
 * small budget tweaks don't force a model reload every request.
 *
 * @param {number} [budgetTokens]
 * @param {number} [explicit] user override (cortex.numCtx); 0/undefined = derive
 */
function numCtxFor(budgetTokens, explicit) {
  if (explicit && explicit > 0) return Math.floor(explicit);
  if (!budgetTokens || budgetTokens <= 0) return undefined;
  return Math.max(MIN_NUM_CTX, Math.ceil((budgetTokens + REPLY_HEADROOM_TOKENS) / 1024) * 1024);
}

function stalledError(ms) {
  // Deliberately NOT named AbortError: callers treat that as "the user
  // pressed Stop" and end the turn silently, which would make a stalled
  // model look identical to a cancelled one — silence, with no explanation.
  return Object.assign(
    new Error(
      `Ollama stopped responding (no output for ${ms / 1000}s). The model may be overloaded or still loading — try again, or switch models.`
    ),
    { name: 'TimeoutError' }
  );
}

/**
 * @param {object} opts
 * @param {string} opts.host
 * @param {string} opts.model
 * @param {Array<{role:string, content:string}>} opts.messages
 * @param {number} [opts.temperature]
 * @param {number} [opts.numCtx]        context window to request (see numCtxFor)
 * @param {'auto'|'on'|'off'} [opts.thinking]  whether a reasoning model reasons first (see thinkFlag); omitted = the model's own default
 * @param {(chunk: string) => void} [opts.onToken] called with each incremental token as it streams in
 * @param {(chunk: string) => void} [opts.onThinking] reasoning tokens from thinking models (never part of the reply)
 * @param {Array<object>} [opts.tools]   native tool definitions; when given, calls arrive through onToolCalls
 * @param {(calls: Array<{function: {name: string, arguments: object}}>) => void} [opts.onToolCalls]
 * @param {(usage: {promptTokens: number, completionTokens: number, totalDurationMs: number, generateMs?: number}) => void} [opts.onUsage]
 * @param {AbortSignal} [opts.signal]
 * @param {(message: string) => void} [opts.logFn] optional diagnostic sink — never throws, never required
 * @returns {Promise<string>} the full assistant message content
 */
async function chat({ host, model, messages, temperature = 0.2, numCtx, thinking, tools, onToolCalls, onToken, onThinking, onUsage, signal, logFn }) {
  // Idle watchdog: if the model stalls mid-generation (no bytes for 90s —
  // common with an overloaded/hung local model), abort instead of hanging
  // the whole turn forever with the UI stuck on "busy" and no way out.
  // The fetch gets its own AbortController up front so aborting it is what
  // actually unblocks a pending read.
  const idleController = new AbortController();
  const onOuterAbort = () => idleController.abort(signal.reason);
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  signal?.addEventListener('abort', onOuterAbort);
  let idleTimer;
  let timedOut = false;
  let armedMs = FIRST_BYTE_TIMEOUT_MS;
  const resetIdleTimer = (ms = IDLE_TIMEOUT_MS) => {
    clearTimeout(idleTimer);
    armedMs = ms;
    idleTimer = setTimeout(() => {
      timedOut = true;
      idleController.abort();
    }, ms);
  };

  // Every exit path — connect failure, HTTP error, stream end, abort — goes
  // through the finally below. A timer left armed on an early throw kept the
  // process alive for 90s and later aborted a request that had long finished.
  try {
    const options = { temperature };
    if (numCtx) options.num_ctx = numCtx;
    let think = thinking ? await thinkFlag({ host, model, thinking }) : undefined;

    let res;
    let connectErr;
    for (let attempt = 0; attempt <= CONNECT_RETRIES; attempt++) {
      try {
        resetIdleTimer(FIRST_BYTE_TIMEOUT_MS);
        res = await fetch(`${host}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages, stream: true, options, ...(tools && tools.length ? { tools } : {}), ...(think === undefined ? {} : { think }) }),
          signal: idleController.signal,
        });
        connectErr = null;
        // A few models refuse to have thinking switched; let them be.
        if (res.status === 400 && think !== undefined) {
          const why = await res.clone().text().catch(() => '');
          if (/think/i.test(why)) {
            think = undefined;
            attempt--;
            continue;
          }
        }
        break;
      } catch (err) {
        const e = /** @type {Error} */ (err);
        if (timedOut) throw stalledError(armedMs);
        if (e.name === 'AbortError') throw e;
        connectErr = e;
        logFn?.(`connect attempt ${attempt + 1}/${CONNECT_RETRIES + 1} to ${host} failed: ${e.message}`);
        if (attempt < CONNECT_RETRIES) await sleep(RETRY_DELAY_MS);
      }
    }
    if (connectErr) {
      throw new Error(
        `Could not reach Ollama at ${host} after ${CONNECT_RETRIES + 1} attempt(s). Is "ollama serve" running? (${connectErr.message})`
      );
    }

    logFn?.(`POST ${host}/api/chat model=${model} messages=${messages.length}${numCtx ? ` num_ctx=${numCtx}` : ''}`);

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const msg = `Ollama API error ${res.status}: ${text || res.statusText}`;
      logFn?.(msg);
      throw Object.assign(new Error(msg), { status: res.status });
    }

    if (!res.body) {
      const data = /** @type {{message?: {content?: string, tool_calls?: any[]}}} */ (await res.json());
      const content = data.message?.content ?? '';
      if (data.message?.tool_calls?.length) onToolCalls?.(data.message.tool_calls);
      if (onToken && content) onToken(content);
      logFn?.(`response ${content.length} chars (non-streaming)`);
      return content;
    }

    let full = '';
    let buf = '';
    try {
      for await (const bytes of res.body) {
        resetIdleTimer();
        buf += Buffer.isBuffer(bytes) ? bytes.toString('utf8') : Buffer.from(bytes).toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            continue;
          }
          if (obj.error) {
            // Ollama reports mid-stream failures (OOM, model crash) as an
            // error object on the stream rather than an HTTP status.
            throw new Error(`Ollama error: ${obj.error}`);
          }
          // Thinking models (gpt-oss, qwen3.x, gemma4...) stream their
          // reasoning separately and send empty content meanwhile. Ignoring
          // it left the panel blank for as long as the model thought.
          if (obj.message?.thinking && onThinking) onThinking(obj.message.thinking);
          // Native tool calls arrive whole, in their own chunk.
          if (obj.message?.tool_calls?.length) onToolCalls?.(obj.message.tool_calls);
          if (obj.message?.content) {
            full += obj.message.content;
            if (onToken) onToken(obj.message.content);
          }
          if (obj.done) {
            // Ollama reports real token counts on the final chunk; surfacing
            // them is the only way the UI can show context utilisation rather
            // than guessing from a chars/4 heuristic.
            if (onUsage && (obj.prompt_eval_count || obj.eval_count)) {
              onUsage({
                promptTokens: obj.prompt_eval_count || 0,
                completionTokens: obj.eval_count || 0,
                totalDurationMs: obj.total_duration ? Math.round(obj.total_duration / 1e6) : 0,
                generateMs: obj.eval_duration ? Math.round(obj.eval_duration / 1e6) : 0,
              });
            }
            logFn?.(`response ${full.length} chars (streamed)`);
            return full;
          }
        }
      }
    } catch (err) {
      // Aborting the fetch is what unblocks a stalled read, but it surfaces
      // as a generic "This operation was aborted" — report why it ended.
      if (timedOut) throw stalledError(armedMs);
      throw err;
    }
    if (timedOut) throw stalledError(armedMs);
    if (signal?.aborted) {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }
    logFn?.(`response ${full.length} chars (stream ended without done:true)`);
    return full;
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * @param {{host: string}} opts
 * @returns {Promise<Array<{name: string, size: number}>>}
 */
async function listModels({ host }) {
  const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error('Failed to list local models from Ollama. Is "ollama serve" running?');
  const data = /** @type {{models?: Array<{name: string, size: number}>}} */ (await res.json());
  return (data.models || []).map((m) => ({ name: m.name, size: m.size }));
}

const capabilityCache = new Map(); // `${host}|${model}` -> Promise<{capabilities: string[], paramsB: number|null}>

// "3.1B", "567M", or a raw count (cloud models report 32682372656).
function parseParamSize(v) {
  if (typeof v === 'number') return v > 1e6 ? v / 1e9 : v;
  const m = String(v || '').trim().match(/^([\d.]+)\s*([KMBT]?)$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (!unit) return n > 1e6 ? n / 1e9 : null;
  return n * { K: 1e-6, M: 1e-3, B: 1, T: 1e3 }[unit];
}

// Ollama's hosted models are named "<model>:cloud" or "<model>:<size>-cloud".
function isCloudName(model) {
  return /(^|[:-])cloud$/i.test(String(model || ''));
}

// model_info keys are prefixed by architecture ("gemma4.context_length").
function contextLengthOf(modelInfoObj) {
  if (!modelInfoObj || typeof modelInfoObj !== 'object') return null;
  for (const [k, v] of Object.entries(modelInfoObj)) {
    if (k.endsWith('.context_length') && Number(v) > 0) return Number(v);
  }
  return null;
}

/**
 * What a model can do ("tools", "thinking", "vision", ...) and its size in
 * billions of parameters, from Ollama's /api/show. Cached per host+model;
 * an unreachable server or unknown model yields no capabilities rather than
 * an error.
 * @param {{host: string, model: string}} opts
 * @returns {Promise<{capabilities: string[], paramsB: number|null, contextLength: number|null, cloud: boolean}>}
 */
function modelInfo({ host, model }) {
  const key = `${host}|${model}`;
  if (!capabilityCache.has(key)) {
    const lookup = fetch(`${host}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(10_000),
    })
      .then((res) => (res.ok ? res.json() : /** @type {any} */ ({})))
      .then((/** @type {any} */ data) => ({
        capabilities: Array.isArray(data?.capabilities) ? data.capabilities : [],
        paramsB: parseParamSize(data?.details?.parameter_size),
        contextLength: contextLengthOf(data?.model_info),
        cloud: !!(data?.remote_host || data?.remote_model) || isCloudName(model),
      }))
      .catch(() => {
        capabilityCache.delete(key); // retry next time instead of caching a transient failure
        return { capabilities: [], paramsB: null, contextLength: null, cloud: isCloudName(model) };
      });
    capabilityCache.set(key, lookup);
  }
  return capabilityCache.get(key);
}

/**
 * Whether to ask a reasoning model to think before answering.
 *
 * Thinking is on by default in these models and is spent on every step of an
 * agent run. On a hosted model that is quick and worth it. On a laptop it is
 * hundreds of tokens at a few tokens a second before each tool call — minutes
 * of apparent silence — so "auto" turns it off for local models.
 * @returns {Promise<boolean|undefined>} undefined = don't send the option
 */
async function thinkFlag({ host, model, thinking }) {
  const info = await modelInfo({ host, model });
  if (!info.capabilities.includes('thinking')) return undefined;
  if (thinking === 'on') return true;
  if (thinking === 'off') return false;
  return info.cloud ? undefined : false;
}

/**
 * How a loaded model sits in memory, from Ollama's /api/ps. A model that only
 * partly fits on the GPU runs several times slower than one that fits.
 * @returns {Promise<{size: number, vram: number, gpuShare: number} | null>}
 */
async function loadedModel({ host, model }) {
  try {
    const res = await fetch(`${host}/api/ps`, { signal: AbortSignal.timeout(3000) });
    const data = /** @type {any} */ (await res.json());
    const m = (data.models || []).find((x) => x.name === model || x.name === `${model}:latest`);
    if (!m || !m.size) return null;
    return { size: m.size, vram: m.size_vram || 0, gpuShare: (m.size_vram || 0) / m.size };
  } catch {
    return null;
  }
}

module.exports = { loadedModel, thinkFlag, chat, listModels, numCtxFor, modelInfo, parseParamSize, isCloudName, REPLY_HEADROOM_TOKENS };
