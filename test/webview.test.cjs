// Drives the real chat webview (the HTML the provider renders, plus
// media/render.js and media/main.js) in jsdom, feeding it the same messages
// the extension host posts, and checks what ends up on screen.
//
// Every bug here was invisible to the module tests, because each was in how
// the panel reacted to a sequence of messages:
//   - an approved action's result never rendered (the leftover approval row
//     made addToolResult bail out), so command output and the Revert button
//     never appeared under the default "ask me" policy;
//   - a streamed tool call showed up as raw JSON — whole files of it;
//   - Stop left the approval buttons live.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

const MOCK_ID = path.join(__dirname, '__vscode_webview_mock__.js');
if (!require.cache[MOCK_ID]) {
  require.cache[MOCK_ID] = /** @type {any} */ ({
    id: MOCK_ID,
    filename: MOCK_ID,
    loaded: true,
    exports: {
      Uri: { file: (p) => ({ fsPath: p }), parse: (s) => ({ fsPath: s }), joinPath: (b, ...r) => ({ fsPath: path.join(b.fsPath, ...r) }) },
      EventEmitter: class {
        constructor() {
          this.event = () => ({ dispose() {} });
        }
        fire() {}
      },
      workspace: { workspaceFolders: undefined, getConfiguration: () => ({ get: () => undefined }) },
      window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) },
      env: {},
    },
  });
  const anyModule = /** @type {any} */ (Module);
  const originalResolve = anyModule._resolveFilename;
  anyModule._resolveFilename = function (request, ...args) {
    if (request === 'vscode') return MOCK_ID;
    return originalResolve.call(this, request, ...args);
  };
}

const { ChatViewProvider } = require('../src/chatViewProvider.cjs');
const MEDIA = path.join(__dirname, '..', 'media');

// Each jsdom window runs its own timers (the working indicator's clock,
// requestAnimationFrame); left open they keep the test process alive.
const openWindows = [];
test.afterEach(() => {
  while (openWindows.length) openWindows.pop().close();
});

