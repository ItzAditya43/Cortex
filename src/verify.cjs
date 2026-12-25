// Pre-diff self-verification: before a write_file/edit_file diff is shown
// for approval, run a cheap, language-appropriate syntax check on the
// proposed "after" content. Local models are weaker than Claude/GPT at
// one-shot correct edits, so catching a syntax error here — before the user
// spends time reviewing the diff, and before it's fed back to the model as
// a plain string — closes that gap cheaply. Best-effort: unsupported
// extensions or missing toolchains (no python3, no node) just skip silently.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// The last bracket that is opened and never closed, as "the { on line 1 (…)".
// Strings, comments and template text are skipped. A regex literal holding a
// bracket can mislead this, so it only words a hint for an error Node already
// found, and says nothing when the brackets do not add up.
function unclosedBracket(code) {
  const open = [];
  const pairs = { '}': '{', ')': '(', ']': '[' };
  let line = 1;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '\n') line++;
    else if (c === '/' && code[i + 1] === '/') {
      while (i + 1 < code.length && code[i + 1] !== '\n') i++;
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) return null;
      line += code.slice(i, end).split('\n').length - 1;
      i = end + 1;
    } else if (c === '"' || c === "'" || c === '`') {
      for (i++; i < code.length && code[i] !== c; i++) {
        if (code[i] === '\\') i++;
        if (code[i] === '\n') line++;
      }
    } else if ('{(['.includes(c)) open.push({ c, line });
    else if (pairs[c]) {
      if (open.pop()?.c !== pairs[c]) return null;
    }
  }
  const last = open.pop();
  if (!last) return null;
  const text = code.split('\n')[last.line - 1].trim().slice(0, 80);
  return { bracket: last.c, close: { '{': '}', '(': ')', '[': ']' }[last.c], line: last.line, text };
}

// Node reports the temp file's path and its own stack. Neither means anything
// to the model or the user, and a small model repeated them as its answer.
// Kept: the line, the code there, and the error. "Unexpected end of input"
// says where parsing gave up, not what is missing, so that is spelled out.
function readableError(stderr, tmp, code) {
  const text = String(stderr).split(tmp).join('line').replace(/^line:(\d+)/m, 'line $1:');
  const lines = text.split('\n').filter((l) => l.trim() && !/^\s+at /.test(l) && !/^Node\.js v/.test(l));
  const msg = lines.join('\n').slice(0, 500);
  if (!/Unexpected end of input/.test(msg)) return msg;
  const at = unclosedBracket(code);
  return `${msg}\n${
    at
      ? `The ${at.bracket} on line ${at.line} ("${at.text}") is never closed: add the missing ${at.close} where that block should end.`
      : 'A block opened earlier is never closed: a }, ) or ] is missing.'
  }`;
}

function checkJs(content) {
  const tmp = path.join(os.tmpdir(), `cortex-verify-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(tmp, content);
  try {
    execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe', timeout: 5000 });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: readableError(err.stderr || err.message, tmp, content) };
  } finally {
    fs.unlinkSync(tmp);
  }
}

function checkJson(content) {
  try {
    JSON.parse(content);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

function checkPython(content) {
  const tmp = path.join(os.tmpdir(), `cortex-verify-${Date.now()}-${Math.random().toString(36).slice(2)}.py`);
  fs.writeFileSync(tmp, content);
  try {
    execFileSync('python3', ['-m', 'py_compile', tmp], { stdio: 'pipe', timeout: 5000 });
    return { ok: true };
  } catch (err) {
    if (err.code === 'ENOENT') return null; // python3 not installed — skip, don't report ok:false
    return { ok: false, message: String(err.stderr || err.message).slice(0, 500) };
  } finally {
    fs.unlinkSync(tmp);
    const pyc = tmp + 'c';
    if (fs.existsSync(pyc)) fs.unlinkSync(pyc);
  }
}

const CHECKERS = {
  '.js': checkJs,
  '.cjs': checkJs,
  '.mjs': checkJs,
  '.json': checkJson,
  '.py': checkPython,
};

/**
 * @param {string} filePath  relative or absolute path, only the extension is used
 * @param {string} content   proposed file content ("after")
 * @returns {{ok: boolean, message?: string}|null}  null = no checker for this file type
 */
function verifySyntax(filePath, content) {
  const ext = path.extname(filePath).toLowerCase();
  const checker = CHECKERS[ext];
  if (!checker) return null;
  try {
    return checker(content);
  } catch {
    return null; // toolchain unavailable or crashed — never block the flow over this
  }
}

module.exports = { verifySyntax, unclosedBracket };
