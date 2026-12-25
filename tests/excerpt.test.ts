// shared/excerpt.ts: what the reply strip quotes from a session's terminal, and the menus it
// offers. The first half uses screens captured from the real programs (Claude Code 2.1.319,
// Codex CLI 0.166); the second half holds the rules on small hand-made screens.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readScreen, readTurn } from '../src/shared/excerpt.ts';

const real = (JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'real-screens.json'), 'utf8')) as { screens: Record<string, string[]> }).screens;
const screen = (text: string): string[] => text.split('\n');

test('Claude Code: an answer is quoted, not the line about the turn under it', () => {
  // "⏺ pong", then "✻ Crunched for 2s · done 10:40 AM", then 27 empty rows down to the input line.
  assert.deepEqual(readScreen(real['claude-answer']!), { text: 'pong', choices: [], selected: -1 });
});

test('Claude Code: a long answer wrapped at the edge of the screen is joined as it was written', () => {
  // The terminal was 131 columns wide when this was captured.
  const { text, choices } = readScreen(real['claude-final']!, 131);
  assert.equal(choices.length, 0);
  assert.ok(text.startsWith('I created note.txt in the working directory, at /private/tmp/'), text);
  // The path was cut in two by the right edge ("…990dcb51-81c" / "7-421f-…"): no space may appear in it.
  assert.ok(text.includes('990dcb51-81c7-421f-a958-91fa05b0e0ae/workfolder/real/claude-probe/note.txt. It contains the word hello.'), text);
});

test('Claude Code: a permission question comes with its numbered choices', () => {
  assert.deepEqual(readScreen(real['claude-permission']!), {
    text: 'Do you want to create note.txt?',
    choices: [
      { label: '1. Yes', key: '1' },
      { label: '2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)', key: '2' },
      { label: '3. No', key: '3' },
    ],
    selected: 0,
  });
});

test('Claude Code: the trust question has choices without numbers, and the highlighted one is known', () => {
  const first = readScreen(real['claude-trust']!);
  assert.ok(first.text.startsWith('Quick safety check: Is this a project you created or one you trust?'), first.text);
  assert.deepEqual(first.choices, [
    { label: 'No, exit', key: null },
    { label: 'Yes, I trust this folder', key: null },
  ]);
  assert.equal(first.selected, 0);
  // After one press of the down arrow.
  const moved = readScreen(real['claude-trust-moved']!);
  assert.deepEqual(moved.choices, first.choices);
  assert.equal(moved.selected, 1);
});

test('Claude Code: a session that has not said anything has nothing to quote (not its banner, not its status)', () => {
  assert.deepEqual(readScreen(real['claude-fresh']!), { text: '', choices: [], selected: -1 });
});

test('Codex: an answer is quoted, not "Worked for 2s"', () => {
  assert.deepEqual(readScreen(real['codex-answer']!), { text: 'pong', choices: [], selected: -1 });
});

test('Codex: a turn that ended with a command quotes the command', () => {
  assert.deepEqual(readScreen(real['codex-final']!), { text: 'Ran printf hello > note.txt └ (no output)', choices: [], selected: -1 });
});

test('Codex: an approval comes with the reason it gives, the command and its choices', () => {
  assert.deepEqual(readScreen(real['codex-approval']!), {
    text: 'Reason: Allow creating note.txt containing hello? $ printf hello > note.txt',
    choices: [
      { label: '1. Yes, proceed (y)', key: '1' },
      { label: "2. Yes, and don't ask again for commands that start with `printf hello > note.txt` (p)", key: '2' },
      { label: '3. No, and tell Codex what to do differently (esc)', key: '3' },
    ],
    selected: 0,
  });
});