function openPanel() {
  const provider = new ChatViewProvider(
    { extensionUri: { fsPath: path.join(__dirname, '..') }, workspaceState: { get: (_k, d) => d, update() {} } },
    null
  );
  const html = provider
    .renderHtml({ cspSource: '', asWebviewUri: (u) => u.fsPath })
    .replace(/<script[^>]*><\/script>/g, ''); // scripts are run by hand below, in order
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  openWindows.push(window);
  const sent = [];
  window.acquireVsCodeApi = () => ({ postMessage: (m) => sent.push(m) });
  window.eval(fs.readFileSync(path.join(MEDIA, 'render.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(MEDIA, 'main.js'), 'utf8'));

  const doc = window.document;
  const post = (msg) => window.dispatchEvent(new window.MessageEvent('message', { data: msg }));
  const frame = () => new Promise((r) => window.requestAnimationFrame(() => r()));
  return { window, doc, sent, post, frame, $: (sel) => doc.querySelector(sel), $$: (sel) => [...doc.querySelectorAll(sel)] };
}

test('the result of an approved action is shown, with its revert button', () => {
  const ui = openPanel();
  ui.post({ type: 'busy', value: true });
  ui.post({ type: 'toolCall', id: 'c1', name: 'edit_file', args: { path: 'a.js', old_str: 'x', new_str: 'y' } });
  ui.post({
    type: 'needsApproval',
    id: 'c1',
    name: 'edit_file',
    args: { path: 'a.js' },
    diffView: { files: [{ path: 'a.js', hunks: [{ oldStart: 1, newStart: 1, lines: [{ t: '-', s: 'x' }, { t: '+', s: 'y' }] }] }], add: 1, del: 1 },
    diffId: 'c1',
  });

  const card = ui.$('.tool-block[data-call-id="c1"]');
  assert.ok(card.querySelector('.diff-add'), 'the proposed diff is shown for review');
  const [approve] = ui.$$('#approval .approval-row button');
  assert.match(approve.textContent, /Yes/);
  assert.ok(ui.$('#composer').classList.contains('hidden'), 'the question takes the composer\'s place');
  approve.click();
  assert.ok(ui.$('#approval').classList.contains('hidden'));
  assert.deepStrictEqual({ ...ui.sent.find((m) => m.type === 'approve') }, { type: 'approve', id: 'c1', approved: true });

  ui.post({ type: 'toolResult', id: 'c1', result: 'OK: edited a.js', isError: false, revertAvailable: true, diffView: null });
  assert.strictEqual(card.querySelector('.tool-body.result')?.textContent, 'OK: edited a.js');
  assert.ok(card.querySelector('.revert-btn'), 'revert must be offered for an approved edit');
  assert.strictEqual(card.querySelector('.status').textContent, 'ok');
});

test('a rejected action does not repeat the decline text as a result', () => {
  const ui = openPanel();
  ui.post({ type: 'toolCall', id: 'c2', name: 'run_command', args: { command: 'rm -rf build' } });
  ui.post({ type: 'needsApproval', id: 'c2', name: 'run_command', args: { command: 'rm -rf build' } });
  const card = ui.$('.tool-block[data-call-id="c2"]');
  assert.match(ui.$('#approval').textContent, /rm -rf build/, 'the command being approved is visible');
  [...ui.$$('#approval .approval-row button')].find((b) => /No$/.test(b.textContent)).click();
  ui.post({ type: 'toolResult', id: 'c2', result: 'User declined this action.', isError: true });
  assert.strictEqual(card.querySelector('.tool-body.result'), null);
  assert.match(card.textContent, /Rejected/);
});

test('Stop turns an open approval card into "Cancelled" with no live buttons', () => {
  const ui = openPanel();
  ui.post({ type: 'toolCall', id: 'c3', name: 'write_file', args: { path: 'b.js' } });
  ui.post({ type: 'needsApproval', id: 'c3', name: 'write_file', args: { path: 'b.js' } });
  ui.post({ type: 'approvalCancelled', id: 'c3' });
  const card = ui.$('.tool-block[data-call-id="c3"]');
  assert.strictEqual(ui.$$('.approval-row button').length, 0);
  assert.match(card.textContent, /Cancelled/);
});

test('a streamed tool call shows as a card, never as raw JSON', async () => {
  const ui = openPanel();
  ui.post({ type: 'busy', value: true });
  for (const t of ['I will create it.\n', 'TOOL_CALL: {"name": "write_file", ', '"arguments": {"path": "x.js", "content": "secret body"}}']) {
    ui.post({ type: 'token', text: t });
  }
  await ui.frame();
  const transcript = ui.$('#messages').textContent;
  assert.doesNotMatch(transcript, /TOOL_CALL|secret body/);
  assert.match(transcript, /I will create it\./);
  assert.match(ui.$('.working').textContent, /Preparing write/);

  ui.post({ type: 'toolCall', id: 'c4', name: 'write_file', args: { path: 'x.js', content: 'secret body' } });
  assert.strictEqual(ui.$('.tool-block[data-call-id="c4"] .args').textContent, 'x.js');
  assert.doesNotMatch(ui.$('#messages').textContent, /secret body/);
});

test('reasoning from a thinking model is shown, then collapsed to a summary', async () => {
  const ui = openPanel();
  ui.post({ type: 'busy', value: true });
  assert.ok(ui.$('.working'), 'something is visible before the first token');
  ui.post({ type: 'thinking', text: 'The user wants…' });
  assert.match(ui.$('.thinking-body').textContent, /The user wants/);
  ui.post({ type: 'token', text: 'Answer.' });
  await ui.frame();
  assert.match(ui.$('.thinking summary').textContent, /Thought for \d+s/);
  ui.post({ type: 'final', text: 'Answer.', steps: 1, elapsedMs: 1200 });
  ui.post({ type: 'busy', value: false });
  assert.strictEqual(ui.$('.working'), null, 'the working line goes away when the turn ends');
  assert.match(ui.$('.msg.assistant').textContent, /Answer\./);
});

test('successful reads collapse; errors stay open', () => {
  const ui = openPanel();
  ui.post({ type: 'toolCall', id: 'r1', name: 'read_file', args: { path: 'a.js' }, readOnly: true });
  ui.post({ type: 'toolResult', id: 'r1', result: '1\tconst a = 1;', isError: false });
  ui.post({ type: 'toolCall', id: 'r2', name: 'read_file', args: { path: 'nope.js' }, readOnly: true });
  ui.post({ type: 'toolResult', id: 'r2', result: 'ERROR: file not found: nope.js', isError: true });
  assert.ok(ui.$('[data-call-id="r1"]').classList.contains('collapsed'));
  assert.ok(!ui.$('[data-call-id="r2"]').classList.contains('collapsed'));
});

test('a resumed chat replays tool calls as cards', () => {
  const ui = openPanel();
  ui.post({
    type: 'restoreSession',
    messages: [
      { role: 'user', text: 'fix it' },
      { role: 'tool', name: 'edit_file', args: { path: 'a.js' }, result: 'OK: edited a.js', isError: false },
      { role: 'assistant', text: 'Fixed.' },
    ],
  });
  assert.strictEqual(ui.$('.tool-block .args').textContent, 'a.js');
  assert.match(ui.$('.tool-block').textContent, /OK: edited a\.js/);
});

test('clicking the model name opens the picker, and picking one switches to it', () => {
  const ui = openPanel();
  ui.post({ type: 'config', provider: 'ollama', model: 'a:7b', permissionMode: 'ask' });
  ui.post({ type: 'models', items: [{ name: 'a:7b', size: 4e9 }, { name: 'b:3b', size: 2e9 }, { name: 'c:cloud', size: 300, cloud: true }], error: null });
  ui.$('#model-badge').click();
  assert.ok(ui.$('.popover .checked').textContent.includes('a:7b'));
  [...ui.$$('.popover .menu-item')].find((b) => b.textContent.includes('b:3b')).click();
  assert.deepStrictEqual({ ...ui.sent.find((m) => m.type === 'setSetting') }, { type: 'setSetting', key: 'model', value: 'b:3b' });
});

test('provider settings expose API presets and keep model choice live', () => {
  const ui = openPanel();
  ui.post({ type: 'config', provider: 'ollama', host: 'http://localhost:11434', model: 'qwen2.5-coder:7b' });
  ui.post({ type: 'openTab', tab: 'settings' });

  const provider = ui.$('#panel-settings select');
  assert.ok([...provider.options].some((option) => option.textContent === 'OpenRouter'));
  provider.value = 'OpenAI';
  provider.dispatchEvent(new ui.window.Event('change'));

  assert.ok(ui.sent.some((message) => message.type === 'setSetting' && message.key === 'provider' && message.value === 'openai-compatible'));
  assert.ok(ui.sent.some((message) => message.type === 'setSetting' && message.key === 'host' && message.value === 'https://api.openai.com'));
  assert.ok(!ui.sent.some((message) => message.type === 'setSetting' && message.key === 'model'), 'the live provider model list, not a stale preset ID, determines the model');
});

test('prose before a tool call survives even when the call arrives before a frame renders', () => {
  const ui = openPanel();
  ui.post({ type: 'token', text: 'Checking the config first.\nTOOL_CALL: {"name": "read_file"' });
  ui.post({ type: 'toolCall', id: 'f1', name: 'read_file', args: { path: 'c.json' }, readOnly: true }); // no frame in between
  assert.match(ui.$('.msg.assistant').textContent, /Checking the config first\./);
  assert.doesNotMatch(ui.$('#messages').textContent, /TOOL_CALL/);
});

test('typing @ offers workspace files, and Enter inserts the picked one', () => {
  const ui = openPanel();
  const input = ui.$('#input');
  const type = (value) => {
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new ui.window.Event('input'));
  };
  type('look at @app');
  assert.ok(ui.sent.some((m) => m.type === 'listFiles'), 'the file list is requested');
  ui.post({ type: 'files', files: ['src/app.js', 'src/other.js', 'test/app.test.js'] });
  const items = ui.$$('#mention-menu .mention-item');
  assert.strictEqual(items[0].textContent, 'app.jssrc/');
  input.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.strictEqual(input.value, 'look at @src/app.js ');
  assert.ok(!ui.sent.some((m) => m.type === 'send'), 'Enter picked the file instead of sending');
  assert.ok(ui.$('#mention-menu').classList.contains('hidden'));
});

test('the last user message offers Retry and Edit; older ones do not', () => {
  const ui = openPanel();
  ui.post({ type: 'userMessage', text: 'one' });
  ui.post({ type: 'final', text: 'ok', steps: 1, elapsedMs: 10 });
  ui.post({ type: 'userMessage', text: 'two' });
  assert.strictEqual(ui.$$('.msg-actions').length, 1);
  assert.strictEqual(ui.$('.msg-actions').previousElementSibling.textContent, 'two');
  [...ui.$$('.msg-actions button')].find((b) => /Retry/.test(b.textContent)).click();
  assert.ok(ui.sent.some((m) => m.type === 'retryLast'));
  ui.post({ type: 'attached', paths: ['src/app.js'] });
  assert.match(ui.$('.attached-row').textContent, /src\/app\.js/);
});

test('an approval can be declined with what to do instead, or trusted from here on', () => {
  const ui = openPanel();
  const ask = (id, always) => {
    ui.post({ type: 'toolCall', id, name: 'run_command', args: { command: 'npm test' } });
    ui.post({ type: 'needsApproval', id, name: 'run_command', args: { command: 'npm test' }, always });
  };
  ask('q1', 'Yes, and don\'t ask again for "npm test"');
  const fb = ui.$('#approval-feedback');
  fb.value = 'use pnpm';
  fb.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.deepStrictEqual({ ...ui.sent.find((m) => m.id === 'q1') }, { type: 'approve', id: 'q1', approved: false, feedback: 'use pnpm' });

  ask('q2', 'Yes, and don\'t ask again for "npm test"');
  ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: '2' }));
  assert.deepStrictEqual({ ...ui.sent.find((m) => m.id === 'q2') }, { type: 'approve', id: 'q2', approved: true, always: true });

  ask('q3', null);
  assert.strictEqual(ui.$$('#approval .opt').length, 2, 'no "don\'t ask again" when the host does not offer it');
});

