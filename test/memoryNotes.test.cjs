'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseNotes, removeNote, appendMemoryNote, loadMemoryNotes, setMemoryNotes } = require('../src/memory.cjs');
const { contextBreakdown } = require('../src/contextManager.cjs');
const { listRuleFiles } = require('../src/systemPrompt.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-mem-'));

test('notes are listed one by one, however they were written', () => {
  const notes = parseNotes('# Memory\n- [2026-12-25T10:00:00.000Z] Use pnpm\n- Tests need Redis\n  on port 6380\nPlain line I typed\n');
  assert.deepStrictEqual(notes.map((n) => [n.text, n.date?.slice(0, 10) ?? null]), [['Use pnpm', '2026-12-25'], ['Tests need Redis\non port 6380', null], ['Plain line I typed', null]]);
});

test('forgetting a note removes only that note, and not if the file moved on', () => {
  const root = tmp();
  appendMemoryNote(root, 'one');
  appendMemoryNote(root, 'two');
  assert.strictEqual(removeNote(root, 0, 'two'), false, 'the list the user clicked was out of date');
  assert.strictEqual(removeNote(root, 0, 'one'), true);
  assert.deepStrictEqual(parseNotes(loadMemoryNotes(root)).map((n) => n.text), ['two']);
  appendMemoryNote(root, 'three');
  assert.deepStrictEqual(parseNotes(loadMemoryNotes(root)).map((n) => n.text), ['two', 'three']);
  setMemoryNotes(root, '');
  assert.deepStrictEqual(parseNotes(loadMemoryNotes(root)), []);
});

test('the context breakdown accounts for every part once', () => {
  const memoryNotes = 'm'.repeat(400);
  const rules = 'r'.repeat(800);
  const toolsText = 't'.repeat(1200);
  const system = 'i'.repeat(2000) + memoryNotes + rules + toolsText;
  const parts = contextBreakdown({
    system, memoryNotes, rules, toolsText, toolsInSystem: true,
    messages: [{ role: 'user', content: 'q'.repeat(40) }, { role: 'assistant', content: 'a'.repeat(80) }, { role: 'user', content: `TOOL_RESULT:\n${'x'.repeat(387)}` }],
  });
  assert.deepStrictEqual(parts, { instructions: 500, tools: 300, rules: 200, memory: 100, conversation: 30, files: 100 });
});

test('instruction files are listed with where they apply', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Use tabs.');
  const f = listRuleFiles(root).find((x) => x.path === 'AGENTS.md');
  assert.strictEqual(f.scope, 'this project');
  assert.ok(f.tokens > 0);
});
