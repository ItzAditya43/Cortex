'use strict';

// Failures the benchmark showed with a 3B model: content destroyed while
// adding to a file, a turn ending on a file that does not parse, and a file
// change saved as a note to self.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { tools, apiToolsFor } = require('../src/tools.cjs');
const { runTurn, fileToChange } = require('../src/agentLoop.cjs');
const { verifySyntax, unclosedBracket } = require('../src/verify.cjs');

const call = (name, args) => `TOOL_CALL: ${JSON.stringify({ name, arguments: args })}`;

function tmpRoot(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-guards-'));
  for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), content);
  return dir;
}
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');

// Runs one turn against a server that answers with `replies` in order.
async function turn(root, prompt, replies) {
  const asked = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url !== '/api/chat') return res.end('{}');
      asked.push(JSON.parse(body).messages);
      res.end(`${JSON.stringify({ message: { content: replies[Math.min(n++, replies.length - 1)] }, done: true })}\n`);
    });
  });
  await new Promise((r) => server.listen(0, () => r(undefined)));
  const out = { final: null, error: null, results: [], asked };
  try {
    await runTurn({
      history: [{ role: 'user', content: prompt }],
      root,
      host: `http://localhost:${/** @type {import('net').AddressInfo} */ (server.address()).port}`,
      provider: 'ollama',
      model: 'test',
      temperature: 0,
      maxSteps: 8,
      toolCalling: 'text',
      contextBudgetTokens: 6000,
      memoryNotes: '',
      planMode: false,
      onToken: () => {},
      onToolCall: () => {},
      requestApproval: async () => true,
      onToolResult: (r) => out.results.push(r),
      onFinal: (t) => (out.final = t),
      onError: (m) => (out.error = m),
    });
  } finally {
    server.close();
  }
  return out;
}

test('append_to_file adds lines and leaves the rest alone', () => {
  const root = tmpRoot({ 'a.md': '- one\n- two\n', 'no-eol.md': '- one', 'crlf.md': 'a\r\nb\r\n' });
  tools.append_to_file.run({ path: 'a.md', content: '- three' }, root);
  assert.strictEqual(read(root, 'a.md'), '- one\n- two\n- three\n');
  tools.append_to_file.run({ path: 'no-eol.md', content: '- two\n' }, root);
  assert.strictEqual(read(root, 'no-eol.md'), '- one\n- two\n', 'a missing final newline does not join the lines');
  tools.append_to_file.run({ path: 'crlf.md', content: 'c\nd' }, root);
  assert.strictEqual(read(root, 'crlf.md'), 'a\r\nb\r\nc\r\nd\r\n', "the file's own line endings are kept");
  assert.match(tools.append_to_file.run({ path: 'new.md', content: 'x' }, root), /created/);
  assert.throws(() => tools.append_to_file.run({ path: '../out.md', content: 'x' }, root));
});

test('append_to_file refuses the whole file sent back, and previews what it writes', () => {
  const root = tmpRoot({ 'a.md': '- one\n- two\n' });
  assert.match(tools.append_to_file.run({ path: 'a.md', content: '- one\n- two\n- three\n' }, root), /^ERROR: content repeats/);
  assert.strictEqual(read(root, 'a.md'), '- one\n- two\n');
  const planned = tools.append_to_file.preview({ path: 'a.md', content: '- three' }, root);
  tools.append_to_file.run({ path: 'a.md', content: '- three' }, root);
  assert.strictEqual(planned.after, read(root, 'a.md'));
  assert.strictEqual(tools.append_to_file.confirm, true, 'it still asks');
  const api = apiToolsFor({ root, ctx: {} }).find((t) => t.function.name === 'append_to_file');
  assert.deepStrictEqual(api?.function.parameters.required, ['path', 'content']);
});

