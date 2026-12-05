import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesScreen, lastVisibleLine, outputTail, printsText, stripAnsi, visibleLines } from '../src/shared/ansi.ts';

test('stripAnsi removes CSI, OSC, and bare escapes', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m plain'), 'red plain');
  assert.equal(stripAnsi('\u001b]0;title\u0007text'), 'text');
  assert.equal(stripAnsi('\u001b]8;;https://x\u001b\\link\u001b]8;;\u001b\\'), 'link');
  assert.equal(stripAnsi('\u001b[?25l\u001b[2K\u001b[1;1Hhi'), 'hi');
});

test('lastVisibleLine picks the last non-empty line after carriage returns', () => {
  assert.equal(lastVisibleLine('a\nb\n\n'), 'b');
  assert.equal(lastVisibleLine('progress 10%\rprogress 90%'), 'progress 90%');
  assert.equal(lastVisibleLine('\u001b[32m✓ done\u001b[0m\n'), '✓ done');
  assert.equal(lastVisibleLine(''), '');
  assert.equal(lastVisibleLine('x'.repeat(200), 10), `${'x'.repeat(9)}…`);
});

test('visibleLines keeps every non-blank line, newest last, with ANSI and carriage returns applied', () => {
  const lines = visibleLines('\u001b[32mone\u001b[0m\n\nprogress 10%\rprogress 90%\nthree  \n');
  assert.deepEqual(lines, ['one', 'progress 90%', 'three']);
  assert.deepEqual(visibleLines('   \n\n'), []);
});

test('lines as a terminal sends them (ended with \r\n) are kept whole', () => {
  // Before, the \r of every line end was read as "start the line again": nothing of a finished line was left.
  assert.deepEqual(visibleLines('echo one\r\necho one\r\necho two'), ['echo one', 'echo one', 'echo two']);
  assert.deepEqual(visibleLines('total 8\r\n-rw-r--r--  1 me  staff  12 Nov 12 a.txt\r\nme@mac ~ % '), ['total 8', '-rw-r--r--  1 me  staff  12 Nov 12 a.txt', 'me@mac ~ %']);
  assert.equal(lastVisibleLine('Compiling…\r\nFinished in 2.1s\r\n'), 'Finished in 2.1s');
  assert.equal(lastVisibleLine('\u001b[32m✓ 198 tests passed\u001b[0m\r\n\r\n'), '✓ 198 tests passed');
  // A bar that draws itself again in place still shows its last state, whichever way it returns.
  assert.deepEqual(visibleLines('progress 10%\rprogress 100%\r\ndone\r\n'), ['progress 100%', 'done']);
  assert.equal(lastVisibleLine('progress 10%\rprogress 55%\r'), 'progress 55%');
  assert.equal(lastVisibleLine('\rprogress 60%'), 'progress 60%');
  assert.deepEqual(visibleLines('\r\n\r\n  \r\n'), []);
});

test('every kind of escape is taken out, and the control characters that are left', () => {
  // What a shell prompt sends: save and restore the cursor, keypad modes, a character set.
  assert.equal(stripAnsi('\u001b7~\u001b8'), '~');
  assert.equal(stripAnsi('\u001b=\u001b>\u001b(Bplain'), 'plain');
  // Strings that end with ST (DCS, APC, PM, SOS): their bodies are not text.
  assert.equal(stripAnsi('a\u001bP1$r0m\u001b\\b'), 'ab');
  assert.equal(stripAnsi('a\u001b_Gi=1;AAAA\u001b\\b\u001b^note\u001b\\c\u001bXsos\u001b\\d'), 'abcd');
  // A title cut off at the end of a chunk leaves no half of itself behind.
  assert.equal(stripAnsi('done\u001b]0;a long tit'), 'done');
  // 8-bit CSI.
  assert.equal(stripAnsi('\u009b31mred\u009b0m'), 'red');
  assert.deepEqual(visibleLines('\u001b7~\u001b8\r\n\u0007$ \u000e\u000f'), ['~', '$']);
  assert.equal(lastVisibleLine('ready\u0007\r\n\u001b'), 'ready');
  // Tabs are text.
  assert.deepEqual(visibleLines('a\tb\r\n'), ['a\tb']);
});

test('outputTail keeps the end of what a command printed as a terminal shows it', () => {
  assert.deepEqual(outputTail('\u001b[32mready\u001b[0m\r\n10%\r50%\r100%\n\nnext\n\n'), { text: 'ready\n100%\n\nnext', cut: false });
  assert.deepEqual(outputTail('\n\na\nb\nc\nd', 2), { text: 'c\nd', cut: true });
  // Blank lines at the start of what is kept go too; dropped blank lines alone cut nothing.
  assert.deepEqual(outputTail('a\n\nb', 2), { text: 'b', cut: true });
  assert.deepEqual(outputTail('\n\nb', 2), { text: 'b', cut: false });
  assert.deepEqual(outputTail('x'.repeat(12), 5, 10), { text: `${'x'.repeat(9)}…`, cut: false });
  assert.deepEqual(outputTail(''), { text: '', cut: false });
});

test('printsText: output that shows a character, not the cursor state tmux sends again or blank lines', () => {
  assert.equal(printsText('\u001b[?2026h\u001b[?25l\u001b[?12l\u001b[?25h\u001b[?2026l'), false);
  assert.equal(printsText('\r\n'), false);
  assert.equal(printsText('\u001b]0;title\u0007\u001b[K'), false);
  assert.equal(printsText('late-7\r\n\u001b[?2026h'), true);
  assert.equal(printsText('\u001b[31m!\u001b[0m'), true);
});

test('changesScreen: a title and the cursor state tmux sends with it are not work; anything drawn is', () => {
  // What tmux 3.8 sends when a program inside changes its title (seen from a pty).
  assert.equal(changesScreen('\u001b]0;[ 1 ] Helper\u0007\u001b[?25l\u001b[?12l\u001b[?25h'), false);
  assert.equal(changesScreen('\u001b]0;title\u0007'), false);
  assert.equal(changesScreen('\u001b]7;file://host/tmp\u001b\\'), false);
  assert.equal(changesScreen('\u001b[?2004h'), false);
  assert.equal(changesScreen('\r\u001b[2K✻ Working…'), true);
  assert.equal(changesScreen('\u001b]0;t\u0007\u001b[2K'), true);
  assert.equal(changesScreen('\r\n'), true);
});
