// Voice: talk to Cortex, and have it talk back.
//
// A VS Code webview has no microphone access, so recording happens here in
// the extension host through whatever recorder the system has. Speech is
// recognised on this machine by default (faster-whisper in a private Python
// environment under ~/.cortex/voice); audio is written to a temporary file
// that is deleted as soon as it has been transcribed. Nothing is recorded
// except between an explicit start and stop.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const RATE = 16000;
const MAX_SECONDS = 300;
const IDLE_UNLOAD_MS = 3 * 60_000; // the models hold several hundred MB
const HOME = () => process.env.CORTEX_VOICE_HOME || path.join(os.homedir(), '.cortex', 'voice');
const WIN = process.platform === 'win32';

function which(cmd) {
  const exts = WIN ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const e of exts) {
      const p = path.join(dir, cmd + e);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

/**
 * A command that writes raw 16 kHz mono 16-bit samples to stdout.
 * @param {string} [device] input device name; empty = system default
 * @returns {{cmd: string, args: string[]} | null}
 */
function findRecorder(device) {
  if (process.platform === 'linux') {
    if (which('parecord')) return { cmd: 'parecord', args: ['--raw', '--format=s16le', `--rate=${RATE}`, '--channels=1', '--latency-msec=60', ...(device ? [`--device=${device}`] : [])] };
    if (which('arecord')) return { cmd: 'arecord', args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', String(RATE), '-c', '1', ...(device ? ['-D', device] : [])] };
  }
  const out = ['-ac', '1', '-ar', String(RATE), '-f', 's16le', '-loglevel', 'error', '-'];
  if (which('ffmpeg')) {
    if (process.platform === 'darwin') return { cmd: 'ffmpeg', args: ['-f', 'avfoundation', '-i', `:${device || 'default'}`, ...out] };
    if (process.platform === 'linux') return { cmd: 'ffmpeg', args: ['-f', 'pulse', '-i', device || 'default', ...out] };
    const name = device || firstDshowDevice();
    if (name) return { cmd: 'ffmpeg', args: ['-f', 'dshow', '-i', `audio=${name}`, ...out] };
  }
  if (which('rec')) return { cmd: 'rec', args: ['-q', '-t', 'raw', '-r', String(RATE), '-c', '1', '-b', '16', '-e', 'signed', '-'] };
  return null;
}

function firstDshowDevice() {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { stdio: 'pipe', timeout: 5000 });
  } catch (err) {
    const m = String(/** @type {any} */ (err).stderr || '').match(/"([^"]+)" \(audio\)/);
    if (m) return m[1];
  }
  return null;
}

function findPlayer() {
  if (process.platform === 'darwin') return (f) => ['afplay', [f]];
  if (WIN) return (f) => ['powershell', ['-NoProfile', '-Command', '(New-Object Media.SoundPlayer $args[0]).PlaySync()', f]];
  if (which('paplay')) return (f) => ['paplay', [f]];
  if (which('pw-play')) return (f) => ['pw-play', [f]];
  if (which('aplay')) return (f) => ['aplay', ['-q', f]];
  if (which('ffplay')) return (f) => ['ffplay', ['-nodisp', '-autoexit', '-loglevel', 'error', f]];
  return null;
}

/** Loudness of a block of 16-bit samples, 0..1 on a scale that suits speech. */
function levelOf(buf) {
  const n = Math.floor(buf.length / 2);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = buf.readInt16LE(i * 2) / 32768;
    sum += v * v;
  }
  const db = 20 * Math.log10(Math.sqrt(sum / n) + 1e-6);
  return Math.max(0, Math.min(1, (db + 55) / 45));
}

function wavHeader(bytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + bytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(bytes, 40);
  return h;
}

/**
 * Decides when someone has finished talking: loud enough for long enough to
 * have been speech, then quiet. The threshold follows the room, so a fan
 * does not count as a voice.
 */
class EndOfSpeech {
  constructor({ silenceMs = 1500, minSpeechMs = 250 } = {}) {
    this.silenceMs = silenceMs;
    this.minSpeechMs = minSpeechMs;
    this.floor = 0.15;
    this.spoke = 0;
    this.quiet = 0;
    this.elapsed = 0;
  }
  /** @returns {boolean} true once speech has ended */
  push(level, ms) {
    this.elapsed += ms;
    const loud = level > Math.min(0.6, this.floor + 0.14);
    if (!loud) this.floor = this.floor * 0.95 + level * 0.05;
    if (loud) {
      this.spoke += ms;
      this.quiet = 0;
    } else this.quiet += ms;
    return this.spoke >= this.minSpeechMs && this.quiet >= this.silenceMs;
  }
  get heardSpeech() {
    return this.spoke >= this.minSpeechMs;
  }
}