test('Codex: the menu it starts with, and its logo is never text', () => {
  assert.deepEqual(readScreen(real['codex-hooks-menu']!), {
    text: 'Hooks need review 8 hooks are new or changed. Hooks can run outside the sandbox after you trust them.',
    choices: [
      { label: '1. Review hooks', key: '1' },
      { label: '2. Trust all and continue', key: '2' },
      { label: "3. Continue without trusting (hooks won't run)", key: '3' },
    ],
    selected: 0,
  });
  // Its first screen: a logo drawn in braille and a list of commands to try. Nothing was said.
  assert.deepEqual(readScreen(real['codex-fresh']!), { text: '', choices: [], selected: -1 });
});

// ----- the rules, on small screens ---------------------------------------------------------

test('an answer above a boxed input is quoted, whatever is being typed in the box', () => {
  const rows = screen(`
⏺ I renamed the helper and updated its three callers.
  Should I also update the docs?

╭──────────────────────────────────────────╮
│ > yes, and the changelog                 │
│   as well                                │
╰──────────────────────────────────────────╯
  ? for shortcuts
`);
  assert.equal(readScreen(rows).text, 'I renamed the helper and updated its three callers. Should I also update the docs?');
});

test('a draft of several lines in the input is not a menu', () => {
  const rows = screen(`
⏺ Done.

────────────────────────────────────────
❯ first line of what I am typing
  second line
────────────────────────────────────────
  ⏸ manual mode on · ? for shortcuts
`);
  assert.deepEqual(readScreen(rows), { text: 'Done.', choices: [], selected: -1 });
});

test('a choice that wraps onto a second row stays one choice', () => {
  const rows = screen(`
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm run commands in
      /Users/me/project
   3. No, and tell the agent what to do differently (esc)

 Esc to cancel
`);
  const reading = readScreen(rows);
  assert.equal(reading.text, 'Do you want to proceed?');
  assert.deepEqual(
    reading.choices.map((c) => c.label),
    ['1. Yes', "2. Yes, and don't ask again for npm run commands in /Users/me/project", '3. No, and tell the agent what to do differently (esc)'],
  );
  assert.equal(reading.selected, 0);
});

test('a numbered list at the end of an answer is part of the answer, not a menu', () => {
  const rows = screen(`
⏺ Next steps:
  1. Run the tests
  2. Update the docs

────────────
❯ 
────────────
`);
  assert.deepEqual(readScreen(rows), { text: 'Next steps: 1. Run the tests 2. Update the docs', choices: [], selected: -1 });
});

test('the user’s own line with nothing under it: nothing was said', () => {
  const rows = screen(`
⏺ An older answer.

❯ and what about the tests?

✻ Thinking… (3s · esc to interrupt)

────────────
❯ 
────────────
`);
  assert.equal(readScreen(rows).text, '');
});

test('an answer without a mark is quoted once the user’s line stands above it', () => {
  const rows = screen(`
> what does the parser do with trailing commas?

It drops them on purpose, see parse() in parser.ts.

> 
`);
  assert.equal(readScreen(rows).text, 'It drops them on purpose, see parse() in parser.ts.');
  // The same kind of text on a screen where nothing was asked yet is a banner.
  assert.equal(readScreen(screen('\nWelcome. Type a question, or /help for the commands.\n\n> \n')).text, '');
});

test('plain output without an input area: its last paragraph', () => {
  const rows = screen(`
$ node agent.mjs
thinking…

The answer is 42.
`);
  assert.equal(readScreen(rows).text, 'The answer is 42.');
});

test('wrapped Japanese text is joined without spaces; long text is clipped', () => {
  const rows = screen(`
⏺ テストはすべて通りました。次にドキュメントを
  更新しますか？

❯ 
`);
  assert.equal(readScreen(rows).text, 'テストはすべて通りました。次にドキュメントを更新しますか？');
  const long = readScreen(screen(`⏺ ${'word '.repeat(90)}\n\n❯ `), 0, 40).text;
  assert.equal(long.length, 40);
  assert.ok(long.endsWith('…'));
});

test('nothing to quote', () => {
  assert.equal(readScreen([]).text, '');
  assert.equal(readScreen(['', '   ', '']).text, '');
  assert.equal(readScreen(screen('\n❯ \n')).text, '');
});

