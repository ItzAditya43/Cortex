// The chat panel. Renders what the extension host posts and sends back what
// the user does; it holds no agent logic of its own.
(function () {
  const vscode = acquireVsCodeApi();
  const R = window.CortexRender;
  const { escapeHtml, renderMarkdown, splitStreamingReply, stripLeaks, summarizeArgs, commandResult, diffViewHtml, rankFiles, mentionAt, highlightCode } = R;
  const $ = (id) => document.getElementById(id);
  const post = (type, extra) => vscode.postMessage({ type, ...extra });

  /** @returns {HTMLElement} */
  function h(tag, cls, html) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html !== undefined) el.innerHTML = html;
    return el;
  }

  // ---------- icons (16px grid, one stroke weight) ----------
  const ICONS = {
    plus: '<path d="M8 3v10M3 8h10"/>',
    history: '<path d="M2.5 8a5.500 5.500 0 1 0 1.800-4.100L2.500 5.500"/><path d="M2.500 2.500v3h3M8 5v3.200l2 1.300"/>',
    gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.800v1.700M8 12.500v1.700M1.800 8h1.700M12.500 8h1.700M3.600 3.600l1.200 1.200M11.200 11.200l1.200 1.200M3.600 12.400l1.200-1.200M11.200 4.800l1.200-1.200"/>',
    chevron: '<path d="m4.500 6.500 3.500 3.500 3.500-3.500"/>',
    'arrow-up': '<path d="M8 13V3.500M4 7l4-4 4 4"/>',
    'arrow-down': '<path d="M8 3v9.500M4 9l4 4 4-4"/>',
    'arrow-left': '<path d="M13 8H3.500M7 4 3 8l4 4"/>',
    stop: '<rect x="4.500" y="4.500" width="7" height="7" rx="1" fill="currentColor" stroke="none"/>',
    x: '<path d="m4 4 8 8M12 4l-8 8"/>',
    check: '<path d="m3.500 8.500 3 3 6-7"/>',
    copy: '<rect x="5.500" y="5.500" width="8" height="8" rx="1.500"/><path d="M10.500 3.500v-.500a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1H4"/>',
    edit: '<path d="M10.500 3 13 5.500 6 12.500l-3 .500.500-3z"/>',
    retry: '<path d="M13.500 8a5.500 5.500 0 1 1-1.800-4.100l1.800 1.600"/><path d="M13.500 2.500v3h-3"/>',
    undo: '<path d="M5.500 9 2.500 6l3-3"/><path d="M2.500 6H9a4 4 0 0 1 0 8H7"/>',
    file: '<path d="M9 1.800H4.500a1 1 0 0 0-1 1v10.400a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5.300z"/><path d="M9 1.800v3.500h3.500"/>',
    image: '<rect x="2" y="3" width="12" height="10" rx="1.500"/><circle cx="5.500" cy="6.500" r="1"/><path d="m13.500 11-3.500-3.500L4 13"/>',
    slash: '<path d="m10 3-4 10"/>',
    at: '<circle cx="8" cy="8" r="2.500"/><path d="M10.500 5.500V9a1.700 1.700 0 0 0 3.300 0V8a5.800 5.800 0 1 0-2.300 4.600"/>',
    hand: '<path d="M5.500 8V3.700a1 1 0 0 1 2 0V7m0-.500V2.700a1 1 0 0 1 2 0V7m0-3a1 1 0 0 1 2 0v5.500a4.500 4.500 0 0 1-4.500 4.500c-2 0-3-1-3.800-2.500L2.300 9a1 1 0 0 1 1.700-1l1.500 1.700"/>',
    code: '<path d="m5.500 4.500-3.500 3.500 3.500 3.500M10.500 4.500 14 8l-3.500 3.500"/>',
    list: '<path d="M6 4h7.500M6 8h7.500M6 12h7.500M2.500 4h.500M2.500 8h.500M2.500 12h.500"/>',
    bolt: '<path d="M9 1.500 3.500 9H8l-1 5.500L12.500 7H8z"/>',
    terminal: '<rect x="1.800" y="2.500" width="12.400" height="11" rx="1.500"/><path d="m4.500 6 2 2-2 2M8.500 10.500h3"/>',
    trash: '<path d="M3 4.500h10M6.500 4.500v-2h3v2M4.500 4.500l.500 9h6l.500-9"/>',
    mic: '<rect x="6" y="1.800" width="4" height="7.700" rx="2"/><path d="M3.500 7.500a4.500 4.500 0 0 0 9 0M8 12v2.200"/>',
    voice: '<path d="M2.500 6.500v3M5.250 4v8M8 2v12M10.750 5v6M13.500 6.500v3"/>',
    note: '<path d="M3 2.500h10v7.500l-3.500 3.500H3z"/><path d="M13 10H9.500v3.500"/>',
    fork: '<circle cx="4.500" cy="3.500" r="1.500"/><circle cx="11.500" cy="3.500" r="1.500"/><circle cx="8" cy="12.500" r="1.500"/><path d="M4.500 5c0 3 3.500 2.500 3.500 6M11.500 5c0 3-3.500 2.500-3.500 6"/>',
    diff: '<path d="M8 3v6M5 6h6M5 12.500h6"/>',
    mark: '<path d="M5 5.500a2.500 2.500 0 1 0 0 5c1 0 1.700-.400 2.200-1L8 8.700l.800.800c.500.600 1.200 1 2.200 1a2.500 2.500 0 1 0 0-5c-1 0-1.700.400-2.200 1L8 7.300l-.800-.800c-.500-.600-1.200-1-2.200-1z"/>',
  };
  const icon = (name) => `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  document.querySelectorAll('[data-icon]').forEach((el) => (el.innerHTML = icon(/** @type {HTMLElement} */ (el).dataset.icon)));

  const messagesEl = $('messages');
  const inputEl = /** @type {HTMLTextAreaElement} */ ($('input'));
  const sendBtn = $('send-btn');
  const stopBtn = $('stop-btn');
  const composerEl = $('composer');
  const contextRow = $('context-row');
  const approvalEl = $('approval');
  const jumpBtn = $('jump-bottom');
  const bannerEl = $('banner');
  const meterEl = $('context-meter');
  const drawer = $('drawer');

  let config = {};
  let busy = false;
  let models = [];
  let modelsError = null;
  let modelsLoaded = false;
  let wsInfo = null;

  const fmtTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
  const fmtSecs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.max(1, Math.round(ms / 1000))}s`);
  function ageOf(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    return `${Math.round(s / 86400)}d`;
  }

  // ---------- scrolling ----------
  // Follow the tail only while the reader is at the tail, and stop the
  // moment they scroll away.
  let stickToBottom = true;
  const atBottom = () => messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight <= 40;
  messagesEl.addEventListener('scroll', () => {
    stickToBottom = atBottom();
    jumpBtn.classList.toggle('hidden', stickToBottom);
  });
  function scrollToBottom(force) {
    if (!force && !stickToBottom) return;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    stickToBottom = true;
    jumpBtn.classList.add('hidden');
  }
  jumpBtn.addEventListener('click', () => scrollToBottom(true));

  // ---------- markdown extras ----------
  const PATH_LIKE = /^((?:[\w.@-]+\/)*[\w.@-]+\.[a-zA-Z][\w]{0,7})(?::(\d+)(?:-\d+)?)?$/;
  function decorate(el) {
    el.querySelectorAll('.code-wrap').forEach((wrap) => {
      const code = wrap.querySelector('code');
      const html = highlightCode(code.textContent, wrap.querySelector('.code-lang')?.textContent || '');
      if (html !== code.innerHTML) code.innerHTML = html;
    });
    el.querySelectorAll('a.md-link').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        post('openExternal', { url: a.dataset.href });
      })
    );
    // `src/app.js:12` in an answer opens the file there
    el.querySelectorAll('code').forEach((c) => {
      if (c.closest('pre')) return;
      const m = c.textContent.match(PATH_LIKE);
      if (!m || (!m[2] && !m[1].includes('/'))) return;
      c.classList.add('file-link');
      c.title = 'Open file';
      c.addEventListener('click', () => post('openFile', { path: m[1], line: Number(m[2]) || 1 }));
    });
  }
  messagesEl.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('.copy-btn');
    if (!btn) return;
    post('copy', { text: btn.closest('.code-wrap')?.querySelector('code')?.textContent || '' });
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = 'Copy'), 1200);
  });

  // ---------- working line ----------
  // Always something visible while a turn runs: a local model can spend a
  // long time loading or reading the prompt before its first word.
  let workingEl = null;
  let workingTimer = null;
  let turnStartedAt = 0;
  function setWorking(label) {
    if (!label) {
      workingEl?.remove();
      workingEl = null;
      clearInterval(workingTimer);
      return;
    }
    if (!workingEl) {
      workingEl = h('div', 'step working', '<span class="working-label"></span><span class="working-time"></span>');
      clearInterval(workingTimer);
      workingTimer = setInterval(tickWorking, 1000);
    }
    workingEl.querySelector('.working-label').textContent = label;
    messagesEl.appendChild(workingEl); // always last
    tickWorking();
    scrollToBottom();
  }
  function tickWorking() {
    if (!workingEl) return;
    const s = turnStartedAt ? Math.floor((Date.now() - turnStartedAt) / 1000) : 0;
    workingEl.querySelector('.working-time').textContent = s >= 2 ? `${fmtSecs(s * 1000)} · esc to stop` : '';
  }
  function append(el) {
    if (workingEl && workingEl.parentNode === messagesEl) messagesEl.insertBefore(el, workingEl);
    else messagesEl.appendChild(el);
    return el;
  }

  // ---------- empty state ----------
  function connectionHtml() {
    const local = config.provider !== 'openai-compatible';
    if (modelsError) {
      return (
        `<div class="notice-card"><div class="notice-title">${local ? 'Ollama is not running' : 'Could not reach the model server'}</div>` +
        `<div class="notice-text">${local ? 'Start it with <code>ollama serve</code>, or connect an API provider.' : `${escapeHtml(String(modelsError).slice(0, 160))}`}</div>` +
        '<div class="btn-row"><button class="btn primary" data-act="retry">Try again</button><button class="btn" data-act="settings">Provider settings</button></div></div>'
      );
    }
    if (modelsLoaded && local && !models.length) {
      return '<div class="notice-card"><div class="notice-title">No models installed</div><div class="notice-text">Run <code>ollama pull qwen2.5-coder:3b</code> in a terminal, then try again.</div><div class="btn-row"><button class="btn primary" data-act="retry">Try again</button></div></div>';
    }
    if (modelsLoaded && local && config.model && !models.some((m) => m.name === config.model || m.name === `${config.model}:latest`)) {
      return `<div class="notice-card"><div class="notice-title">${escapeHtml(config.model)} is not installed</div><div class="notice-text">Pick one of the ${models.length} models you have.</div><div class="btn-row"><button class="btn primary" data-act="models">Choose a model</button></div></div>`;
    }
    return '';
  }
  function showEmptyState() {
    const existing = messagesEl.querySelector('.empty-state');
    if (!existing && messagesEl.children.length) return;
    const recent = (wsInfo?.recent || []).slice(0, 4);
    const div = existing || h('div', 'empty-state');
    div.innerHTML =
      (recent.length
        ? `<div class="recent"><div class="recent-head"><span>Recent</span><button class="link" data-act="history">View all</button></div>${recent
            .map((r) => `<button class="recent-row" data-id="${escapeHtml(r.id)}"><span class="t">${escapeHtml(r.title || 'Untitled')}</span><span class="age">${ageOf(r.updatedAt)}</span></button>`)
            .join('')}</div>`
        : '') +
      `<div class="empty-mid"><span class="empty-mark">${icon('mark')}</span><div class="empty-line">${
        wsInfo && wsInfo.name === null ? 'Open a folder to start' : wsInfo?.name ? `Working in <b>${escapeHtml(wsInfo.name)}</b>` : ''
      }</div>${wsInfo?.branch ? `<div class="empty-sub">${escapeHtml(wsInfo.branch)}${wsInfo.changed ? ` · ${wsInfo.changed} uncommitted` : ''}</div>` : ''}</div>` +
      connectionHtml();
    div.querySelectorAll('.recent-row').forEach((b) => b.addEventListener('click', () => post('loadSession', { id: b.dataset.id })));
    bindActs(div);
    if (!existing) messagesEl.appendChild(div);
  }
  function bindActs(el) {
    const acts = {
      retry: () => post('refreshModels'),
      settings: () => openDrawer('settings'),
      history: () => openDrawer('history'),
      models: () => openModelMenu(),
      retryLast: () => !busy && post('retryLast'),
    };
    el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => acts[b.dataset.act]?.()));
  }
  const refreshEmptyState = () => messagesEl.querySelector('.empty-state') && showEmptyState();

  // ---------- messages ----------
  let assistantEl = null; // the bubble being streamed into
  let assistantBuf = '';
  let thinking = null; // {el, buf, startedAt, done}
  let group = null; // the open run of look-only steps

  function addUserMessage(text, image) {
    messagesEl.querySelector('.empty-state')?.remove();
    const div = h('div', 'msg user');
    if (typeof image === 'string' && image.startsWith('data:')) {
      const img = /** @type {HTMLImageElement} */ (h('img', 'msg-attached-image'));
      img.src = image;
      div.appendChild(img);
    }
    if (text) {
      const span = h('span');
      span.textContent = text;
      div.appendChild(span);
    }
    append(div);
    markLastUserMessage();
    assistantEl = null;
    assistantBuf = '';
    thinking = null;
    group = null;
    scrollToBottom(true);
  }

  // Only the newest message can be edited or retried; both undo that turn's
  // file changes first.
  function markLastUserMessage() {
    messagesEl.querySelectorAll('.msg-actions').forEach((el) => el.remove());
    const users = messagesEl.querySelectorAll('.msg.user');
    const last = users[users.length - 1];
    if (!last) return;
    const bar = h(
      'div',
      'msg-actions',
      `<button data-act="copy" title="Copy">${icon('copy')}<span class="sr">Copy</span></button>` +
        `<button data-act="editLast" title="Edit and resend (undoes this turn's file changes)">${icon('edit')}<span class="sr">Edit</span></button>` +
        `<button data-act="retryLast" title="Retry (undoes this turn's file changes)">${icon('retry')}<span class="sr">Retry</span></button>`
    );
    bar.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.act === 'copy') post('copy', { text: last.textContent });
        else if (!busy) post(b.dataset.act);
      })
    );
    last.insertAdjacentElement('afterend', bar);
  }

  function addAttached(paths) {
    const users = messagesEl.querySelectorAll('.msg.user');
    const last = users[users.length - 1];
    if (!last || !paths.length) return;
    const row = h('div', 'attached-row', paths.map((p) => `<span class="chip">${icon('file')}${escapeHtml(p)}</span>`).join(''));
    const after = last.nextElementSibling?.classList.contains('msg-actions') ? last.nextElementSibling : last;
    after.insertAdjacentElement('afterend', row);
  }

  function addNote(text, cls) {
    const div = h('div', `step note${cls ? ` ${cls}` : ''}`);
    div.textContent = text;
    append(div);
    scrollToBottom();
    return div;
  }

  // An error with the thing to do about it, not just the text of it.
  function addError(text) {
    const s = String(text || '');
    const [head, ...rest] = s.split(/\n\n/);
    const div = h('div', 'step note error');
    const msg = h('div');
    msg.textContent = head.replace(/\s*\{"error":\s*"([^"]*)".*$/s, ' $1');
    div.appendChild(msg);
    if (rest.length) {
      const advice = h('div', 'advice');
      advice.textContent = rest.join('\n').replace(/cortex\.apiKey/g, 'your API key');
      div.appendChild(advice);
    }
    const acts = [];
    if (!/undo|revert|compact|init/i.test(head)) acts.push(['retryLast', 'Retry']);
    if (/model|subscri|credit|402|404|stopp?ed/i.test(s)) acts.push(['models', 'Switch model']);
    if (/reach|ECONN|key|auth|401|403/i.test(s)) acts.push(['settings', 'Provider settings']);
    if (acts.length) {
      const row = h('div', 'btn-row', acts.map(([a, label]) => `<button class="btn" data-act="${a}">${label}</button>`).join(''));
      div.appendChild(row);
      bindActs(div);
    }
    append(div);
    scrollToBottom();
  }

  function appendThinking(text) {
    if (!thinking || thinking.done) {
      const el = /** @type {HTMLDetailsElement} */ (h('details', 'step thinking', '<summary><span class="thinking-label">Thinking</span></summary><div class="thinking-body"></div>'));
      append(el);
      group = null;
      thinking = { el, buf: '', startedAt: Date.now(), done: false };
    }
    thinking.buf += text;
    thinking.el.querySelector('.thinking-body').textContent = thinking.buf;
    setWorking('Thinking');
  }
  function finishThinking() {
    if (!thinking || thinking.done) return;
    thinking.done = true;
    thinking.el.querySelector('.thinking-label').textContent = `Thought for ${fmtSecs(Date.now() - thinking.startedAt)}`;
  }

  function renderAssistant(text) {
    if (!assistantEl) {
      assistantEl = append(h('div', 'step msg assistant'));
      group = null;
    }
    assistantEl.innerHTML = renderMarkdown(text);
    decorate(assistantEl);
    return assistantEl;
  }

  // One render per animation frame: re-rendering per token is quadratic.
  let renderQueued = false;
  function appendToken(text) {
    finishThinking();
    assistantBuf += text;
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderStreaming();
    });
  }
  function renderStreaming() {
    if (!assistantBuf) return;
    const { text, toolPending, toolName } = splitStreamingReply(assistantBuf);
    if (text.trim()) renderAssistant(text);
    else if (assistantEl) {
      assistantEl.remove();
      assistantEl = null;
    }
    if (busy) setWorking(toolPending ? verb(toolName, 'pending') : text.trim() ? 'Writing' : 'Working');
    scrollToBottom();
  }
  function finalize(text, steps, elapsedMs) {
    finishThinking();
    setWorking(null);
    const body = stripLeaks(text) || splitStreamingReply(assistantBuf).text;
    if (body.trim()) {
      const el = renderAssistant(body);
      const foot = h('div', 'turn-foot', `<button title="Copy answer">${icon('copy')}<span class="sr">Copy</span></button>${elapsedMs > 0 ? `<span>${fmtSecs(elapsedMs)}${steps > 1 ? ` · ${steps} steps` : ''}</span>` : ''}`);
      foot.querySelector('button').addEventListener('click', () => post('copy', { text: body }));
      el.appendChild(foot);
    }
    assistantEl = null;
    assistantBuf = '';
    group = null;
    scrollToBottom();
  }

  // ---------- tool steps ----------
  // name -> [label, while running, plural noun when grouped]
  const TOOLS = {
    read_file: ['Read', 'Reading', 'file'],
    list_dir: ['List', 'Listing files', 'folder'],
    glob: ['Find', 'Finding files', 'search'],
    search_code: ['Search', 'Searching', 'search'],
    semantic_search: ['Search', 'Searching', 'search'],
    find_symbol: ['Definition', 'Searching', 'search'],
    find_references: ['References', 'Searching', 'search'],
    diagnostics: ['Problems', 'Checking problems', 'check'],
    write_file: ['Write', 'Writing file'],
    append_to_file: ['Add to', 'Editing'],
    edit_file: ['Edit', 'Editing'],
    multi_edit: ['Edit', 'Editing'],
    delete_file: ['Delete', 'Deleting'],
    rename_file: ['Move', 'Moving'],
    run_command: ['Bash', 'Running command'],
    run_background: ['Bash', 'Starting'],
    read_background_output: ['Output', 'Reading output', 'check'],
    stop_background_process: ['Stop', 'Stopping process'],
    git_status: ['Git status', 'Checking git', 'check'],
    git_diff: ['Git diff', 'Reading changes', 'check'],
    git_commit: ['Commit', 'Committing'],
    read_url: ['Fetch', 'Fetching', 'page'],
    remember: ['Remember', 'Saving a note'],
    save_plan: ['Plan', 'Planning'],
    delegate_task: ['Agent', 'Sub-agent working'],
    notify_webhook: ['Notify', 'Sending'],
  };
  const labelOf = (name) => TOOLS[name]?.[0] || String(name || 'Tool').replace(/^mcp_/, '').replace(/_/g, ' ');
  function verb(name, phase) {
    const v = TOOLS[name]?.[1];
    if (phase === 'pending') return name ? `Preparing ${labelOf(name).toLowerCase()}` : 'Preparing';
    return v || `Running ${labelOf(name)}`;
  }
  const isCommand = (name) => name === 'run_command' || name === 'run_background';

  function setStatus(block, state, text) {
    block.dataset.state = state;
    const el = block.querySelector('.status');
    el.className = `status ${state}`;
    el.textContent = text || { ok: 'ok', error: 'failed', waiting: 'waiting for approval', running: '' }[state] || '';
  }

  function createToolBlock(name, args, id, readOnly) {
    const block = h('div', 'tool-block step');
    if (id) block.dataset.callId = id;
    block.dataset.tool = name;
    if (readOnly) block.dataset.readOnly = '1';
    const cmd = isCommand(name);
    const summary = cmd ? '' : summarizeArgs(name, args);
    const header = h('div', 'tool-header', `<span class="name">${escapeHtml(labelOf(name))}</span><span class="args">${escapeHtml(summary)}</span><span class="stat"></span><span class="status"></span>`);
    header.addEventListener('click', () => block.classList.toggle('collapsed'));
    const p = typeof args?.path === 'string' ? args.path : null;
    if (p && !['list_dir', 'glob', 'search_code'].includes(name)) {
      const a = header.querySelector('.args');
      a.classList.add('file-link');
      a.addEventListener('click', (e) => {
        e.stopPropagation();
        post('openFile', { path: p, line: args.offset || 1 });
      });
    }
    block.appendChild(header);
    if (cmd) {
      const io = h('div', 'io', '<div class="io-row"><span class="io-key">IN</span><pre class="io-in"></pre></div><div class="io-row out hidden"><span class="io-key">OUT</span><pre class="io-out"></pre></div>');
      io.querySelector('.io-in').textContent = args?.command || '';
      const term = h('button', 'icon-btn io-term', icon('terminal'));
      term.title = 'Show in terminal';
      term.addEventListener('click', () => post('showTerminal'));
      io.appendChild(term);
      block.appendChild(io);
    }
    setStatus(block, 'running');
    return block;
  }

  // Runs of reading and searching fold into one line: "Read 4 files, 2
  // searches". What was changed or run is always shown in full.
  function groupLabel(g) {
    const counts = new Map();
    g.querySelectorAll('.tool-block').forEach((b) => {
      const noun = TOOLS[b.dataset.tool]?.[2] || 'step';
      counts.set(noun, (counts.get(noun) || 0) + 1);
    });
    const plural = (n, noun) => `${n} ${n === 1 ? noun : { search: 'searches' }[noun] || `${noun}s`}`;
    const parts = [...counts].map(([noun, n]) => plural(n, noun));
    return `Explored ${parts.join(', ')}`;
  }
  function addToGroup(block) {
    if (!group) {
      group = h('div', 'step group collapsed', '<button class="group-head"><span class="group-label"></span><span class="group-chev"></span></button><div class="group-items"></div>');
      group.querySelector('.group-chev').innerHTML = icon('chevron');
      const g = group;
      group.querySelector('.group-head').addEventListener('click', () => g.classList.toggle('collapsed'));
      append(group);
    }
    block.classList.remove('step');
    group.querySelector('.group-items').appendChild(block);
    const n = group.querySelectorAll('.tool-block').length;
    group.classList.toggle('single', n === 1);
    group.querySelector('.group-label').textContent = groupLabel(group);
  }

  function addToolCall(name, args, id, readOnly) {
    // Keep the prose written before the call. Rendered from the buffer: a
    // fast model can deliver the call before a frame has drawn the bubble.
    const { text } = splitStreamingReply(assistantBuf);
    if (text.trim()) renderAssistant(text);
    else assistantEl?.remove();
    finishThinking();
    assistantEl = null;
    assistantBuf = '';
    const block = createToolBlock(name, args, id, readOnly);
    if (readOnly) addToGroup(block);
    else {
      group = null;
      append(block);
    }
    if (name === 'save_plan') renderTodo(args?.steps || args?.markdown);
    if (busy) setWorking(verb(name));
    scrollToBottom();
    return block;
  }
  const findBlock = (id) => (id ? messagesEl.querySelector(`.tool-block[data-call-id="${id}"]`) : null);

  function addDiff(block, view) {
    if (!view || block.querySelector('.diff')) return;
    const html = diffViewHtml(view);
    if (!html) return;
    const body = h('div', 'tool-body diff', html);
    block.appendChild(body);
    if (view.add || view.del) block.querySelector('.stat').innerHTML = `${view.add ? `<span class="add">+${view.add}</span>` : ''}${view.del ? `<span class="del">−${view.del}</span>` : ''}`;
    if (body.querySelectorAll('.diff-line').length > 16) {
      body.classList.add('clamped');
      const more = h('button', 'more');
      more.textContent = 'Show full diff';
      more.addEventListener('click', () => {
        const clamped = body.classList.toggle('clamped');
        more.textContent = clamped ? 'Show full diff' : 'Show less';
      });
      block.appendChild(more);
    }
  }

  function addOutput(id, chunk) {
    const out = findBlock(id)?.querySelector('.io-out');
    if (!out) return;
    out.closest('.io-row').classList.remove('hidden');
    out.textContent = (out.textContent + chunk).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[^\n]*\r(?!\n)/g, '').slice(-20000);
    out.scrollTop = out.scrollHeight;
    scrollToBottom();
  }

  function addToolResult(msg) {
    const { result, isError, id, revertAvailable, diffView } = msg;
    if (!id) {
      // The model being corrected on format or repeats: not the user's concern
      // unless it ends the turn, which reports itself.
      return;
    }
    const block = findBlock(id);
    if (!block) return;
    const verdict = block.dataset.verdict;
    if (verdict === 'rejected' || verdict === 'cancelled') return; // already says so
    const name = block.dataset.tool;
    setStatus(block, isError ? 'error' : 'ok');
    addDiff(block, diffView);

    if (isCommand(name)) {
      const r = commandResult(result);
      if (r.exit !== null) setStatus(block, 'error', `exit ${r.exit}`);
      const out = block.querySelector('.io-out');
      out.closest('.io-row').classList.remove('hidden');
      out.textContent = r.text || 'No output';
      out.classList.toggle('none', !r.text);
      out.scrollTop = out.scrollHeight;
    } else if (name === 'save_plan' && !isError) {
      block.querySelector('.args').textContent = summarizeArgs(name, block._args || {}) || 'updated';
    } else {
      const text = String(result ?? '');
      const lines = text.split('\n');
      if (block.dataset.readOnly && !isError) {
        const n = /^\(no /.test(text) ? 0 : lines.filter((l) => l && !/^\.\.\.\[/.test(l)).length;
        const unit = name === 'read_file' ? 'line' : 'result';
        block.querySelector('.stat').textContent = `${n} ${unit}${n === 1 ? '' : 's'}`;
      }
      // An edit's diff already says what happened, unless there is a warning.
      const quiet = block.querySelector('.diff') && !isError && !/WARNING|PROBLEMS/.test(text);
      const body = h('div', `tool-body result${isError ? ' error' : ''}${quiet ? ' quiet' : ''}`);
      body.textContent = text;
      block.appendChild(body);
    }
    if ((block.dataset.readOnly || name === 'save_plan') && !isError) block.classList.add('collapsed');
    // A failed look inside a folded group should not be hidden by it.
    if (isError) block.closest('.group')?.classList.remove('collapsed');

    if (revertAvailable) {
      const btn = h('button', 'icon-btn revert-btn', `${icon('undo')}<span class="sr">Revert</span>`);
      btn.title = 'Undo this change';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        /** @type {HTMLButtonElement} */ (btn).disabled = true;
        post('revert', { id });
      });
      block.querySelector('.tool-header').appendChild(btn);
    }
    if (busy) setWorking('Thinking');
    scrollToBottom();
  }

  // ---------- approval ----------
  // Docked above the composer, so the question cannot scroll away and there
  // is only ever one place to look for it.
  let pending = null; // {id, name, resolve}

  function question(name, args) {
    const file = typeof args?.path === 'string' ? args.path.split('/').pop() : null;
    if (isCommand(name)) return 'Run this command?';
    if (name === 'write_file') return `Write ${file}?`;
    if (name === 'append_to_file') return `Add this to ${file}?`;
    if (name === 'edit_file') return `Make this edit to ${file}?`;
    if (name === 'multi_edit') return `Make ${args?.edits?.length || 'these'} edits?`;
    if (name === 'delete_file') return `Delete ${file}?`;
    if (name === 'rename_file') return `Move ${args?.from} to ${args?.to}?`;
    if (name === 'git_commit') return 'Commit these changes?';
    return `Allow ${labelOf(name)}?`;
  }

  function showApproval(msg) {
    const { id, name, args, previewError, diffView, diffId, always, danger } = msg;
    const block = findBlock(id) || addToolCall(name, args, id);
    setWorking(null);
    setStatus(block, 'waiting');
    block.classList.remove('collapsed');
    addDiff(block, diffView);

    const opts = [
      { label: 'Yes', run: () => resolve(true) },
      ...(always ? [{ label: always, run: () => resolve(true, { always: true }) }] : []),
      { label: 'No', run: () => resolve(false) },
    ];
    approvalEl.innerHTML =
      `<div class="approval-q">${escapeHtml(question(name, args))}${diffId ? '<button class="link" id="open-diff">Open diff</button>' : ''}</div>` +
      (danger ? `<div class="danger-warning">Careful: ${escapeHtml(danger)}. Commands like this always ask.</div>` : '') +
      (isCommand(name) ? `<pre class="approval-cmd">${escapeHtml(args?.command || '')}</pre>` : name === 'git_commit' ? `<pre class="approval-cmd">${escapeHtml(args?.message || '')}</pre>` : '') +
      (previewError ? `<div class="danger-warning">${escapeHtml(previewError)}</div>` : '') +
      `<div class="approval-row">${opts.map((o, i) => `<button class="opt${i === 0 && !danger ? ' primary' : ''}" data-i="${i}"><kbd>${i + 1}</kbd><span>${escapeHtml(o.label)}</span></button>`).join('')}</div>` +
      '<input id="approval-feedback" type="text" placeholder="Or tell Cortex what to do instead" aria-label="Tell Cortex what to do instead">';
    approvalEl.classList.remove('hidden');
    composerEl.classList.add('hidden');

    function resolve(approved, extra) {
      if (!pending || pending.id !== id) return;
      block.dataset.verdict = approved ? 'approved' : 'rejected';
      setStatus(block, approved ? 'running' : 'error', approved ? '' : extra?.feedback ? 'Changed' : 'Rejected');
      if (extra?.feedback) addNote(extra.feedback, 'feedback');
      closeApproval();
      if (busy) setWorking(approved ? verb(name) : 'Thinking');
      post('approve', { id, approved, ...extra });
    }
    pending = { id, opts };
    approvalEl.querySelectorAll('.opt').forEach((b) => b.addEventListener('click', () => opts[Number(b.dataset.i)].run()));
    $('open-diff')?.addEventListener('click', () => post('openDiff', { diffId }));
    const fb = /** @type {HTMLInputElement} */ ($('approval-feedback'));
    fb.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && fb.value.trim()) resolve(false, { feedback: fb.value.trim() });
      if (e.key === 'Escape') post('stop');
    });
    scrollToBottom();
    // Enter should never be one keystroke from something destructive.
    const all = approvalEl.querySelectorAll('.opt');
    /** @type {HTMLElement} */ (danger ? all[all.length - 1] : all[0]).focus({ preventScroll: true });
  }
  function closeApproval() {
    pending = null;
    approvalEl.classList.add('hidden');
    approvalEl.innerHTML = '';
    composerEl.classList.remove('hidden');
    inputEl.focus({ preventScroll: true });
  }
  function cancelApproval(id) {
    const block = findBlock(id);
    if (block && !block.dataset.verdict) {
      block.dataset.verdict = 'cancelled';
      setStatus(block, 'error', 'Cancelled');
    }
    if (pending?.id === id) closeApproval();
  }

  // ---------- plan, queue, changed files ----------
  function renderTodo(steps) {
    const el = $('todo');
    const items = String(steps || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => ({ done: /^(?:[-*]\s*)?\[[xX]\]/.test(l), text: l.replace(/^(?:[-*\d.)]+\s*)?(?:\[[ xX]\]\s*)?/, '') }));
    const done = items.filter((i) => i.done).length;
    if (!items.length || done === items.length) {
      el.classList.add('hidden');
      return;
    }
    const open = el.classList.contains('open');
    const next = items.find((i) => !i.done);
    el.className = `dock-card${open ? ' open' : ''}`;
    el.innerHTML =
      `<button class="dock-head"><span class="count">${done}/${items.length}</span><span class="t">${escapeHtml(next.text)}</span>${icon('chevron')}</button>` +
      `<div class="todo-items">${items.map((i) => `<div class="todo-item${i.done ? ' done' : i === next ? ' now' : ''}"><span class="box">${i.done ? icon('check') : ''}</span><span>${escapeHtml(i.text)}</span></div>`).join('')}</div>`;
    el.querySelector('.dock-head').addEventListener('click', () => el.classList.toggle('open'));
  }
  function renderQueue(items) {
    const el = $('queue');
    el.className = items.length ? 'dock-card' : 'hidden';
    el.innerHTML = items.map((t, i) => `<div class="queue-row"><span class="count">Next</span><span class="t">${escapeHtml(t)}</span><button class="icon-btn" data-i="${i}" title="Remove">${icon('x')}</button></div>`).join('');
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => post('unqueue', { index: Number(b.dataset.i) })));
  }
  function addChanges(msg) {
    messagesEl.querySelectorAll('.changes .undo').forEach((b) => b.remove()); // only the latest turn can be undone on its own
    const files = msg.files || [];
    const add = files.reduce((n, f) => n + f.add, 0);
    const del = files.reduce((n, f) => n + f.del, 0);
    const n = files.length || msg.count;
    const el = h(
      'div',
      'changes',
      `<div class="changes-head"><span>${n} file${n === 1 ? '' : 's'} changed</span><span class="stat"><span class="add">+${add}</span><span class="del">−${del}</span></span><span class="spacer"></span>` +
        `<button class="link undo" title="Put these files back as they were before this turn">Undo</button><button class="link rewind" title="Restore the files and the conversation to before this turn">Rewind</button></div>` +
        files.map((f) => `<button class="changes-row" data-path="${escapeHtml(f.path)}"><span class="t">${escapeHtml(f.path)}</span>${f.note ? `<span class="tag">${escapeHtml(f.note)}</span>` : ''}<span class="stat"><span class="add">+${f.add}</span><span class="del">−${f.del}</span></span></button>`).join('')
    );
    el.querySelectorAll('.changes-row').forEach((b) => b.addEventListener('click', () => post('openFile', { path: b.dataset.path })));
    el.querySelector('.undo').addEventListener('click', () => post('revertTurn'));
    el.querySelector('.rewind').addEventListener('click', () => post('rewindTo', { checkpointId: msg.id }));
    append(el);
    group = null;
    scrollToBottom();
  }

  function addSubTaskLine(text, isError) {
    const card = [...messagesEl.querySelectorAll('.tool-block')].reverse().find((c) => c.dataset.tool === 'delegate_task');
    if (!card) return;
    const body = card.querySelector('.subtask-log') || card.appendChild(h('div', 'tool-body subtask-log'));
    const line = h('div', isError ? 'error' : '');
    line.textContent = text;
    body.appendChild(line);
    scrollToBottom();
  }

  function setBusy(value) {
    if (value && !busy) turnStartedAt = Date.now();
    busy = value;
    document.body.classList.toggle('busy', value);
    if (popover?.dataset.kind === 'context') renderContextMenu();
    syncSend();
    if (value) setWorking('Thinking');
    else {
      finishThinking();
      if (assistantBuf) renderStreaming();
      setWorking(null);
      if (pending) closeApproval();
      messagesEl.querySelectorAll('.tool-block[data-state="running"]').forEach((b) => setStatus(b, 'error', 'stopped'));
    }
  }

  // ---------- composer ----------
  let pendingImage = null;
  const sentHistory = [];
  let historyAt = -1;

  function syncSend() {
    const empty = !inputEl.value.trim() && !pendingImage;
    // While working the button stops; once something is typed it queues.
    stopBtn.classList.toggle('hidden', !(busy && empty));
    sendBtn.classList.toggle('hidden', busy && empty);
    sendBtn.classList.toggle('empty', empty);
    sendBtn.title = busy ? 'Send when this turn finishes (Enter)' : 'Send (Enter)';
  }
  function onInputChanged() {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
    syncSend();
  }
  function setInput(text, focus = true) {
    inputEl.value = text;
    if (focus) inputEl.focus();
    inputEl.setSelectionRange(text.length, text.length);
    onInputChanged();
  }
  function send() {
    const text = inputEl.value;
    if (!text.trim() && !pendingImage) return;
    if (text.trim()) sentHistory.push(text);
    historyAt = -1;
    const image = pendingImage;
    setPendingImage(null);
    setInput('');
    post('send', { text, image });
  }
  function setPendingImage(dataUrl) {
    pendingImage = dataUrl;
    $('image-chip')?.remove();
    if (dataUrl) {
      const chip = h('div', '', `<img src="${dataUrl}" alt="Attached image"><button title="Remove" aria-label="Remove image">${icon('x')}</button>`);
      chip.id = 'image-chip';
      chip.querySelector('button').addEventListener('click', () => setPendingImage(null));
      contextRow.appendChild(chip);
    }
    syncSend();
  }
  function readImage(file) {
    const reader = new FileReader();
    reader.onload = () => setPendingImage(reader.result);
    reader.readAsDataURL(file);
  }
  const imageInput = /** @type {HTMLInputElement} */ ($('image-input'));
  imageInput.addEventListener('change', () => {
    if (imageInput.files?.[0]) readImage(imageInput.files[0]);
    imageInput.value = '';
  });
  inputEl.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    readImage(item.getAsFile());
  });

  // The open file goes with every message, so it is shown before sending.
  function renderEditorContext(ctx) {
    contextRow.querySelector('.chip.editor')?.remove();
    if (!ctx?.file) return;
    const s = ctx.selection;
    const lines = s ? (s.startLine === s.endLine ? `:${s.startLine}` : `:${s.startLine}-${s.endLine}`) : '';
    const chip = h('span', 'chip editor', `${icon(s ? 'code' : 'file')}${escapeHtml(ctx.file.split('/').pop())}${lines}`);
    chip.title = s ? `Selected lines in ${ctx.file} are sent with your message` : `${ctx.file} is open; Cortex knows you may mean it`;
    contextRow.insertBefore(chip, contextRow.firstChild);
  }

  sendBtn.addEventListener('click', send);
  stopBtn.addEventListener('click', () => post('stop'));
  inputEl.addEventListener('input', () => {
    menuIndex = 0;
    onInputChanged();
    updateTypeahead();
  });
  inputEl.addEventListener('click', updateTypeahead);
  inputEl.addEventListener('blur', () => setTimeout(() => closeTypeahead(), 150));
  inputEl.addEventListener('keydown', (e) => {
    if (holdToTalkKey(e)) return;
    if (typeaheadKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      const order = ['ask', 'edits', 'plan']; // full auto is deliberate, never a keystroke away
      post('setPermissionMode', { value: order[(order.indexOf(config.permissionMode) + 1) % order.length] });
    } else if (e.key === 'ArrowUp' && sentHistory.length && (!inputEl.value || historyAt >= 0)) {
      e.preventDefault();
      historyAt = historyAt < 0 ? sentHistory.length - 1 : Math.max(0, historyAt - 1);
      setInput(sentHistory[historyAt]);
    } else if (e.key === 'ArrowDown' && historyAt >= 0) {
      e.preventDefault();
      historyAt = historyAt + 1 >= sentHistory.length ? -1 : historyAt + 1;
      setInput(historyAt < 0 ? '' : sentHistory[historyAt]);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (voiceKey(e)) return;
    if (e.key === 'Escape') {
      if (popover) return closePopover();
      if (openTab) return closeDrawer();
      if (busy) return post('stop');
    }
    if (pending && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const opt = pending.opts[Number(e.key) - 1];
      if (opt) {
        e.preventDefault();
        opt.run();
      }
    }
  });

  // ---------- typeahead: @files and /commands ----------
  let fileList = null;
  let filesAt = 0;
  let slashCommands = [];
  let menuItems = [];
  let menuIndex = 0;
  let menuKind = null;
  const menuEl = composerEl.appendChild(h('div', 'menu hidden'));
  menuEl.id = 'mention-menu';

  function closeTypeahead() {
    menuEl.classList.add('hidden');
    menuItems = [];
    menuKind = null;
  }
  const currentMention = () => mentionAt(inputEl.value, inputEl.selectionStart ?? inputEl.value.length);

  function updateTypeahead() {
    const slash = inputEl.value.match(/^\/([\w-]*)$/);
    const at = slash ? null : currentMention();
    if (!slash && !at) return closeTypeahead();
    if (slash) {
      menuKind = 'slash';
      const q = slash[1].toLowerCase();
      menuItems = slashCommands.filter((c) => c.name.toLowerCase().startsWith(q));
    } else {
      menuKind = 'file';
      if (!fileList || Date.now() - filesAt > 15000) {
        filesAt = Date.now();
        post('listFiles');
      }
      menuItems = fileList ? rankFiles(at.query, fileList, 10) : [];
    }
    menuIndex = Math.min(menuIndex, Math.max(0, menuItems.length - 1));
    if (!menuItems.length) {
      if (slash) return closeTypeahead();
      menuEl.innerHTML = `<div class="menu-empty">${fileList ? 'No matching files' : 'Loading files…'}</div>`;
    } else {
      menuEl.innerHTML = menuItems
        .map((it, i) => {
          const active = i === menuIndex ? ' active' : '';
          if (menuKind === 'slash') return `<div class="menu-item mention-item${active}" data-i="${i}"><span class="menu-main">/${escapeHtml(it.name)}</span><span class="menu-sub">${escapeHtml(it.description || '')}</span></div>`;
          const cut = it.lastIndexOf('/') + 1;
          return `<div class="menu-item mention-item${active}" data-i="${i}"><span class="menu-main">${escapeHtml(it.slice(cut))}</span><span class="menu-sub">${escapeHtml(it.slice(0, cut))}</span></div>`;
        })
        .join('');
      menuEl.querySelectorAll('.menu-item').forEach((el) =>
        el.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          pick(Number(el.dataset.i));
        })
      );
      menuEl.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' });
    }
    menuEl.classList.remove('hidden');
  }
  function pick(i) {
    const it = menuItems[i];
    if (!it) return;
    if (menuKind === 'slash') {
      closeTypeahead();
      // Built-ins run as they are; your own usually take arguments.
      if (it.custom) setInput(`/${it.name} `);
      else {
        inputEl.value = `/${it.name}`;
        send();
      }
      return;
    }
    const m = currentMention();
    if (!m) return;
    const cursor = inputEl.selectionStart ?? inputEl.value.length;
    const insert = `@${it} `;
    inputEl.value = inputEl.value.slice(0, m.start) + insert + inputEl.value.slice(cursor);
    inputEl.setSelectionRange(m.start + insert.length, m.start + insert.length);
    closeTypeahead();
    inputEl.focus();
    onInputChanged();
  }
  function typeaheadKey(e) {
    if (menuEl.classList.contains('hidden')) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTypeahead();
      return true;
    }
    if (!menuItems.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      menuIndex = (menuIndex + (e.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length;
      updateTypeahead();
      return true;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      pick(menuIndex);
      return true;
    }
    return false;
  }

  // ---------- voice ----------
  let voice = { state: 'idle', talking: false };
  let voiceSince = 0;
  let voiceTick = null;
  const levels = new Array(32).fill(0);
  const voiceEl = $('voice');

  const VOICE_LABEL = { listening: 'Listening', transcribing: 'Writing it down', thinking: 'Working', speaking: 'Speaking', settingUp: 'Setting up voice' };
  function renderVoice(msg) {
    const before = voice.state;
    voice = { state: msg.state, talking: !!msg.talking };
    const active = !!VOICE_LABEL[msg.state];
    clearInterval(voiceTick);
    closePopover();
    composerEl.classList.toggle('voicing', active);
    $('mic-btn').classList.toggle('on', active);
    if (msg.state === 'needsSetup') return showVoiceSetup(msg.message);
    $('voice-setup')?.remove();
    voiceEl.classList.toggle('hidden', !active);
    if (!active) {
      if (msg.state === 'error') addNote(msg.message || 'Voice failed.', 'warn');
      else if (msg.message) flashHint(msg.message);
      if (before !== 'idle') inputEl.focus({ preventScroll: true });
      return;
    }
    if (msg.state !== before) {
      voiceSince = Date.now();
      levels.fill(0);
    }
    const listening = msg.state === 'listening';
    voiceEl.dataset.state = msg.state;
    voiceEl.innerHTML =
      `<span class="bars" aria-hidden="true">${levels.map(() => '<i></i>').join('')}</span><span class="voice-label">${escapeHtml(msg.message || VOICE_LABEL[msg.state])}</span><span class="voice-time"></span><span class="spacer"></span>` +
      (msg.state === 'settingUp' ? '' : `<button class="icon-btn" data-v="cancel" title="${voice.talking ? 'End conversation' : 'Discard'} (Esc)">${icon('x')}</button>`) +
      (listening && !voice.talking ? `<button class="round-btn" data-v="stop" title="Done (Enter)">${icon('check')}</button>` : '') +
      (msg.state === 'speaking' ? '<button class="btn" data-v="skip" title="Stop reading and listen (Space)">Skip</button>' : '');
    voiceEl.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => post('voice', { action: /** @type {HTMLElement} */ (b).dataset.v })));
    const tick = () => {
      const s = Math.floor((Date.now() - voiceSince) / 1000);
      voiceEl.querySelector('.voice-time').textContent = msg.state === 'thinking' ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    tick();
    voiceTick = setInterval(tick, 500);
  }
  function drawLevel(level) {
    levels.shift();
    levels.push(level);
    voiceEl.querySelectorAll('.bars i').forEach((el, i) => (/** @type {HTMLElement} */ (el).style.transform = `scaleY(${Math.max(0.08, levels[i]).toFixed(2)})`));
  }
  function showVoiceSetup(message) {
    voiceEl.classList.add('hidden');
    $('voice-setup')?.remove();
    const card = h(
      'div',
      'notice-card',
      `<div class="notice-title">Set up voice</div><div class="notice-text">${message ? `${escapeHtml(message)}<br>` : ''}Speech is recognised on this computer; recordings are deleted once written down and never leave it. This installs about 0.6 GB in <code>~/.cortex/voice</code>.</div><div class="btn-row"><button class="btn primary">Install</button><button class="btn">Not now</button></div>`
    );
    card.id = 'voice-setup';
    const [yes, no] = card.querySelectorAll('button');
    yes.addEventListener('click', () => post('voice', { action: 'setup' }));
    no.addEventListener('click', () => card.remove());
    composerEl.before(card);
  }
  let hintTimer = null;
  function flashHint(text) {
    bannerEl.textContent = text;
    bannerEl.classList.remove('hidden');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => bannerEl.classList.add('hidden'), 3500);
  }
  $('mic-btn').addEventListener('click', () => post('voice', { action: 'dictate' }));

  // Hold Space in an empty box to talk, let go to finish. A quick tap is
  // still just a space.
  let hold = null; // {timer, recording}
  function holdToTalkKey(e) {
    if (e.key !== ' ' || inputEl.value || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return false;
    e.preventDefault();
    if (hold || e.repeat) return true;
    hold = { recording: false, timer: setTimeout(() => {
      hold.recording = true;
      post('voice', { action: 'dictate' });
    }, 350) };
    return true;
  }
  document.addEventListener('keyup', (e) => {
    if (e.key !== ' ' || !hold) return;
    clearTimeout(hold.timer);
    if (hold.recording) post('voice', { action: 'stop' });
    else setInput(' ');
    hold = null;
  });
  function voiceKey(e) {
    if (!VOICE_LABEL[voice.state] || voice.state === 'settingUp') return false;
    if (e.key === 'Escape') post('voice', { action: 'cancel' });
    else if (e.key === 'Enter' && voice.state === 'listening' && !voice.talking) post('voice', { action: 'stop' });
    else if (e.key === ' ' && voice.state === 'speaking') post('voice', { action: 'skip' });
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  // ---------- context ----------
  // Sizes are estimates until the server reports a real count; the ratio
  // between the two then corrects later estimates.
  let ctx = { budget: 0, parts: null, stats: null, ratio: 1 };
  const PARTS = [
    ['instructions', 'Instructions'],
    ['tools', 'Tools'],
    ['rules', 'Project instructions'],
    ['memory', 'Memory'],
    ['conversation', 'Conversation'],
    ['files', 'Files and command output'],
  ];
  const ctxTotal = () => (ctx.parts ? Object.values(ctx.parts).reduce((a, b) => a + b, 0) : 0);
  function setContext(m) {
    if (m.parts) ctx.parts = m.parts;
    if (m.budget) ctx.budget = m.budget;
    if (m.stats) ctx.stats = m.stats;
    if (m.actual && ctxTotal()) ctx.ratio = m.actual / ctxTotal();
    const used = Math.round(ctxTotal() * ctx.ratio);
    const frac = ctx.budget ? Math.min(1, used / ctx.budget) : 0;
    /** @type {any} */ (meterEl.querySelector('.meter-fill')).style.strokeDashoffset = String(44 * (1 - frac));
    meterEl.querySelector('.meter-pct').textContent = ctx.budget ? `${Math.round(frac * 100)}%` : '';
    meterEl.classList.toggle('high', frac >= 0.8);
    meterEl.title = ctx.budget ? `Context: ${fmtTok(used)} of ${fmtTok(ctx.budget)} tokens. Click for details` : 'Context usage';
    if (popover?.dataset.kind === 'context') renderContextMenu();
  }
  function renderContextMenu() {
    if (popover?.dataset.kind !== 'context') return;
    const sizes = PARTS.map(([key, label]) => ({ key, label, n: Math.round((ctx.parts?.[key] || 0) * ctx.ratio) }));
    const used = sizes.reduce((a, s) => a + s.n, 0);
    const scale = Math.max(used, ctx.budget, 1);
    const free = Math.max(0, ctx.budget - used);
    const st = ctx.stats;
    popover.innerHTML =
      `<div class="ctx-head"><b>Context</b><span>${fmtTok(used)} of ${fmtTok(ctx.budget)} tokens</span></div>` +
      `<div class="ctx-bar">${sizes.map((s) => (s.n ? `<i data-k="${s.key}" style="width:${((s.n / scale) * 100).toFixed(2)}%"></i>` : '')).join('')}</div>` +
      `<div class="ctx-rows">${sizes
        .filter((s) => s.n || s.key === 'memory')
        .map((s) => `<${s.key === 'memory' || s.key === 'rules' ? 'button' : 'div'} class="ctx-row" data-k="${s.key}"><i data-k="${s.key}"></i><span class="t">${s.label}</span><span class="n">${fmtTok(s.n)}</span></${s.key === 'memory' || s.key === 'rules' ? 'button' : 'div'}>`)
        .join('')}<div class="ctx-row"><i></i><span class="t">Free</span><span class="n">${fmtTok(free)}</span></div></div>` +
      `<div class="ctx-note">When this fills up, older messages are summarized automatically.</div>` +
      (st?.requests ? `<div class="ctx-note">This chat: ${fmtTok(st.in)} tokens in, ${fmtTok(st.out)} out, ${st.requests} model call${st.requests === 1 ? '' : 's'}${st.generateMs > 500 ? `, ${Math.round(st.timedOut / (st.generateMs / 1000))} tokens/s` : ''}</div>` : '') +
      `<div class="btn-row"><button class="btn" data-c="compact"${busy || !messagesEl.querySelector('.msg.user') ? ' disabled' : ''}>Summarize now</button><button class="btn" data-c="new">New chat</button></div>`;
    popover.querySelectorAll('button.ctx-row').forEach((b) => b.addEventListener('click', () => openDrawer('memory')));
    popover.querySelector('[data-c="compact"]').addEventListener('click', () => {
      closePopover();
      post('compact');
    });
    popover.querySelector('[data-c="new"]').addEventListener('click', () => {
      closePopover();
      post('newChat');
    });
  }
  function openContextMenu() {
    if (!openPopover('context', h('div', 'ctx'))) return;
    renderContextMenu();
    post('getContext');
  }
  meterEl.addEventListener('click', openContextMenu);

  // ---------- popovers ----------
  let popover = null;
  function closePopover() {
    popover?.remove();
    popover = null;
  }
  function openPopover(kind, el) {
    const was = popover?.dataset.kind;
    closePopover();
    if (was === kind) return null;
    el.classList.add('menu', 'popover');
    el.dataset.kind = kind;
    composerEl.appendChild(el);
    popover = el;
    return el;
  }
  document.addEventListener('mousedown', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (popover && !popover.contains(t) && !t.closest('.select-btn, #add-btn, #context-meter')) closePopover();
  });
  function menuRow({ ic, main, sub, checked, run, tag }) {
    const row = h(
      'button',
      `menu-item${checked ? ' checked' : ''}`,
      `${ic ? `<span class="menu-ic">${icon(ic)}</span>` : ''}<span class="menu-text"><span class="menu-main">${escapeHtml(main)}</span>${sub ? `<span class="menu-sub">${escapeHtml(sub)}</span>` : ''}</span>${tag ? `<span class="tag">${escapeHtml(tag)}</span>` : ''}<span class="menu-check">${checked ? icon('check') : ''}</span>`
    );
    row.addEventListener('click', () => {
      closePopover();
      run();
    });
    return row;
  }

  const MODES = {
    ask: ['hand', 'Ask before edits', 'Approve each edit and command', 'Ask first'],
    edits: ['code', 'Edit automatically', 'Edits go through; commands still ask', 'Auto-edit'],
    plan: ['list', 'Plan mode', 'Explore and propose; change nothing', 'Plan'],
    auto: ['bolt', 'Full auto', 'Never ask, except for destructive commands', 'Full auto'],
  };
  $('mode-btn').addEventListener('click', () => {
    const el = h('div');
    for (const [value, [ic, main, sub]] of Object.entries(MODES)) el.appendChild(menuRow({ ic, main, sub, checked: config.permissionMode === value, run: () => post('setPermissionMode', { value }) }));
    openPopover('mode', el);
  });
  $('add-btn').addEventListener('click', () => {
    const el = h('div');
    el.appendChild(
      menuRow({
        ic: 'at',
        main: 'Mention a file',
        sub: '@',
        run: () => {
          const v = inputEl.value;
          setInput(v + (v && !/\s$/.test(v) ? ' @' : '@'));
          updateTypeahead();
        },
      })
    );
    el.appendChild(menuRow({ ic: 'image', main: 'Attach an image', sub: 'Needs a vision model', run: () => imageInput.click() }));
    el.appendChild(
      menuRow({
        ic: 'slash',
        main: 'Commands',
        sub: '/',
        run: () => {
          setInput('/');
          updateTypeahead();
        },
      })
    );
    el.appendChild(menuRow({ ic: 'voice', main: 'Voice conversation', sub: 'Talk hands-free', run: () => post('voice', { action: 'talk' }) }));
    el.appendChild(
      menuRow({
        ic: 'note',
        main: 'Remember something',
        sub: '#',
        run: () => setInput('# '),
      })
    );
    openPopover('add', el);
  });

  function openModelMenu() {
    const el = h('div');
    const list = h('div', 'model-list');
    const draw = (q = '') => {
      list.innerHTML = '';
      const shown = models.filter((m) => m.name.toLowerCase().includes(q.toLowerCase()));
      const local = shown.filter((m) => !m.cloud);
      const cloud = shown.filter((m) => m.cloud);
      const section = (title, items) => {
        if (!items.length) return;
        if (local.length && cloud.length) list.appendChild(h('div', 'menu-title', title));
        for (const m of items)
          list.appendChild(
            menuRow({ main: m.name, sub: m.size > 1e6 ? `${(m.size / 1e9).toFixed(1)} GB` : '', checked: m.name === config.model || m.name === `${config.model}:latest`, run: () => post('setSetting', { key: 'model', value: m.name }) })
          );
      };
      section('On this machine', local);
      section('Ollama cloud', cloud);
      if (!shown.length) {
        list.appendChild(h('div', 'menu-empty', modelsError ? `Could not list models: ${escapeHtml(String(modelsError).slice(0, 120))}` : models.length ? 'No match' : 'No models found'));
        if (q) list.appendChild(menuRow({ main: `Use "${q}"`, sub: 'as typed', run: () => post('setSetting', { key: 'model', value: q }) }));
      }
    };
    if (models.length > 7 || config.provider === 'openai-compatible') {
      const search = /** @type {HTMLInputElement} */ (h('input', 'menu-search'));
      search.type = 'text';
      search.placeholder = 'Search models';
      search.addEventListener('input', () => draw(search.value.trim()));
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') /** @type {HTMLElement} */ (list.querySelector('.menu-item'))?.click();
      });
      el.appendChild(search);
      setTimeout(() => search.focus(), 0);
    }
    el.appendChild(list);
    const foot = h('div', 'menu-foot');
    foot.appendChild(menuRow({ ic: 'gear', main: 'Provider settings', run: () => openDrawer('settings') }));
    el.appendChild(foot);
    draw();
    openPopover('model', el);
    if (!models.length) post('refreshModels');
  }
  $('model-badge').addEventListener('click', openModelMenu);

  // ---------- drawer ----------
  const PANELS = { history: $('panel-history'), settings: $('panel-settings'), approvals: $('panel-approvals'), memory: $('panel-memory') };
  let openTab = null;
  function closeDrawer() {
    drawer.classList.add('hidden');
    openTab = null;
    inputEl.focus({ preventScroll: true });
  }
  function openDrawer(tab) {
    closePopover();
    openTab = tab;
    for (const [name, el] of Object.entries(PANELS)) el.classList.toggle('hidden', name !== tab);
    drawer.querySelectorAll('.drawer-tab').forEach((t) => t.classList.toggle('active', /** @type {HTMLElement} */ (t).dataset.tab === tab));
    drawer.classList.remove('hidden');
    if (tab === 'history') post('listSessions');
    if (tab === 'memory') post('getMemory');
    if (tab === 'settings') renderSettings();
  }
  $('drawer-close').addEventListener('click', closeDrawer);
  drawer.querySelectorAll('.drawer-tab').forEach((t) => t.addEventListener('click', () => openDrawer(/** @type {HTMLElement} */ (t).dataset.tab)));

  function dayGroup(iso) {
    const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : days < 31 ? 'This month' : 'Older';
  }
  function renderSessions(items, currentId) {
    const el = PANELS.history;
    el.innerHTML = '';
    const top = h('div', 'panel-top');
    const search = /** @type {HTMLInputElement} */ (h('input'));
    search.type = 'search';
    search.placeholder = 'Search conversations';
    const fork = h('button', 'btn', `${icon('fork')}Fork current`);
    fork.title = 'Continue this conversation in a copy';
    fork.addEventListener('click', () => {
      post('forkSession');
      closeDrawer();
    });
    top.append(search, fork);
    const list = h('div', 'session-list');
    el.append(top, list);
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      list.innerHTML = '';
      let last = null;
      for (const s of items) {
        if (q && !(s.title || '').toLowerCase().includes(q)) continue;
        const g = dayGroup(s.updatedAt);
        if (g !== last) list.appendChild(h('div', 'section-title', g));
        last = g;
        const row = h('div', `session-row${s.id === currentId ? ' current' : ''}`, `<button class="session-open"><span class="t">${escapeHtml(s.title || 'New chat')}</span><span class="age">${ageOf(s.updatedAt)}</span></button><button class="icon-btn session-delete" title="Delete">${icon('trash')}</button>`);
        row.querySelector('.session-open').addEventListener('click', () => {
          post('loadSession', { id: s.id });
          closeDrawer();
        });
        row.querySelector('.session-delete').addEventListener('click', () => post('deleteSession', { id: s.id }));
        list.appendChild(row);
      }
      if (!list.children.length) list.appendChild(h('div', 'panel-note', items.length ? 'No conversations match.' : 'No conversations yet. They are saved per folder.'));
    };
    search.addEventListener('input', draw);
    draw();
  }

  // ---------- settings ----------
  const set = (key, value) => post('setSetting', { key, value });
  function switchEl(checked, onChange) {
    const label = h('label', 'switch', '<input type="checkbox"><span class="track"></span>');
    const input = label.querySelector('input');
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    return label;
  }
  function selectEl(value, options, onChange) {
    const sel = /** @type {HTMLSelectElement} */ (h('select'));
    for (const [v, text] of options) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = text;
      sel.appendChild(o);
    }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }
  function textEl({ value = '', placeholder = '', type = 'text', onChange }) {
    const input = /** @type {HTMLInputElement} */ (h('input'));
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    input.addEventListener('change', () => onChange(input.value));
    return input;
  }
  function row(label, desc, control, stack) {
    const el = h('div', `row${stack ? ' stack' : ''}`, `<div class="row-text"><div class="row-label">${escapeHtml(label)}</div>${desc ? `<div class="row-desc">${escapeHtml(desc)}</div>` : ''}</div>`);
    el.appendChild(h('div', 'row-control')).appendChild(control);
    return el;
  }
  function section(title, rows) {
    const el = h('div', 'section', `<div class="section-title">${escapeHtml(title)}</div>`);
    const card = el.appendChild(h('div', 'card'));
    rows.filter(Boolean).forEach((r) => card.appendChild(r));
    return el;
  }

  // Services that speak the OpenAI chat-completions API.
  const SERVICES = [
    ['OpenAI', 'https://api.openai.com'],
    ['OpenRouter', 'https://openrouter.ai/api'],
    ['Groq', 'https://api.groq.com/openai'],
    ['DeepSeek', 'https://api.deepseek.com'],
    ['Mistral', 'https://api.mistral.ai'],
    ['Together AI', 'https://api.together.xyz'],
    ['Fireworks AI', 'https://api.fireworks.ai/inference'],
    ['Cerebras', 'https://api.cerebras.ai'],
    ['xAI', 'https://api.x.ai'],
  ];

  function renderSettings() {
    const el = PANELS.settings;
    if (el.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && /** @type {HTMLInputElement} */ (document.activeElement).type !== 'checkbox') return; // don't pull a field out from under the cursor
    const c = config;
    const ollama = c.provider !== 'openai-compatible';
    el.innerHTML = '';
    const preset = SERVICES.find(([, host]) => host === c.host);
    const provider = selectEl(ollama ? 'ollama' : preset?.[0] || 'custom', [['ollama', 'Ollama (local)'], ...SERVICES.map(([n]) => [n, n]), ['custom', 'Custom endpoint']], (v) => {
      set('provider', v === 'ollama' ? 'ollama' : 'openai-compatible');
      const host = v === 'ollama' ? 'http://localhost:11434' : SERVICES.find(([n]) => n === v)?.[1];
      if (host) set('host', host);
    });
    const status = h('span', `conn ${modelsError ? 'bad' : modelsLoaded ? 'good' : ''}`);
    status.textContent = modelsError ? 'Not connected' : modelsLoaded ? `Connected · ${models.length} model${models.length === 1 ? '' : 's'}` : 'Checking…';
    const modelField = textEl({ value: c.model, placeholder: 'Model ID', onChange: (v) => v.trim() && set('model', v.trim()) });
    el.appendChild(
      section('Model', [
        row('Provider', '', provider),
        row('Status', modelsError ? String(modelsError).slice(0, 140) : '', status),
        row('Endpoint', '', textEl({ value: c.host, placeholder: 'http://localhost:11434', onChange: (v) => v.trim() && set('host', v.trim()) }), true),
        ollama ? null : row('API key', 'Saved in your VS Code user settings.', textEl({ type: 'password', placeholder: c.hasApiKey ? 'Saved. Type to replace' : 'Paste your key', onChange: (v) => v && set('apiKey', v) }), true),
        row('Model', 'You can also switch models from the message box.', modelField, true),
        c.profiles?.length ? row('Profile', '', selectEl(c.activeProfile || '', [['', 'None'], ...c.profiles.map((p) => [p, p])], (v) => post('setProfile', { name: v }))) : null,
        ollama ? row('Thinking', 'Reasoning models think before each step. Slow on a laptop.', selectEl(c.thinking || 'auto', [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']], (v) => set('thinking', v))) : null,
        row('Tool calling', '', selectEl(c.toolCalling || 'auto', [['auto', 'Automatic'], ['native', 'Native'], ['text', 'Text protocol']], (v) => set('toolCalling', v))),
      ])
    );
    el.appendChild(
      section('Behaviour', [
        row('Sandbox', 'What commands may touch.', selectEl(c.sandboxMode || 'danger-full-access', [['read-only', 'Read-only'], ['workspace-write', 'This folder only'], ['danger-full-access', 'No sandbox']], (v) => set('sandboxMode', v))),
        row('Test command', 'Runs after a turn that changed files. Failures go back to the model.', textEl({ value: c.testCommand || '', placeholder: 'npm test', onChange: (v) => set('testCommand', v.trim()) }), true),
        row('Step limit', 'Model calls allowed per message.', textEl({ type: 'number', value: String(c.maxSteps ?? 50), onChange: (v) => parseInt(v, 10) >= 1 && set('maxSteps', Math.min(500, parseInt(v, 10))) })),
        row('Review approvals with a model', 'Safe actions are approved for you.', switchEl(c.approveForMe, (v) => set('approveForMe', v))),
        row('Desktop notifications', 'When Cortex finishes or needs you and VS Code is in the background.', switchEl(c.notifications !== false, (v) => set('notifications', v))),
        row('Mirror commands to a terminal', '', switchEl(c.useTerminal, (v) => set('useTerminal', v))),
        row('Animate edits in the diff view', '', switchEl(c.animateEdits, (v) => set('animateEdits', v))),
      ])
    );
    el.appendChild(
      section('Voice', [
        row('Speech recognition', c.voiceEngine === 'api' ? 'Recordings are sent to your provider.' : 'On this computer. Audio never leaves it.', selectEl(c.voiceEngine || 'local', [['local', 'This computer'], ['api', 'API provider']], (v) => set('voice.engine', v))),
        c.voiceEngine === 'api'
          ? null
          : row('Model', 'Larger is more accurate and slower. ".en" models are English only.', selectEl(c.voiceModel || 'auto', ['auto', 'tiny.en', 'base.en', 'small.en', 'medium.en', 'base', 'small', 'medium'].map((m) => [m, m === 'auto' ? 'Automatic' : m]), (v) => set('voice.model', v))),
        row('Send dictation straight away', 'Otherwise it goes in the message box first.', switchEl(c.voiceAutoSend, (v) => set('voice.autoSend', v))),
      ])
    );
    const tools = h('div', 'section', '<div class="section-title">Tools</div>');
    const grid = tools.appendChild(h('div', 'btn-grid'));
    for (const [text, command, title] of [
      ['Write commit message', 'cortex.generateCommitMessage', 'From the staged changes'],
      ['Build code index', 'cortex.buildCodeIndex', 'For searching by meaning'],
      ['Benchmark my models', 'cortex.benchmarkModels', 'Score your installed models on real tasks'],
      ['Show logs', 'cortex.showLogs', 'The Cortex output channel'],
      ['Audit log', 'cortex.showAuditLog', 'Everything Cortex ran here'],
      ['All settings', 'openSettings', 'Every Cortex setting'],
    ]) {
      const b = grid.appendChild(h('button', 'btn'));
      b.textContent = text;
      b.title = title;
      b.addEventListener('click', () => {
        post('runCommand', { command });
        closeDrawer();
      });
    }
    el.appendChild(tools);
  }

  function renderApprovals(toolNames, enabled) {
    const el = PANELS.approvals;
    el.innerHTML = '<div class="panel-note">Actions switched on here never ask, in this workspace. Destructive commands (rm -rf, sudo, force-push) always do.</div>';
    const NAMES = { write_file: 'Create or overwrite files', append_to_file: 'Add to the end of files', edit_file: 'Edit files', multi_edit: 'Edit several files at once', delete_file: 'Delete files', rename_file: 'Move and rename files', run_command: 'Run any command', run_background: 'Start background processes', stop_background_process: 'Stop background processes', git_commit: 'Commit', notify_webhook: 'Send webhook notifications' };
    const card = el.appendChild(h('div', 'card'));
    for (const name of toolNames) card.appendChild(row(NAMES[name] || labelOf(name), '', switchEl(enabled.includes(name), (v) => post('setAutoApproveTool', { name, enabled: v }))));
  }

  function renderMemory({ notes, files, tokens }) {
    const el = PANELS.memory;
    if (el.contains(document.activeElement) && /** @type {HTMLInputElement} */ (document.activeElement).value) return; // mid-typing
    el.innerHTML = '';
    const add = /** @type {HTMLInputElement} */ (h('input'));
    add.type = 'text';
    add.placeholder = 'Add a note, e.g. Use pnpm, not npm';
    add.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !add.value.trim()) return;
      const text = add.value;
      add.value = '';
      post('addMemory', { text });
    });
    const sec = el.appendChild(h('div', 'section', `<div class="section-title split"><span>Notes</span><span class="n">${notes.length ? `${fmtTok(tokens)} tokens` : ''}</span></div><div class="panel-note">What Cortex knows about this project. Sent with every message; it adds notes as it learns. Type <code># something</code> in the message box to add one from there.</div>`));
    sec.appendChild(add);
    const list = sec.appendChild(h('div', 'note-list'));
    notes.forEach((n, i) => {
      const r = list.appendChild(h('div', 'note-row', `<div class="note-text">${escapeHtml(n.text)}</div>${n.date ? `<span class="age">${ageOf(n.date)}</span>` : ''}<button class="icon-btn" title="Forget this">${icon('trash')}</button>`));
      r.querySelector('button').addEventListener('click', () => post('removeMemory', { index: i, text: n.text }));
    });
    if (!notes.length) list.appendChild(h('div', 'panel-note', 'No notes yet.'));
    const edit = sec.appendChild(h('button', 'link', 'Edit as a file'));
    edit.addEventListener('click', () => post('openMemory', {}));

    const fsec = el.appendChild(h('div', 'section', '<div class="section-title">Instruction files</div><div class="panel-note">Rules you wrote for Cortex to follow, read at the start of every turn.</div>'));
    if (files.length) {
      const card = fsec.appendChild(h('div', 'card'));
      for (const f of files) {
        const open = h('button', 'btn', 'Open');
        open.addEventListener('click', () => post('openMemory', { file: f.file }));
        card.appendChild(row(f.path, `${f.scope}, ${fmtTok(f.tokens)} tokens`, open));
      }
    } else {
      const b = fsec.appendChild(h('button', 'btn', 'Create one from this project'));
      b.addEventListener('click', () => {
        closeDrawer();
        post('send', { text: '/init' });
      });
    }
  }

  // ---------- host messages ----------
  function resetTranscript() {
    setWorking(null);
    messagesEl.innerHTML = '';
    assistantEl = null;
    assistantBuf = '';
    thinking = null;
    group = null;
    $('todo').classList.add('hidden');
    if (pending) closeApproval();
  }

  function restoreSession(messages) {
    resetTranscript();
    if (!messages.length) return showEmptyState();
    const READ_ONLY = new Set(Object.entries(TOOLS).filter(([, t]) => t[2]).map(([n]) => n));
    for (const m of messages) {
      if (m.role === 'user') addUserMessage(m.text, m.image);
      else if (m.role === 'assistant') {
        const text = stripLeaks(m.text);
        if (text.trim()) {
          assistantEl = null;
          renderAssistant(text);
          assistantEl = null;
        }
      } else if (m.role === 'tool') {
        const ro = READ_ONLY.has(m.name);
        const block = createToolBlock(m.name, m.args, `r${Math.random().toString(36).slice(2)}`, ro);
        if (ro) addToGroup(block);
        else {
          group = null;
          append(block);
        }
        if (m.result !== undefined) addToolResult({ id: block.dataset.callId, result: m.result, isError: m.isError });
        else setStatus(block, 'ok');
        if (!isCommand(m.name) && !m.isError) block.classList.add('collapsed');
      } else addNote(m.text);
    }
    scrollToBottom(true);
  }

  function renderConfig(msg) {
    config = msg;
    $('model-badge').querySelector('.model-name').textContent = msg.model || 'Choose a model';
    const mode = MODES[msg.permissionMode] ? msg.permissionMode : 'ask';
    const btn = $('mode-btn');
    btn.dataset.mode = mode;
    btn.querySelector('.mode-icon').innerHTML = icon(MODES[mode][0]);
    btn.querySelector('.label').textContent = MODES[mode][3];
    composerEl.dataset.mode = mode;
    inputEl.placeholder = mode === 'plan' ? 'Describe what to plan' : 'Ask Cortex to build, fix or explain';
    refreshEmptyState();
    if (openTab === 'settings') renderSettings();
  }

  const handlers = {
    // the same title-bar button again closes it
    openTab: (m) => (openTab === m.tab ? closeDrawer() : openDrawer(m.tab)),
    config: renderConfig,
    models: (m) => {
      models = m.items || [];
      modelsError = m.error;
      modelsLoaded = true;
      refreshEmptyState();
      if (popover?.dataset.kind === 'model') {
        closePopover();
        openModelMenu();
      }
      if (openTab === 'settings') renderSettings();
    },
    commands: (m) => (slashCommands = m.items || []),
    workspaceInfo: (m) => {
      wsInfo = m;
      refreshEmptyState();
    },
    editorContext: renderEditorContext,
    queue: (m) => renderQueue(m.items || []),
    autoApproveTools: (m) => renderApprovals(m.tools, m.enabled),
    memory: renderMemory,
    memorySaved: (m) => {
      messagesEl.querySelector('.empty-state')?.remove();
      const n = addNote(`Saved to memory: ${m.text}`);
      const b = n.appendChild(h('button', 'link', 'View memory'));
      b.addEventListener('click', () => openDrawer('memory'));
    },
    context: setContext,
    openContext: () => (closeDrawer(), openContextMenu()),
    voice: renderVoice,
    voiceLevel: (m) => drawLevel(m.level),
    voiceText: (m) => {
      const v = inputEl.value;
      setInput(v.trim() ? `${v.replace(/\s*$/, '')} ${m.text}` : m.text);
    },
    sessions: (m) => renderSessions(m.items, m.currentId),
    restoreSession: (m) => restoreSession(m.messages),
    banner: (m) => {
      bannerEl.textContent = m.text;
      bannerEl.classList.remove('hidden');
    },
    insertText: (m) => setInput(m.replace ? m.text : m.text + (inputEl.value ? `\n${inputEl.value}` : '')),
    userMessage: (m) => addUserMessage(m.text, m.image),
    attached: (m) => addAttached(m.paths || []),
    files: (m) => {
      fileList = m.files || [];
      filesAt = Date.now();
      if (menuKind === 'file') updateTypeahead();
    },
    step: () => {
      // A new model call: text so far belongs to the previous one.
      if (assistantEl) {
        assistantEl = null;
        assistantBuf = '';
      }
      if (busy && !(thinking && !thinking.done)) setWorking('Thinking');
    },
    thinking: (m) => appendThinking(m.text),
    token: (m) => appendToken(m.text),
    notice: (m) => addNote(m.text),
    toolCall: (m) => {
      const b = addToolCall(m.name, m.args, m.id, m.readOnly);
      b._args = m.args;
    },
    toolOutput: (m) => addOutput(m.id, m.chunk),
    needsApproval: showApproval,
    approvalCancelled: (m) => cancelApproval(m.id),
    autoReview: (m) => {
      if (m.safe) findBlock(m.id)?.querySelector('.tool-header').setAttribute('title', `Approved by review: ${m.reason}`);
    },
    toolResult: addToolResult,
    subTaskCall: (m) => addSubTaskLine(`${labelOf(m.name)} ${summarizeArgs(m.name, m.args)}`),
    subTaskResult: (m) => m.isError && addSubTaskLine(String(m.result).slice(0, 200), true),
    testRun: (m) => {
      const block = append(createToolBlock('run_command', { command: m.command }, `t${Date.now()}`));
      addToolResult({ id: block.dataset.callId, result: m.result, isError: false });
    },
    checkpointCreated: addChanges,
    reverted: (m) => {
      const b = findBlock(m.id);
      if (!b) return;
      b.classList.add('reverted', 'collapsed');
      b.querySelector('.revert-btn')?.remove();
      setStatus(b, 'error', 'Reverted');
    },
    rewound: (m) => {
      restoreSession(m.messages);
      addNote(m.paths.length ? `Rewound. Restored ${m.paths.join(', ')}.` : 'Rewound.');
    },
    turnReverted: (m) => {
      messagesEl.querySelectorAll('.changes .undo').forEach((b) => b.remove());
      addNote(`Undid the last turn's changes to ${m.paths.join(', ') || 'no files'}.`);
    },
    usage: (m) => setContext({ budget: m.contextBudget, actual: m.promptTokens, stats: m.stats }),
    perfHint: (m) => {
      const div = h('div', 'notice-card', `<div class="notice-title">Replies will be slow with ${escapeHtml(m.model)}</div><div class="notice-text">Only ${m.gpuPercent}% of it fits on your GPU.${m.suggest ? ` ${escapeHtml(m.suggest)} is already installed and fits.` : ' A smaller model would run several times faster.'}</div><div class="btn-row"></div>`);
      const b = div.querySelector('.btn-row').appendChild(h('button', 'btn primary'));
      b.textContent = m.suggest ? `Switch to ${m.suggest}` : 'Choose a model';
      b.addEventListener('click', () => {
        if (m.suggest) {
          set('model', m.suggest);
          div.remove();
        } else openModelMenu();
      });
      const x = div.querySelector('.btn-row').appendChild(h('button', 'btn'));
      x.textContent = 'Dismiss';
      x.addEventListener('click', () => div.remove());
      append(div);
      scrollToBottom();
    },
    final: (m) => finalize(m.text, m.steps, m.elapsedMs),
    error: (m) => {
      finishThinking();
      setWorking(null);
      if (assistantBuf) renderStreaming();
      setWorking(null);
      assistantEl = null;
      assistantBuf = '';
      group = null;
      addError(m.text);
    },
    busy: (m) => setBusy(m.value),
    cleared: () => {
      resetTranscript();
      showEmptyState();
      inputEl.focus();
    },
  };
  window.addEventListener('message', (e) => handlers[e.data?.type]?.(e.data));

  renderConfig({ ...config, model: $('model-badge').querySelector('.model-name').textContent, permissionMode: 'ask' });
  onInputChanged();
  post('ready');
  showEmptyState();
})();
