// What a terminal answers its program is told from what the user types (shared/terminal-answer.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalAnswer } from '../src/shared/terminal-answer.ts';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

test('what a terminal answers its program is not the user typing; any key the user presses is', () => {
  for (const answer of [
    `${ESC}[12;40R`, `${ESC}[?1;2c`, `${ESC}[0n`, `${ESC}[I`, `${ESC}[O`, `${ESC}]11;rgb:0000/0000/0000${BEL}`, `${ESC}]10;rgb:ffff/ffff/ffff${ESC}\\`, `${ESC}[12;40R${ESC}[I`,
    // What tmux and vim ask as they start: secondary attributes, a mode, the window's size, a setting.
    `${ESC}[>0;276;0c`, `${ESC}[?2026;2$y`, `${ESC}[8;40;124t`, `${ESC}P1$r0m${ESC}\\`,
  ])
    assert.equal(terminalAnswer(answer), true, JSON.stringify(answer));
  for (const typed of ['', 'a', 'ls\r', `${ESC}[A`, ESC, String.fromCharCode(3), `${ESC}[200~text${ESC}[201~`, `${ESC}[12;40Rx`, `${ESC}[5~`, `${ESC}[1;2D`]) assert.equal(terminalAnswer(typed), false, JSON.stringify(typed));
});
