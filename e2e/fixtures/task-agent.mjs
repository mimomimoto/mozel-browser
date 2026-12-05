#!/usr/bin/env node
// A stand-in for an agent CLI that is given a task (e2e/tasks.spec.ts). No model, no network.
//
// Like the real ones it takes its first prompt as its last argument, works for a moment, says
// what it did and then waits for more at an input line. Unlike them it does exactly what the
// prompt says, one instruction a line, so that a test knows what the task will have changed:
//
//   write <path> <text…>     makes (or replaces) a file in the folder it was started in
//   append <path> <text…>    adds a line to a file
//   remove <path>            deletes a file
//   commit <message…>        `git add -A` and a commit of everything
//   ask <path> <text…>       asks first, with a numbered menu laid out like a permission question
//                            of the real ones (the screen of e2e/fixtures/fake-agent.mjs, which was
//                            taken from them); 1 or Enter writes the file, 2 or Escape does not
//   quit                     ends it
//
// Any other line is only repeated. What arrives later on its input (typed, or pasted with Enter
// as a key of its own, as Mozel's replies come) is read the same way.

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const WORK_MS = Number(process.env.TASK_AGENT_WORK_MS || 500);
const out = (text) => process.stdout.write(text);
const RULE = '─'.repeat(40);

function inside(rel) {
  const target = path.resolve(process.cwd(), rel);
  if (!target.startsWith(process.cwd() + path.sep)) throw new Error(`outside the folder: ${rel}`);
  return target;
}

function write(rel, text) {
  mkdirSync(path.dirname(inside(rel)), { recursive: true });
  writeFileSync(inside(rel), `${text}\n`);
  return `Wrote ${rel}`;
}

/** What it says of one instruction; null ends it; a function is a question to answer first. */
function obey(line) {
  const [verb, first, ...rest] = line.trim().split(/\s+/);
  const text = rest.join(' ');
  if (verb === 'write' && first) return write(first, text);
  if (verb === 'append' && first) {
    appendFileSync(inside(first), `${text}\n`);
    return `Added a line to ${first}`;
  }
  if (verb === 'remove' && first) {
    rmSync(inside(first), { force: true });
    return `Removed ${first}`;
  }
  if (verb === 'commit') {
    const message = [first, ...rest].filter(Boolean).join(' ') || 'Work';
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Task Agent', GIT_AUTHOR_EMAIL: 'agent@example.invalid', GIT_COMMITTER_NAME: 'Task Agent', GIT_COMMITTER_EMAIL: 'agent@example.invalid' };
    execFileSync('git', ['add', '-A'], { env, stdio: 'ignore' });
    execFileSync('git', ['commit', '--quiet', '-m', message], { env, stdio: 'ignore' });
    return `Committed: ${message}`;
  }
  if (verb === 'ask' && first) return (yes) => (yes ? write(first, text) : `Declined. ${first} was not written.`);
  if (verb === 'quit') return null;
  return `You said: ${line.trim()}`;
}

function inputArea() {
  out(`\r\n${RULE}\r\n❯ \r\n${RULE}\r\n  ? for shortcuts`);
}

let busy = false;
/** The question that is up: called with the answer. */
let asked = null;
let queue = [];

function next() {
  while (queue.length > 0) {
    const line = queue.shift();
    let said;
    try {
      said = obey(line);
    } catch (error) {
      said = `Could not: ${error.message}`;
    }
    if (said === null) {
      out('⏺ Bye.\r\n');
      process.exit(0);
    }
    if (typeof said === 'function') {
      asked = said;
      out(`⏺ Write(${line.trim().split(/\s+/)[1]})\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No, and tell me what to do differently (esc)\r\n\r\n Esc to cancel`);
      return;
    }
    out(`⏺ ${said}\r\n`);
  }
  busy = false;
  inputArea();
}

function take(prompt) {
  const lines = prompt.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) return;
  busy = true;
  queue = lines;
  let frame = 0;
  const spinner = setInterval(() => out(`\r\x1b[2K${'✻✳✶✢'[frame++ % 4]} Working…`), 80);
  setTimeout(() => {
    clearInterval(spinner);
    out('\r\x1b[2K');
    next();
  }, WORK_MS);
}

function choose(yes) {
  const answer = asked;
  asked = null;
  out('\r\n');
  let said;
  try {
    said = answer(yes);
  } catch (error) {
    said = `Could not: ${error.message}`;
  }
  out(`⏺ ${said}\r\n`);
  next();
}

out('\x1b]0;Task agent\x07');
out(`Task agent in ${path.basename(process.cwd())}\r\n`);
// Bracketed paste, as the real ones ask for it.
out('\x1b[?2004h');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
let typed = '';
process.stdin.on('data', (chunk) => {
  const data = String(chunk)
    .replace(/\x1b\[200~/g, '')
    .replace(/\x1b\[201~/g, '');
  if (asked) {
    if (data === '1' || data === '\r') choose(true);
    else if (data === '2' || data === '\x1b') choose(false);
    return;
  }
  for (const ch of data) {
    if (ch === '\x03') process.exit(130);
    if (ch === '\r' || ch === '\n') {
      const line = typed;
      typed = '';
      if (!busy && line.trim() !== '') {
        out(`\r\n> ${line}\r\n`);
        take(line);
      }
    } else if (ch >= ' ') typed += ch;
  }
});
process.on('exit', () => out('\x1b[?2004l'));

const first = process.argv.slice(2).join(' ');
if (first.trim() === '') inputArea();
else {
  out(`> ${first.split(/\r?\n/).join('\r\n  ')}\r\n`);
  take(first);
}