test('command output streams in, then shows the exit code without protocol text', () => {
  const ui = openPanel();
  ui.post({ type: 'busy', value: true });
  ui.post({ type: 'toolCall', id: 'x', name: 'run_command', args: { command: 'npm test' } });
  ui.post({ type: 'toolOutput', id: 'x', chunk: 'running 1\n' });
  const card = ui.$('[data-call-id="x"]');
  assert.match(card.querySelector('.io-out').textContent, /running 1/);
  ui.post({ type: 'toolResult', id: 'x', result: 'EXIT CODE: 1\nSTDOUT:\nrunning 1\nSTDERR:\nboom', isError: false });
  assert.strictEqual(card.querySelector('.io-out').textContent, 'running 1\nboom');
  assert.strictEqual(card.querySelector('.status').textContent, 'exit 1');
});

test('consecutive reads fold into one line; a change starts a new one', () => {
  const ui = openPanel();
  for (const [id, name] of [['1', 'read_file'], ['2', 'read_file'], ['3', 'search_code']]) {
    ui.post({ type: 'toolCall', id, name, args: { path: `${id}.js`, pattern: 'x' }, readOnly: true });
    ui.post({ type: 'toolResult', id, result: 'ok', isError: false });
  }
  assert.strictEqual(ui.$('.group-label').textContent, 'Explored 2 files, 1 search');
  ui.post({ type: 'toolCall', id: '4', name: 'edit_file', args: { path: 'a.js' } });
  ui.post({ type: 'toolCall', id: '5', name: 'read_file', args: { path: 'b.js' }, readOnly: true });
  assert.strictEqual(ui.$$('.group').length, 2);
});

