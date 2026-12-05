#!/usr/bin/env node
// A stand-in for an AI CLI (Claude Code, Codex) in end-to-end tests and in the screenshot tour.
// No model, no network: it reads keys the way those programs do and answers with what it got.
//
// - It draws an input area at the bottom (a ruled prompt line and a hint) and works for a moment
//   before each answer, with a spinner, so its output goes quiet only when it has answered.
// - Like the real ones it takes text and Enter that arrive in one burst for a paste and does NOT
//   submit; text must arrive first (as a bracketed paste, or typed) and Enter as a key of its own.
// - `ask` makes it show a numbered menu, laid out like a permission question of the real ones
//   (Enter takes the highlighted choice, a digit takes that choice at once, Escape declines).
//   While that menu waits it blinks a mark in its window title, as Codex does: output that
//   never reaches the screen and must not look like work.
// - `trust` makes it show a menu without numbers (arrow keys move the highlight, Enter confirms).
// - `long` makes it answer at length, the way those programs lay a long answer out: a tool it
//   ran, then paragraphs wrapped by words at the terminal's width, a numbered list, a few lines
//   of code and more rows than the screen has, under one mark and indented by two.
// - `quit` ends it.
// - FAKE_AGENT_PLAIN=1: it does not ask for bracketed paste.
// - A first argument replaces its answers (the screenshot tour gives it a sentence to say).

const PLAIN = process.env.FAKE_AGENT_PLAIN === '1';
const WORK_MS = Number(process.env.FAKE_AGENT_WORK_MS || 1300);
const CANNED = process.argv.slice(2).join(' ');
const RULE = '─'.repeat(48);
const out = (text) => process.stdout.write(text);

let buffer = '';
let pasted = false;
/** null, 'numbered' or 'plain' (a menu without numbers, with `picked` as its highlighted row). */
let menu = null;
let picked = 0;
let working = null;
const PLAIN_CHOICES = ['No, stop here', 'Yes, go on'];
const TITLE = process.env.FAKE_AGENT_TITLE || 'Helper';
let blinking = null;

function blink(on) {
  if (blinking) clearInterval(blinking);
  blinking = null;
  if (!on) return out(`\x1b]0;${TITLE}\x07`);
  let tick = 0;
  blinking = setInterval(() => out(`\x1b]0;[ ${tick++ % 2 ? '.' : '!'} ] ${TITLE}\x07`), 300);
}

function inputArea() {
  out(`\r\n${RULE}\r\n❯ \r\n${RULE}\r\n  ? for shortcuts`);
}

/** Removes the input area (four rows up from the hint) so the answer takes its place. */
function clearInputArea() {
  out('\x1b[3A\r\x1b[J');
}

function work(then) {
  let frame = 0;
  const frames = ['✻', '✳', '✶', '✢'];
  out('\r\n');
  working = setInterval(() => out(`\r\x1b[2K${frames[frame++ % frames.length]} Working… (esc to interrupt)`), 80);
  setTimeout(() => {
    clearInterval(working);
    working = null;
    out('\r\x1b[2K');
    then();
  }, WORK_MS);
}

function say(text) {
  out(`⏺ ${text}\r\n`);
  inputArea();
}

/** Rows of at most `width` columns, broken between words; rows after the first stand in by `indent`. */
function wrap(text, width, indent) {
  const lead = /^ */.exec(text)[0];
  const rows = [];
  let row = '';
  for (const word of text.trimStart().split(' ')) {
    if (row !== '' && row.length + 1 + word.length > width) {
      rows.push(row);
      row = indent + word;
    } else row = row === '' ? lead + word : `${row} ${word}`;
  }
  rows.push(row);
  return rows;
}

