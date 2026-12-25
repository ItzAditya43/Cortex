// A read-only "Cortex" terminal that shows what the agent ran, as it runs.
//
// Commands used to be typed into a live integrated terminal and their output
// scraped back through shell integration. That was unreliable in ways that
// made the agent useless: under fish it returned the echoed command line
// instead of the output, the working directory was whatever the last command
// left behind, and Stop could not cancel anything. The commands now run as
// plain child processes (see runShell in tools.cjs) — exact folder, exact
// output, exact exit code — and this module only mirrors them for a person
// to watch. Nothing is ever read back from here.

'use strict';

let vscodeApi;
function vscode() {
  if (vscodeApi !== undefined) return vscodeApi;
  try {
    vscodeApi = require('vscode');
  } catch {
    vscodeApi = null; // not inside the extension host (CLI, tests)
  }
  return vscodeApi;
}

/** @type {{terminal: any, write: (s: string) => void} | null} */
let mirror = null;

function ensureMirror() {
  const v = vscode();
  if (!v?.window?.createTerminal || !v.EventEmitter) return null;
  if (mirror && mirror.terminal.exitStatus === undefined) return mirror;
  const emitter = new v.EventEmitter();
  let opened = false;
  let pending = ''; // writes before the terminal is first drawn are lost, so hold them
  const pty = {
    onDidWrite: emitter.event,
    open: () => {
      opened = true;
      if (pending) emitter.fire(pending);
      pending = '';
    },
    close: () => {
      mirror = null;
    },
  };
  const terminal = v.window.createTerminal({ name: 'Cortex', pty });
  mirror = {
    terminal,
    write: (s) => {
      const text = String(s).replace(/\r?\n/g, '\r\n');
      if (opened) emitter.fire(text);
      else pending = (pending + text).slice(-200_000);
    },
  };
  return mirror;
}

/**
 * Starts mirroring one command. Returns null outside VS Code.
 * @param {string} command
 * @returns {{write: (chunk: string) => void, end: (code: number|null) => void} | null}
 */
function startMirror(command) {
  try {
    const m = ensureMirror();
    if (!m) return null;
    m.write(`\x1b[1m$ ${command}\x1b[0m\n`);
    return {
      write: (chunk) => m.write(chunk),
      end: (code) => m.write(`${code === 0 ? '' : `\x1b[31m[exit ${code === null ? 'killed' : code}]\x1b[0m\n`}\n`),
    };
  } catch {
    return null; // a display convenience must never fail a command
  }
}

/** Brings the mirror terminal into view. */
function show() {
  ensureMirror()?.terminal.show(true);
}

function dispose() {
  try {
    mirror?.terminal.dispose();
  } catch {
    // best-effort
  }
  mirror = null;
}

module.exports = { startMirror, show, dispose };