/** The parts of a Markdown answer worth hearing: prose, not code or paths. */
function speakable(markdown, max = 700) {
  let t = String(markdown || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/`([^`]+)`/g, (_, c) => c.replace(/^.*\/(?=[^/]+$)/, '').replace(/:\d+(-\d+)?$/, ''))
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/([^.!?:\s])\s*\n+/g, '$1. ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = `${end > 100 ? cut.slice(0, end + 1) : cut} The rest is on screen.`;
  }
  return t;
}

/** Sentences grouped into short runs, so the first can play while the next is made. */
function speechChunks(text, size = 180) {
  const out = [];
  for (const s of text.split(/(?<=[.!?])\s+/).filter(Boolean)) {
    if (out.length && out[out.length - 1].length + s.length < size) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

/** Whisper models already downloaded for faster-whisper, by name. */
function cachedModels() {
  const hub = path.join(process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface'), 'hub');
  try {
    return fs
      .readdirSync(hub)
      .filter((d) => d.startsWith('models--Systran--faster-whisper-'))
      .filter((d) => fs.readdirSync(path.join(hub, d, 'snapshots')).some((s) => fs.existsSync(path.join(hub, d, 'snapshots', s, 'model.bin'))))
      .map((d) => d.replace('models--Systran--faster-whisper-', ''));
  } catch {
    return [];
  }
}

function pickModel(configured) {
  if (configured && configured !== 'auto') return configured;
  const have = cachedModels();
  return ['small.en', 'base.en', 'small', 'base'].find((m) => have.includes(m)) || 'base.en';
}

class Voice {
  /**
   * @param {{settings: () => {engine?: string, model?: string, language?: string, device?: string, voice?: string, api?: {host: string, apiKey?: string, model?: string}},
   *          onLevel?: (level: number) => void, log?: (m: string) => void, recorder?: {cmd: string, args: string[]}, player?: (f: string) => [string, string[]]}} opts
   */
  constructor(opts) {
    this.opts = opts;
    this.log = opts.log || (() => {});
    this.rec = null;
    this.playing = null;
    this.worker = null;
    this.seq = 0;
    this.speakRun = 0;
  }

  get python() {
    return path.join(HOME(), 'venv', WIN ? 'Scripts/python.exe' : 'bin/python');
  }

  get usesApi() {
    return this.opts.settings().engine === 'api';
  }

  /** @returns {{ready: boolean, recorder: boolean, reason?: string}} */
  status() {
    const recorder = !!(this.opts.recorder || findRecorder(this.opts.settings().device));
    if (!recorder) return { ready: false, recorder, reason: process.platform === 'linux' ? 'No audio recorder found. Install pulseaudio-utils, alsa-utils or ffmpeg.' : 'No audio recorder found. Install ffmpeg.' };
    if (this.usesApi) return { ready: true, recorder };
    return { ready: fs.existsSync(path.join(HOME(), 'ready')) && fs.existsSync(this.python), recorder };
  }

  /** Creates the private environment and fetches the models. Only run when the user asks. */
  async setup(onProgress) {
    const dir = HOME();
    fs.mkdirSync(dir, { recursive: true });
    const venv = path.join(dir, 'venv');
    const uv = which('uv');
    const py = which('python3') || which('python');
    if (!uv && !py) throw new Error('Voice needs Python 3.9 or newer. Install it, then try again.');
    onProgress('Creating the speech environment');
    if (!fs.existsSync(this.python)) await run(uv ? [uv, ['venv', '-q', '--python', '>=3.9', venv]] : [py, ['-m', 'venv', venv]]);
    onProgress('Installing speech recognition');
    const pkgs = ['faster-whisper>=1.1,<2', 'piper-tts>=1.2,<2'];
    await run(uv ? [uv, ['pip', 'install', '-q', '--python', this.python, ...pkgs]] : [this.python, ['-m', 'pip', 'install', '-q', ...pkgs]]);
    const model = pickModel(this.opts.settings().model);
    onProgress(cachedModels().includes(model) ? 'Loading the speech model' : 'Downloading the speech model');
    await this.ask({ op: 'load', model }, 15 * 60_000);
    onProgress('Downloading the reply voice');
    const out = path.join(dir, 'test.wav');
    await this.ask({ op: 'speak', text: 'Ready.', out, ...this.voiceArgs() }, 10 * 60_000);
    fs.rmSync(out, { force: true });
    fs.writeFileSync(path.join(dir, 'ready'), new Date().toISOString());
  }

  voiceArgs() {
    return { voice: this.opts.settings().voice || 'en_US-lessac-medium', dir: path.join(HOME(), 'voices') };
  }

  // ---------- worker ----------
  ensureWorker() {
    if (this.worker) return this.worker;
    const proc = spawn(this.python, ['-I', path.join(__dirname, 'voice_worker.py')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
    const w = { proc, waiting: new Map(), idle: null };
    let buf = '';
    let err = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const msg = JSON.parse(line);
          w.waiting.get(msg.id)?.(msg);
          w.waiting.delete(msg.id);
        } catch {
          // not a reply
        }
      }
    });
    proc.stderr.on('data', (d) => (err = (err + d).slice(-1500)));
    const gone = () => {
      clearTimeout(w.idle);
      if (this.worker === w) this.worker = null;
      for (const done of w.waiting.values()) done({ ok: false, error: `the speech process stopped${err ? `: ${err.trim().split('\n').pop()}` : ''}` });
      w.waiting.clear();
    };
    proc.on('error', gone);
    proc.on('exit', gone);
    proc.stdin.on('error', () => {});
    this.worker = w;
    return w;
  }

  /** @returns {Promise<any>} */
  ask(req, timeoutMs = 120_000) {
    const w = this.ensureWorker();
    clearTimeout(w.idle);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        w.waiting.delete(id);
        reject(new Error('Speech took too long.'));
      }, timeoutMs);
      w.waiting.set(id, (msg) => {
        clearTimeout(timer);
        clearTimeout(w.idle);
        w.idle = setTimeout(() => this.unload(), IDLE_UNLOAD_MS);
        w.idle.unref?.();
        if (msg.ok) resolve(msg);
        else reject(new Error(msg.error));
      });
      w.proc.stdin.write(`${JSON.stringify({ id, ...req })}\n`);
    });
  }

  unload() {
    this.worker?.proc.kill();
    this.worker = null;
  }

  // ---------- listening ----------
  /**
   * Records until stop() or, with autoStop, until the speaker finishes.
   * @param {{autoStop?: boolean, prompt?: string}} [o]
   * @returns {Promise<string>} what was said; '' for nothing or cancelled
   */
  async listen({ autoStop = false, prompt } = {}) {
    if (this.rec) throw new Error('Already listening.');
    this.stopSpeaking();
    const recorder = this.opts.recorder || findRecorder(this.opts.settings().device);
    if (!recorder) throw new Error(this.status().reason);
    const model = pickModel(this.opts.settings().model);
    // Load the model while the user is talking, not after.
    if (!this.usesApi) this.ask({ op: 'load', model }, 15 * 60_000).catch((e) => this.log(`voice: preload failed: ${e.message}`));

    const audio = await new Promise((resolve, reject) => {
      const proc = spawn(recorder.cmd, recorder.args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      let bytes = 0;
      let err = '';
      let settled = false;
      const vad = new EndOfSpeech();
      const finish = (keep) => {
        if (settled) return;
        settled = true;
        clearTimeout(limit);
        this.rec = null;
        proc.kill('SIGINT');
        const force = setTimeout(() => proc.kill('SIGKILL'), 800);
        proc.once('exit', () => clearTimeout(force));
        resolve(keep ? Buffer.concat(chunks) : null);
      };
      const limit = setTimeout(() => finish(true), MAX_SECONDS * 1000);
      this.rec = { finish };
      proc.stdout.on('data', (d) => {
        if (settled) return;
        chunks.push(d);
        bytes += d.length;
        const level = levelOf(d);
        this.opts.onLevel?.(level);
        if (autoStop) {
          if (vad.push(level, (d.length / 2 / RATE) * 1000)) finish(true);
          else if (!vad.heardSpeech && vad.elapsed > 12_000) finish(false); // nobody is talking
        }
      });
      proc.stderr.on('data', (d) => (err = (err + d).slice(-600)));
      const failed = (why) => {
        if (settled) return;
        settled = true;
        clearTimeout(limit);
        this.rec = null;
        reject(new Error(`Could not record: ${why}`));
      };
      proc.on('error', (e) => failed(e.message));
      proc.on('exit', () => (bytes ? finish(true) : failed(err.trim().split('\n').pop() || 'the microphone gave no audio')));
    });
    if (!audio || audio.length < RATE * 2 * 0.25) return ''; // a slip of the finger
    return this.transcribe(audio, { model, prompt });
  }

  stop() {
    this.rec?.finish(true);
  }

  cancel() {
    this.rec?.finish(false);
    this.stopSpeaking();
  }

  async transcribe(pcm, { model, prompt }) {
    const { language, api } = this.opts.settings();
    const wav = Buffer.concat([wavHeader(pcm.length), pcm]);
    if (this.usesApi) {
      const { baseUrl } = require('./openaiClient.cjs');
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', api?.model || 'whisper-1');
      if (language) form.append('language', language);
      if (prompt) form.append('prompt', prompt);
      const res = await fetch(`${baseUrl(api?.host)}/v1/audio/transcriptions`, { method: 'POST', headers: api?.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}, body: form, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`Transcription failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      return String(/** @type {any} */ (await res.json()).text || '').trim();
    }
    const file = path.join(os.tmpdir(), `cortex-voice-${process.pid}-${Date.now()}.wav`);
    fs.writeFileSync(file, wav, { mode: 0o600 });
    try {
      const res = await this.ask({ op: 'transcribe', path: file, model, language: language || (model.endsWith('.en') ? 'en' : ''), prompt });
      return res.text;
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  // ---------- speaking ----------
  /** Reads an answer aloud; resolves when done or interrupted. */
  async speak(markdown) {
    const player = this.opts.player || findPlayer();
    const chunks = speechChunks(speakable(markdown));
    if (!player || !chunks.length || !fs.existsSync(this.python)) return;
    this.stopSpeaking();
    const runId = ++this.speakRun;
    const make = async (text, i) => {
      const out = path.join(os.tmpdir(), `cortex-say-${process.pid}-${runId}-${i}.wav`);
      await this.ask({ op: 'speak', text, out, ...this.voiceArgs() });
      return out;
    };
    let next = make(chunks[0], 0);
    for (let i = 0; i < chunks.length; i++) {
      const file = await next;
      next = i + 1 < chunks.length && this.speakRun === runId ? make(chunks[i + 1], i + 1) : null;
      next?.catch(() => {});
      if (this.speakRun === runId) {
        await new Promise((resolve) => {
          const [cmd, args] = player(file);
          const proc = spawn(String(cmd), /** @type {string[]} */ (args), { stdio: 'ignore' });
          this.playing = proc;
          proc.on('error', resolve);
          proc.on('exit', resolve);
        });
      }
      fs.rmSync(file, { force: true });
      if (this.speakRun !== runId) {
        next?.then((f) => fs.rmSync(f, { force: true })).catch(() => {});
        return;
      }
    }
    this.playing = null;
  }

  stopSpeaking() {
    this.speakRun++;
    this.playing?.kill();
    this.playing = null;
  }

  dispose() {
    this.cancel();
    this.unload();
  }
}

/** @returns {Promise<void>} */
function run([cmd, args]) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    proc.on('error', reject);
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-3).join(' ') || `${path.basename(cmd)} failed`))));
  });
}

/**
 * Names from the code being worked on, for the recogniser to prefer:
 * "fetchUser", not "fetch user".
 */
function vocabulary(source, files = []) {
  const counts = new Map();
  for (const m of String(source || '').slice(0, 60_000).matchAll(/\b(?:[a-z]+[A-Z]\w*|[A-Z][a-z]+[A-Z]\w*|[a-z]+_[a-z_]\w*)\b/g)) {
    if (m[0].length <= 30) counts.set(m[0], (counts.get(m[0]) || 0) + 1);
  }
  const names = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([n]) => n);
  return [...new Set([...names, ...files])].slice(0, 40).join(', ');
}

module.exports = { Voice, EndOfSpeech, levelOf, wavHeader, speakable, speechChunks, vocabulary, findRecorder, pickModel, RATE };