/** A long answer, laid out as Claude Code lays one out. */
function sayLong() {
  const width = (process.stdout.columns || 80) - 1;
  const rows = [
    '⏺ Read(notes/plan.md)',
    '  ⎿  Read 212 lines',
    '',
    ...wrap('⏺ Here is the whole plan, in three parts. The first part is a paragraph that is long enough to be wrapped by words at the edge of the terminal, so that it stands on several rows there and has to read as one line again.', width, '  '),
    '',
    ...wrap('  1. Read the screen from the line the user wrote down to the input area, and keep what was done apart from what was said.', width, '     '),
    '  2. Join only rows that were wrapped.',
    '  3. Keep code as it is:',
    '',
    '  function fold(rows) {',
    '    return rows.filter(Boolean).join(" ");',
    '  }',
    '',
    ...Array.from({ length: 48 }, (_, i) => `  Step ${String(i + 1).padStart(2, '0')} of the long answer stands on a row of its own.`),
    '',
    '  That is all of it. LAST-WORDS-OF-THE-ANSWER.',
  ];
  out(`${rows.join('\r\n')}\r\n`);
  inputArea();
}

function submit() {
  const text = buffer.trim();
  const how = pasted ? 'pasted' : 'typed';
  buffer = '';
  pasted = false;
  if (text === '') return;
  clearInputArea();
  out(`> ${text}\r\n`);
  if (text === 'quit') return quit();
  if (text === 'ask') {
    return work(() => {
      menu = 'numbered';
      blink(true);
      out('⏺ Bash(npm test)\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No, and tell me what to do differently (esc)\r\n\r\n Esc to cancel');
    });
  }
  if (text === 'long') return work(() => sayLong());
  if (text === 'trust') {
    return work(() => {
      menu = 'plain';
      picked = 0;
      out(' Quick check: do you trust this folder? It will be read and changed.\r\n\r\n');
      drawPlainMenu();
    });
  }
  work(() => say(CANNED || `You said: ${text} (${how}). Anything else?`));
}

/** Two rows of choices, an empty row and a hint; the cursor stays at the end of the hint. */
function drawPlainMenu() {
  out(PLAIN_CHOICES.map((label, index) => ` ${index === picked ? '❯' : ' '} ${label}`).join('\r\n') + '\r\n\r\n Enter to confirm · Esc to cancel');
}

function choose(yes) {
  const plain = menu === 'plain';
  menu = null;
  if (blinking) blink(false);
  out('\r\n');
  if (plain) {
    if (yes) work(() => say('Trusted. Going on.'));
    else say('Stopped. Nothing was changed.');
    return;
  }
  if (yes) work(() => say('Done. It ran.'));
  else say('Declined. What should I do instead?');
}

function quit() {
  if (working) clearInterval(working);
  if (blinking) clearInterval(blinking);
  if (!PLAIN) out('\x1b[?2004l');
  out('\r\nbye\r\n');
  process.stdin.setRawMode?.(false);
  process.exit(0);
}

function keys(text) {
  if (text === '') return;
  if (text === '\x03' || text === '\x04') return quit();
  if (working) return; // busy: keys are dropped, as while a real one works
  if (menu === 'numbered') {
    if (text === '\r' || text === '1') return choose(true);
    if (text === '\x1b' || text === '2') return choose(false);
    return;
  }
  if (menu === 'plain') {
    // Arrow keys (one or several in a burst) move the highlight; the menu is drawn again in place.
    const downs = text.split('\x1b[B').length - 1;
    const ups = text.split('\x1b[A').length - 1;
    if (downs + ups > 0) {
      picked = Math.max(0, Math.min(PLAIN_CHOICES.length - 1, picked + downs - ups));
      out('\x1b[3A\r\x1b[J');
      drawPlainMenu();
      return;
    }
    if (text === '\r') return choose(picked === 1);
    if (text === '\x1b') return choose(false);
    return;
  }
  if (text === '\r' || text === '\n') return submit();
  if (text === '\x1b') return;
  // A burst with Enter inside is a paste, not a submit.
  buffer += text.replace(/\r\n?|\n/g, '\n');
}

process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.on('data', (chunk) => {
  let text = chunk.toString('utf8');
  for (;;) {
    const start = text.indexOf('\x1b[200~');
    const end = start === -1 ? -1 : text.indexOf('\x1b[201~', start);
    if (end === -1) break;
    keys(text.slice(0, start));
    if (!working && !menu) {
      buffer += text.slice(start + 6, end);
      pasted = true;
    }
    text = text.slice(end + 6);
  }
  keys(text);
});

if (!PLAIN) out('\x1b[?2004h');
out('Fake agent ready.\r\n');
inputArea();
