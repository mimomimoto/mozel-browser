// A terminal lent to an agent (shared/terminal-lend.ts, the door's terminal tools): what counts as the user typing,
// the limits of an agent's writes, and the tools' arguments.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownTools, type McpTools } from '../src/shared/door.ts';
import { TERMINAL_KEYS, TERMINAL_WRITE_MAX, TERMINAL_WRITES_PER_10S, terminalAnswer, writeRefusal } from '../src/shared/terminal-lend.ts';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

test('what a terminal answers its program is not the user typing; any key the user presses is', () => {
  for (const answer of [`${ESC}[12;40R`, `${ESC}[?1;2c`, `${ESC}[0n`, `${ESC}[I`, `${ESC}[O`, `${ESC}]11;rgb:0000/0000/0000${BEL}`, `${ESC}]10;rgb:ffff/ffff/ffff${ESC}\\`, `${ESC}[12;40R${ESC}[I`]) assert.equal(terminalAnswer(answer), true, JSON.stringify(answer));
  for (const typed of ['a', 'ls\r', `${ESC}[A`, `${ESC}`, '\u0003', `${ESC}[200~text${ESC}[201~`, `${ESC}[12;40Rx`, '']) assert.equal(terminalAnswer(typed), false, JSON.stringify(typed));
});

test('an agent’s writes: a size and a pace, and the keys it may press', () => {
  assert.equal(writeRefusal([], 1000, 10), null);
  assert.match(writeRefusal([], 1000, TERMINAL_WRITE_MAX + 1) ?? '', /^4096 characters is the most/);
  const busy = Array.from({ length: TERMINAL_WRITES_PER_10S }, (_, index) => 50_000 + index);
  assert.match(writeRefusal(busy, 50_100, 1) ?? '', /^20 writes in ten seconds/);
  assert.equal(writeRefusal(busy.slice(1), 50_100, 1), null);
  assert.equal(writeRefusal(busy, 60_000 + 1, 1), null);
  assert.deepEqual(Object.keys(TERMINAL_KEYS), ['Enter', 'Tab', 'Escape', 'Backspace', 'Up', 'Down', 'Right', 'Left', 'C-c', 'C-d', 'C-z', 'C-l']);
  assert.equal(TERMINAL_KEYS['C-c'], '\u0003');
  assert.equal(TERMINAL_KEYS['Up'], `${ESC}[A`);
});

test('the terminal tools: offered where Mozel gives them, their arguments read and bounded', async () => {
  const base: McpTools = { startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') };
  assert.equal(ownTools(base).tools.some((tool) => tool.name.startsWith('terminal_')), false);
  const calls: unknown[][] = [];
  const set = ownTools({
    ...base,
    terminal: {
      list: () => Promise.resolve('none'),
      open: (title) => (calls.push(['open', title]), Promise.resolve('opened')),
      read: (terminal, lines) => (calls.push(['read', terminal, lines]), Promise.resolve('read')),
      type: (terminal, text, enter) => (calls.push(['type', terminal, text, enter]), Promise.resolve('typed')),
      key: (terminal, key) => (calls.push(['key', terminal, key]), Promise.resolve('pressed')),
      wait: (terminal, text, seconds) => (calls.push(['wait', terminal, text, seconds]), Promise.resolve('waited')),
    },
  });
  assert.deepEqual(set.tools.filter((tool) => tool.name.startsWith('terminal_')).map((tool) => tool.name), ['terminal_list', 'terminal_open', 'terminal_read', 'terminal_type', 'terminal_key', 'terminal_wait']);
  assert.equal(await set.call('terminal_list', {}), 'none');
  // A terminal of its own: its name in one line, forty characters at most.
  await set.call('terminal_open', { title: '  dev\n   server  ' });
  await set.call('terminal_open', { title: 'x'.repeat(60) });
  await set.call('terminal_open', {});
  await set.call('terminal_read', { terminal: ' t1 ' });
  await set.call('terminal_read', { lines: '9999' });
  await set.call('terminal_read', { lines: 'many' });
  await set.call('terminal_type', { terminal: 't1', text: 'npm test', enter: 'yes' });
  await set.call('terminal_type', { text: '  keep my spaces  ' });
  await set.call('terminal_key', { key: ' C-c ' });
  await set.call('terminal_wait', { text: ' ready ', seconds: '120' });
  await set.call('terminal_wait', {});
  await assert.rejects(set.call('terminal_type', { text: '' }), /What to type is missing/);
  assert.deepEqual(calls, [
    ['open', 'dev server'],
    ['open', 'x'.repeat(40)],
    ['open', ''],
    ['read', 't1', 60],
    ['read', '', 400],
    ['read', '', 60],
    ['type', 't1', 'npm test', true],
    ['type', '', '  keep my spaces  ', false],
    ['key', '', 'C-c'],
    ['wait', '', 'ready', 30],
    ['wait', '', '', 10],
  ]);
});