test('a message typed while working is sent to the host to queue, and Stop shows when the box is empty', () => {
  const ui = openPanel();
  ui.post({ type: 'busy', value: true });
  assert.ok(!ui.$('#stop-btn').classList.contains('hidden'));
  const input = ui.$('#input');
  input.value = 'also add tests';
  input.dispatchEvent(new ui.window.Event('input'));
  assert.ok(ui.$('#stop-btn').classList.contains('hidden'));
  input.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.ok(ui.sent.some((m) => m.type === 'send' && m.text === 'also add tests'));
  ui.post({ type: 'queue', items: ['also add tests'] });
  assert.match(ui.$('#queue').textContent, /also add tests/);
});

test('an unreachable server is shown before anything is sent', () => {
  const ui = openPanel();
  ui.post({ type: 'config', provider: 'ollama', model: 'a', permissionMode: 'ask' });
  ui.post({ type: 'models', items: [], error: 'fetch failed' });
  assert.match(ui.$('.empty-state').textContent, /Ollama is not running/);
  ui.$('.empty-state [data-act="retry"]').click();
  assert.ok(ui.sent.some((m) => m.type === 'refreshModels'));
});

test('the changed-files summary opens files and undoes the turn', () => {
  const ui = openPanel();
  ui.post({ type: 'checkpointCreated', id: 't', count: 1, files: [{ path: 'src/a.js', add: 2, del: 1, note: '' }] });
  ui.$('.changes-row').click();
  ui.$('.changes .undo').click();
  assert.ok(ui.sent.some((m) => m.type === 'openFile' && m.path === 'src/a.js'));
  assert.ok(ui.sent.some((m) => m.type === 'revertTurn'));
});