test('an edit with new_str left out is refused instead of deleting the text', () => {
  const root = tmpRoot({ 'a.js': 'const a = 1;\nconst b = 2;\n' });
  assert.match(tools.edit_file.run({ path: 'a.js', old_str: 'const b = 2;' }, root), /^ERROR: new_str is missing/);
  assert.match(tools.edit_file.preview({ path: 'a.js', old_str: 'const b = 2;' }, root).error, /new_str is missing/);
  assert.match(tools.multi_edit.run({ edits: [{ path: 'a.js', old_str: 'const b = 2;' }] }, root), /^ERROR: a\.js: new_str is missing/);
  assert.strictEqual(read(root, 'a.js'), 'const a = 1;\nconst b = 2;\n');
  assert.match(tools.edit_file.run({ path: 'a.js', old_str: 'const b = 2;\n', new_str: '' }, root), /^OK/, 'an explicit "" still deletes');
  assert.strictEqual(read(root, 'a.js'), 'const a = 1;\n');
});

test('a syntax message names the unclosed bracket and hides the temp file', () => {
  const msg = verifySyntax('a.js', 'function hello() {\n  console.log("hi")\n\nmodule.exports = hello;\n')?.message || '';
  assert.match(msg, /The \{ on line 1 \("function hello\(\) \{"\) is never closed: add the missing \}/);
  assert.doesNotMatch(msg, /cortex-verify|node:internal|Node\.js v/);
  assert.strictEqual(unclosedBracket('const a = "{"; // {\n/* ( */ foo([1, 2]);'), null, 'strings and comments do not count');
  assert.strictEqual(unclosedBracket('foo([1, 2)'), null, 'mismatched brackets give no hint rather than a wrong one');
  assert.strictEqual(unclosedBracket('a();\n/*\n\n*/ foo(\n  1')?.line, 4);
});

test('a turn does not end on a file it left unparseable', async () => {
  const root = tmpRoot({ 'a.js': 'function a() {\n  return 1;\n}\n' });
  const out = await turn(root, 'make a return 2', [
    call('edit_file', { path: 'a.js', old_str: '  return 1;\n}', new_str: '  return 2;' }),
    'All done!',
    call('write_file', { path: 'a.js', content: 'function a() {\n  return 2;\n}\n' }),
    'Fixed.',
  ]);
  assert.match(out.asked[2].at(-1).content, /Not finished: a\.js, which you edited, does not parse/);
  assert.strictEqual(out.final, 'Fixed.');
  assert.strictEqual(read(root, 'a.js'), 'function a() {\n  return 2;\n}\n');
});

test('the parse reminder gives up after two tries', async () => {
  const root = tmpRoot({ 'a.js': 'let a = 1;\n' });
  const out = await turn(root, 'break it', [call('edit_file', { path: 'a.js', old_str: 'let a = 1;', new_str: 'let a = (1;' }), 'That is what you asked for.']);
  assert.strictEqual(out.final, 'That is what you asked for.');
  assert.strictEqual(out.asked.length, 4, 'the edit, the answer, and two reminders');
});

test('a change to a named file is not saved as a note instead', async () => {
  const root = tmpRoot({ 'notes.md': '- one\n' });
  const out = await turn(root, 'Add "- two" to notes.md', [
    call('remember', { note: '- two' }),
    call('append_to_file', { path: 'notes.md', content: '- two' }),
    'Added.',
  ]);
  assert.match(out.results[0], /not saved\. The user asked for a change to notes\.md/);
  assert.strictEqual(read(root, 'notes.md'), '- one\n- two\n');
  assert.strictEqual(fs.existsSync(path.join(root, '.cortex', 'MEMORY.md')), false, 'no note was written');
});

test('real memory requests are left alone', () => {
  const root = tmpRoot({ 'config.js': '' });
  const about = (content) => fileToChange([{ role: 'user', content }], root);
  assert.strictEqual(about('add a port setting to config.js'), 'config.js');
  assert.strictEqual(about('remember that we add settings to config.js'), null);
  assert.strictEqual(about('add to your memory: config.js holds the ports'), null);
  assert.strictEqual(about('add a port setting to missing.js'), null, 'only files that exist');
  assert.strictEqual(about('what does config.js do?'), null);
});
