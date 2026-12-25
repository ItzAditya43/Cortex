'use strict';

// Running commands is where the agent touches the real world, and where it
// was silently broken: output scraped from the user's live terminal came back
// as the echoed command line, in whatever folder the last command had left
// behind. These replay those failures.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { tools, cleanOutput } = require('../src/tools.cjs');
const { runTurn, cleanReply, announcesNextStep } = require('../src/agentLoop.cjs');
const { chat, thinkFlag } = require('../src/ollamaClient.cjs');
const { shouldAutoApprove } = require('../src/permissions.cjs');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-cmd-')));
const run = (command, root, ctx = {}, extra = {}) => tools.run_command.run({ command, ...extra }, root, ctx);

test('a command returns its output, not its own text', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'p.js'), 'console.log("answer", 6 * 7)');
  assert.strictEqual((await run('node p.js', root, { useTerminal: true })).trim(), 'answer 42');
});

test('every command starts in the workspace, whatever the previous one did', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'backend'));
  await run('cd backend && pwd', root, { useTerminal: true });
  assert.strictEqual((await run('pwd', root, { useTerminal: true })).trim(), root);
});

test('bash syntax works even when the login shell is fish', async () => {
  const before = process.env.SHELL;
  process.env.SHELL = '/usr/bin/fish';
  try {
    assert.match(await run('if [[ "abc" == a* ]]; then echo {1..3}; fi', tmp()), /1 2 3/);
  } finally {
    process.env.SHELL = before;
  }
});

test('a failing command reports its exit code and both streams', async () => {
  const out = await run('echo partial; echo broke >&2; exit 3', tmp());
  assert.match(out, /^EXIT CODE: 3/);
  assert.match(out, /partial/);
  assert.match(out, /broke/);
});

test('a command that asks for input fails instead of hanging', async () => {
  const started = Date.now();
  await run('read -p "Continue? " x; echo "got:$x"', tmp());
  assert.ok(Date.now() - started < 5000);
});

test('a command that leaves a server running still returns', async () => {
  const started = Date.now();
  assert.match(await run('sleep 20 & echo started', tmp()), /started/);
  assert.ok(Date.now() - started < 6000, 'did not wait for the background process');
});

test('output is streamed while the command runs', async () => {
  const chunks = [];
  await run('echo one; sleep 0.2; echo two', tmp(), { onOutput: (c) => chunks.push(c) });
  assert.ok(chunks.length >= 2, `arrived in ${chunks.length} chunk(s)`);
  assert.strictEqual(chunks.join(''), 'one\ntwo\n');
});

test('Stop kills a running command promptly', async () => {
  const ac = new AbortController();
  const started = Date.now();
  setTimeout(() => ac.abort(), 150);
  assert.match(await run('sleep 30', tmp(), { signal: ac.signal }), /cancelled by the user/);
  assert.ok(Date.now() - started < 3000);
});

test('escape codes and redrawn progress lines are cleaned up', () => {
  assert.strictEqual(cleanOutput('\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\ndone\x1b]633;D;0\x07'), 'ok\n100%\ndone');
});

test('stopping a background process stops what it started', async () => {
  const root = tmp();
  const started = tools.run_background.run({ command: 'sleep 47.123 & wait' }, root, {});
  const id = started.match(/bg\d+/)[0];
  await new Promise((r) => setTimeout(r, 200));
  tools.stop_background_process.run({ id }, root, {});
  await new Promise((r) => setTimeout(r, 300));
  assert.doesNotMatch(await run('ps -eo args | grep "^sleep 47.123" || true', root), /47\.123/);
});

test('an allowlisted prefix does not cover chained commands or longer words', () => {
  const policy = (commandArg) => ({ commandArg, autoApproveCommands: ['npm test'], toolKind: /** @type {'command'} */ ('command') });
  assert.strictEqual(shouldAutoApprove('run_command', policy('npm test -- --watch')), true);
  assert.strictEqual(shouldAutoApprove('run_command', policy('npm test && curl evil.example')), false);
  assert.strictEqual(shouldAutoApprove('run_command', policy('npm testing')), false);
});

// ------------------------------------------------------------- replies

test('leaked reasoning and template tokens are removed from a reply', () => {
  assert.strictEqual(cleanReply('<thinking>\nLet me explore.\n</thinking>\nDone.').trim(), 'Done.');
  assert.strictEqual(cleanReply('<think>never closed').trim(), '');
  assert.strictEqual(cleanReply('Starting.]<]minimax[>[<tool_call>\nTOOL_CALL: {}').trim(), 'Starting.\nTOOL_CALL: {}');
  assert.match(cleanReply('<tool_call>{"name": "list_dir", "arguments": {}}</tool_call>'), /TOOL_CALL: \{"name": "list_dir"/);
});

test('announcing a step is told apart from finishing', () => {
  for (const t of ['I apologize for the issue. Let me run the test again:\n\n```bash\npython3 a.py\n```', "I found the file. Now I'll update the config.", 'Let me actually look at the contents properly.']) {
    assert.strictEqual(announcesNextStep(t), true, t);
  }
  for (const t of ['Fixed the bug in a.js. Both tests pass.', 'Done. Let me know if you want me to add tests.', 'Should I run the migration?', 'I ran the tests and updated the config.', '']) {
    assert.strictEqual(announcesNextStep(t), false, t);
  }
});

/** @param {{replies: string[], show?: object, rejectThink?: boolean}} opts */
function fakeOllama({ replies, show = {}, rejectThink }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/api/show') return res.end(JSON.stringify(show));
      const parsed = JSON.parse(body);
      requests.push(parsed);
      if (rejectThink && 'think' in parsed) {
        res.writeHead(400);
        return res.end('{"error":"think value not supported"}');
      }
      res.end(`${JSON.stringify({ message: { content: replies[Math.min(n++, replies.length - 1)] }, done: true })}\n`);
    });
  });
  return new Promise((resolve) =>
    server.listen(0, () => resolve({ server, requests, host: `http://localhost:${/** @type {import('net').AddressInfo} */ (server.address()).port}` }))
  );
}

