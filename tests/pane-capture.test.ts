// main/pane-capture.ts: a tmux pane's history as the screen readers read a terminal. The bytes are what tmux 3.8
// printed for captureArgs() on a test server (tests/fixtures/tmux-capture.json): the e2e's stand-in AI after a long
// answer at 60 x 20, and a shell's lines tmux wrapped at 30 columns.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { captureArgs, parseCapture } from '../src/main/pane-capture.ts';
import { readScreen, readTurn } from '../src/shared/excerpt.ts';

const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'tmux-capture.json'), 'utf8')) as {
  marker: string;
  captures: Record<string, { max: number; stdout: string }>;
};
const shot = (name: string, max?: number) => {
  const one = fixture.captures[name]!;
  const read = parseCapture(one.stdout, fixture.marker, max ?? one.max);
  assert.ok(read, name);
  return read;
};

test('the arguments ask for one pane of the session, its history and its width, in one call', () => {
  assert.deepEqual(captureArgs('mozel-1a2b3c4d', 240, 'M:'), [
    'capture-pane', '-p', '-N', '-S', '-240', '-t', '=mozel-1a2b3c4d:', ';',
    'display-message', '-p', '-t', '=mozel-1a2b3c4d:', 'M:#{pane_width}', ';',
    'capture-pane', '-p', '-J', '-S', '-240', '-t', '=mozel-1a2b3c4d:',
  ]);
});

test('a long answer: the user line above the screen is there, the rows end without their padding', () => {
  const { rows, cols, wrapped } = shot('fake-agent-long');
  assert.equal(cols, 60);
  assert.equal(rows.length, wrapped.length);
  assert.ok(rows.includes('> long'));
  assert.equal(rows[rows.length - 1], '  ? for shortcuts');
  assert.ok(rows.every((row) => row === row.trimEnd()));
  // The program wrapped its words itself: tmux broke no row.
  assert.ok(wrapped.every((one) => !one));
});

test('a long answer read from tmux: the strip quotes its last words, the sheet has the whole turn', () => {
  const { rows, cols, wrapped } = shot('fake-agent-long');
  assert.deepEqual(readScreen(rows, cols), { text: 'That is all of it. LAST-WORDS-OF-THE-ANSWER.', choices: [], selected: -1 });
  const turn = readTurn(rows, cols, wrapped);
  assert.ok(turn.opened);
  assert.deepEqual(turn.blocks.map((block) => block.kind), ['you', 'did', 'said']);
  assert.equal(turn.blocks[0]!.text, 'long');
  assert.equal(turn.blocks[1]!.text, 'Read(notes/plan.md)\n⎿  Read 212 lines');
  assert.ok(turn.blocks[2]!.text.endsWith('LAST-WORDS-OF-THE-ANSWER.'));
});

test('only the screen, as xterm holds it inside tmux, finds nothing to quote: the history is what makes it work', () => {
  const { rows, cols } = shot('fake-agent-long');
  assert.deepEqual(readScreen(rows.slice(-20), cols), { text: '', choices: [], selected: -1 });
});

test('the last rows only, when fewer are asked for', () => {
  const all = shot('fake-agent-long');
  const some = shot('fake-agent-long', 25);
  assert.equal(some.rows.length, 25);
  assert.deepEqual(some.rows, all.rows.slice(-25));
});

test('rows tmux wrapped are marked, a wide character that did not fit and a space at the edge included', () => {
  const { rows, cols, wrapped } = shot('shell-wraps');
  assert.equal(cols, 30);
  assert.deepEqual(
    rows.map((row, i) => `${wrapped[i] ? '+' : ' '}${row}`),
    [
      ' short line',
      ' this line is longer than thirt',
      '+y columns and tmux wraps it tw',
      '+ice over',
      ' aの日本語の文章はここで折れま',
      '+すよね。',
      ' twenty-nine characters here!!',
      '+next row',
      ' end',
      ' ',
    ],
  );
  // Joined again as they were written.
  const turn = readTurn(rows, cols, wrapped);
  assert.ok(turn.blocks.some((block) => block.text.includes('this line is longer than thirty columns and tmux wraps it twice over')));
  assert.ok(turn.blocks.some((block) => block.text.includes('aの日本語の文章はここで折れますよね。')));
});

test('output that is not a capture, or joined lines that do not match the rows, never invent wraps', () => {
  assert.equal(parseCapture('no marker here\n', fixture.marker, 10), null);
  assert.equal(parseCapture(`a\n${fixture.marker}x\nb\n`, fixture.marker, 10), null);
  const odd = parseCapture(`one\ntwo\n${fixture.marker}40\nonetwo-and-more\n`, fixture.marker, 10)!;
  assert.deepEqual(odd, { rows: ['one', 'two'], cols: 40, wrapped: [false, false] });
});