test('the context gauge opens a breakdown, corrected by the real token count', () => {
  const ui = openPanel();
  ui.post({ type: 'userMessage', text: 'hi' });
  ui.post({ type: 'context', budget: 8000, parts: { instructions: 1000, tools: 500, rules: 0, memory: 0, conversation: 300, files: 200 } });
  assert.match(ui.$('#context-meter').textContent, /25%/);
  ui.$('#context-meter').click();
  assert.ok(ui.sent.some((m) => m.type === 'getContext'));
  ui.post({ type: 'usage', contextBudget: 8000, promptTokens: 4000, stats: { in: 4000, out: 100, requests: 1, generateMs: 2000, timedOut: 100 } });
  const text = ui.$('.ctx').textContent;
  assert.match(text, /4\.0k of 8\.0k/);
  assert.match(text, /Tools1\.0k/, 'parts are scaled with the total');
  assert.match(text, /50 tokens\/s/);
  ui.$('[data-c="compact"]').click();
  assert.ok(ui.sent.some((m) => m.type === 'compact'));
});

test('memory shows each note and instruction file, and can forget or add', () => {
  const ui = openPanel();
  ui.post({ type: 'openTab', tab: 'memory' });
  ui.post({ type: 'memory', tokens: 20, notes: [{ text: 'Use <pnpm>', date: null }], files: [{ path: 'AGENTS.md', file: '/w/AGENTS.md', scope: 'this project', tokens: 12 }] });
  assert.strictEqual(ui.$('.note-text').textContent, 'Use <pnpm>');
  ui.$('.note-row button').click();
  assert.deepStrictEqual({ ...ui.sent.find((m) => m.type === 'removeMemory') }, { type: 'removeMemory', index: 0, text: 'Use <pnpm>' });
  const add = ui.$('#panel-memory input');
  add.value = 'Deploy on Fridays';
  add.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.ok(ui.sent.some((m) => m.type === 'addMemory' && m.text === 'Deploy on Fridays'));
});

test('dictation: listening shows a bar, Enter finishes, the words land in the box', () => {
  const ui = openPanel();
  ui.$('#mic-btn').click();
  assert.ok(ui.sent.some((m) => m.type === 'voice' && m.action === 'dictate'));
  ui.post({ type: 'voice', state: 'listening' });
  assert.match(ui.$('#voice').textContent, /Listening/);
  ui.post({ type: 'voiceLevel', level: 0.7 });
  assert.match(ui.$$('.bars i').pop().style.transform, /0\.70/);
  ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.ok(ui.sent.some((m) => m.type === 'voice' && m.action === 'stop'));
  ui.post({ type: 'voice', state: 'idle' });
  ui.$('#input').value = 'Please';
  ui.post({ type: 'voiceText', text: 'rename getUser' });
  assert.strictEqual(ui.$('#input').value, 'Please rename getUser');
  assert.ok(!ui.sent.some((m) => m.type === 'send'), 'read it over before it goes');
});

test('holding Space in an empty box talks; a tap is just a space', async () => {
  const ui = openPanel();
  const key = (type) => ui.$('#input').dispatchEvent(new ui.window.KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true }));
  key('keydown');
  key('keyup');
  assert.strictEqual(ui.$('#input').value, ' ');
  ui.$('#input').value = '';
  key('keydown');
  await new Promise((r) => setTimeout(r, 420));
  key('keyup');
  assert.deepStrictEqual(ui.sent.filter((m) => m.type === 'voice').map((m) => m.action), ['dictate', 'stop']);
});

test('voice asks before installing anything', () => {
  const ui = openPanel();
  ui.post({ type: 'voice', state: 'needsSetup' });
  assert.match(ui.$('#voice-setup').textContent, /never leave it/);
  assert.ok(!ui.sent.some((m) => m.action === 'setup'));
  ui.$('#voice-setup .primary').click();
  assert.ok(ui.sent.some((m) => m.action === 'setup'));
});