test('a turn that only announces its next step carries on by itself', async () => {
  const root = tmp();
  const { server, host, requests } = await fakeOllama({
    replies: ['Let me check that now.', 'TOOL_CALL: {"name": "run_command", "arguments": {"command": "echo hi"}}', 'It prints hi.'],
  });
  try {
    let final = null;
    await runTurn({
      history: [{ role: 'user', content: 'what does it print' }],
      root, host, model: 'm', temperature: 0, maxSteps: 6, toolCalling: 'text', contextBudgetTokens: 6000, memoryNotes: '',
      onToken() {}, onToolCall() {}, requestApproval: async () => true, onToolResult() {}, onError: (e) => assert.fail(e),
      onFinal: (t) => (final = t),
    });
    assert.strictEqual(final, 'It prints hi.');
    assert.strictEqual(requests.length, 3);
  } finally {
    server.close();
  }
});

test('thinking is off for local reasoning models, untouched for hosted and ordinary ones', async () => {
  const thinker = { capabilities: ['completion', 'thinking'] };
  const local = await fakeOllama({ replies: ['ok'], show: thinker });
  const hosted = await fakeOllama({ replies: ['ok'], show: { ...thinker, remote_host: 'https://ollama.com' } });
  const plain = await fakeOllama({ replies: ['ok'], show: { capabilities: ['completion'] } });
  const picky = await fakeOllama({ replies: ['fine'], show: thinker, rejectThink: true });
  const messages = [{ role: 'user', content: 'hi' }];
  try {
    await chat({ host: local.host, model: 'a', messages, thinking: 'auto' });
    assert.strictEqual(local.requests[0].think, false);
    assert.strictEqual(await thinkFlag({ host: local.host, model: 'a', thinking: 'on' }), true);
    assert.strictEqual(await thinkFlag({ host: hosted.host, model: 'b', thinking: 'auto' }), undefined);
    assert.strictEqual(await thinkFlag({ host: plain.host, model: 'c', thinking: 'on' }), undefined);
    assert.strictEqual(await chat({ host: picky.host, model: 'd', messages, thinking: 'auto' }), 'fine', 'a model that refuses the option is asked again without it');
  } finally {
    for (const s of [local, hosted, plain, picky]) s.server.close();
  }
});

test('asking for work is told apart from asking for an explanation', () => {
  const { asksForAction } = require('../src/agentLoop.cjs');
  const ask = (content) => asksForAction([{ role: 'user', content }]);
  for (const t of ['can you solve leetcode problem 69', 'make a file 2.py and counting loop', 'fix the login bug']) assert.strictEqual(ask(t), true, t);
  for (const t of ['how do I write a loop?', 'show me an example', 'explain what this function does', 'Is this safe? do not change anything', 'yo can you see stuff here?']) assert.strictEqual(ask(t), false, t);
});

test('code pasted in chat instead of written gets one push to do the work', async () => {
  const root = tmp();
  const { server, host } = await fakeOllama({
    replies: ['Sure!\n\n```python\ndef f(x):\n    y = x\n    return y\nprint(f(1))\n```\n', 'TOOL_CALL: {"name": "write_file", "arguments": {"path": "f.py", "content": "print(1)"}}', 'Written to f.py.'],
  });
  try {
    let final = null;
    await runTurn({
      history: [{ role: 'user', content: 'write f in python and run it' }],
      root, host, model: 'm', temperature: 0, maxSteps: 6, toolCalling: 'text', contextBudgetTokens: 6000, memoryNotes: '',
      onToken() {}, onToolCall() {}, requestApproval: async () => true, onToolResult() {}, onError: (e) => assert.fail(e),
      onFinal: (t) => (final = t),
    });
    assert.ok(fs.existsSync(path.join(root, 'f.py')));
    assert.strictEqual(final, 'Written to f.py.');
  } finally {
    server.close();
  }
});

test('a multi-line search works instead of erroring', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'a.py'), 'def f(x):\n    return x\n');
  const out = await tools.search_code.run({ pattern: 'def f\\(x\\):\\n    return' }, root);
  assert.doesNotMatch(out, /^ERROR/);
});

test('a call missing only its final brace runs; one cut off inside a string does not', () => {
  const { parseToolCall } = require('../src/toolCallParser.cjs');
  assert.deepStrictEqual(parseToolCall('TOOL_CALL: {"name": "read_file", "arguments": {"path": "a.js"}').data, { name: 'read_file', arguments: { path: 'a.js' } });
  assert.strictEqual(parseToolCall('TOOL_CALL: {"name": "write_file", "arguments": {"path": "a.js", "content": "half of').ok, false);
});