// ----- the whole turn (readTurn): what the sheet under the reply strip shows --------------------

test('Claude Code: the turn is read from the user’s line: what was done, then what was said, whole', () => {
  const turn = readTurn(real['claude-final']!, 131);
  assert.equal(turn.opened, true);
  assert.deepEqual(turn.blocks.map((block) => block.kind), ['you', 'did', 'said']);
  assert.equal(turn.blocks[0]!.text, 'Create a file named note.txt that contains the word hello. Do not do anything else.');
  // A tool and what came back keep their rows.
  assert.equal(turn.blocks[1]!.text, 'Write(note.txt)\n⎿  Wrote 1 line to note.txt\n    1 hello');
  // The answer is one line again: the row cut at the edge joins without a space, the wrapped one with one.
  assert.equal(
    turn.blocks[2]!.text,
    'I created note.txt in the working directory, at /private/tmp/sample-run/-Users-someone-here-Sample-Project-apps-demo/990dcb51-81c7-421f-a958-91fa05b0e0ae/workfolder/real/claude-probe/note.txt. It contains the word hello.',
  );
  // Only the last turn: the two before it are not part of it, nor is the line about the turn.
  assert.equal(turn.blocks.some((block) => /pong|strip-test|Baked/.test(block.text)), false);
});

test('Claude Code: a permission question is read with what it is about', () => {
  const turn = readTurn(real['claude-permission']!, 131);
  assert.deepEqual(turn.blocks.map((block) => block.kind), ['you', 'did', 'asks']);
  assert.equal(turn.blocks[2]!.text, 'Create file\nnote.txt\n\n1 hello\n\nDo you want to create note.txt?');
  // The choices are not text: the strip offers them as buttons.
  assert.equal(turn.blocks.some((block) => block.text.includes('1. Yes')), false);
});

test('Claude Code: the trust question has no line of the user above it and is read whole', () => {
  const turn = readTurn(real['claude-trust']!, 131);
  assert.equal(turn.opened, false);
  assert.deepEqual(turn.blocks.map((block) => block.kind), ['asks']);
  const text = turn.blocks[0]!.text;
  // The folder's path, cut at a hyphen one column before the edge, is one word again.
  assert.ok(text.includes('/workfolder/real/claude-probe\n\nQuick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what\'s in this folder first.'), text);
  assert.ok(text.endsWith('Security guide'), text);
});

test('Codex: an approval is read with the reason and the command; a finished turn with what ran', () => {
  const approval = readTurn(real['codex-approval']!, 129);
  assert.deepEqual(approval.blocks.map((block) => block.kind), ['you', 'said', 'asks']);
  assert.equal(approval.blocks[2]!.text, 'Would you like to run the following command?\n\nEnvironment: local\n\nReason: Allow creating note.txt containing hello?\n\n$ printf hello > note.txt');
  const done = readTurn(real['codex-final']!, 129);
  assert.deepEqual(done.blocks, [
    { kind: 'you', text: 'Create a file named note.txt that contains the word hello. Do nothing else.' },
    { kind: 'did', text: 'You approved codex to run printf hello > note.txt this time' },
    { kind: 'did', text: 'Ran printf hello > note.txt\n└ (no output)' },
  ]);
});

test('a long answer: paragraphs, a list and code keep their shape; only wrapped rows are joined', () => {
  // 60 columns. The program wrapped its prose by words and indented what follows a mark by two.
  const rows = screen(
    [
      '❯ How does the strip decide when to rise?',
      '',
      '⏺ It rises when an AI answers in a session that is out of',
      '  view. Three things are looked at, in this order:',
      '',
      '  1. Hook events, when the program sends them. They say',
      '     exactly when a turn ends.',
      '  2. The output going quiet after a streak.',
      '  3. A menu on the screen.',
      '',
      '  The check itself is small:',
      '',
      '  const sure = kind === "answer" && session.agent;',
      '  if (!sure && !menu) return;',
      '',
      '  | when        | rises |',
      '  | hooks       | yes   |',
      '',
      '⏺ Read(src/renderer/components/replybar.ts)',
      '  ⎿  Read 433 lines',
      '',
      '⏺ So a shell that merely waits never raises it.',
      '',
      '✻ Baked for 12s · done 10:43 AM',
      '',
      '────────────────────────────────────────────────────────────',
      '❯ ',
      '────────────────────────────────────────────────────────────',
      '  ? for shortcuts',
    ].join('\n'),
  );
  const turn = readTurn(rows, 60);
  assert.deepEqual(turn.blocks.map((block) => block.kind), ['you', 'said', 'did', 'said']);
  assert.equal(
    turn.blocks[1]!.text,
    [
      'It rises when an AI answers in a session that is out of view. Three things are looked at, in this order:',
      '',
      '1. Hook events, when the program sends them. They say exactly when a turn ends.',
      '2. The output going quiet after a streak.',
      '3. A menu on the screen.',
      '',
      'The check itself is small:',
      '',
      'const sure = kind === "answer" && session.agent;',
      'if (!sure && !menu) return;',
      '',
      '| when        | rises |',
      '| hooks       | yes   |',
    ].join('\n'),
  );
  assert.equal(turn.blocks[2]!.text, 'Read(src/renderer/components/replybar.ts)\n⎿  Read 433 lines');
  assert.equal(turn.blocks[3]!.text, 'So a shell that merely waits never raises it.');
  // Without the terminal's width nothing is known about wrapping: every row stays a line.
  assert.ok(readTurn(rows).blocks[1]!.text.startsWith('It rises when an AI answers in a session that is out of\nview. Three things'));
});

test('rows the terminal itself broke are one line, whatever their length; Japanese joins without spaces', () => {
  // A program that writes one long line and lets the terminal wrap it at 20 columns.
  const rows = ['> go', '', '⏺ abcdefghijklmnopqr', 'stuvwxyz and more', '', '⏺ 長い文章が端で折り', '  返されても一文です。', '', '❯ '];
  const wrapped = [false, false, false, true, false, false, false, false, false];
  const turn = readTurn(rows, 20, wrapped);
  assert.deepEqual(turn.blocks, [
    { kind: 'you', text: 'go' },
    { kind: 'said', text: 'abcdefghijklmnopqrstuvwxyz and more' },
    { kind: 'said', text: '長い文章が端で折り返されても一文です。' },
  ]);
});

test('a turn longer than what is kept keeps its end; a screen with nothing on it has no turn', () => {
  const long = ['❯ write a lot', '', ...Array.from({ length: 900 }, (_, i) => `⏺ Paragraph ${i} ${'word '.repeat(12)}`.trimEnd()).flatMap((row) => [row, '']), '❯ '];
  const turn = readTurn(long, 200);
  assert.equal(turn.opened, false, 'the user’s line fell off the kept part');
  assert.equal(turn.blocks[turn.blocks.length - 1]!.text.startsWith('Paragraph 899 '), true);
  assert.ok(turn.blocks.reduce((sum, block) => sum + block.text.length, 0) <= 24_000);
  assert.deepEqual(readTurn(['', '  ', '']), { blocks: [], opened: false });
});

test('a long answer whose mark has scrolled off the screen is quoted once the rows above the screen are read too', () => {
  const answer = ['❯ explain', '', '⏺ It starts here.', '', ...Array.from({ length: 50 }, (_, i) => `  Step ${i + 1} stands on a row of its own.`), '', '  That is all of it.', '', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ? for shortcuts'];
  // The screen alone (its last 30 rows) shows rows without a mark above an input area: that could be a banner.
  assert.equal(readScreen(answer.slice(-30)).text, '');
  // With what stands above it, the mark is found.
  assert.equal(readScreen(answer).text, 'That is all of it.');
});
