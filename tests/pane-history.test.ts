// renderer/lib/pane-history.ts: when the screen readers read a session's rows from tmux, and how often tmux is asked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PtySessionInfo } from '../src/shared/ipc.ts';
import { PaneHistory, type Shot } from '../src/renderer/lib/pane-history.ts';

const screen: Shot = { rows: ['only the screen'], cols: 60, wrapped: [false] };
const pane: Shot = { rows: ['> long', 'above the screen', 'only the screen'], cols: 60, wrapped: [false, false, false] };

function world(session: Partial<PtySessionInfo> | null) {
  let info = session ? ({ id: 's1', tmux: 'mozel-1', status: 'idle', lastOutputAt: 1000, ...session } as PtySessionInfo) : undefined;
  const asked: number[] = [];
  const arrived: string[] = [];
  let answer: (shot: Shot | null) => void = () => undefined;
  const history = new PaneHistory({
    session: () => info,
    local: () => screen,
    ask: (_id, rows) => {
      asked.push(rows);
      return new Promise((resolve) => (answer = resolve));
    },
    arrived: (id) => arrived.push(id),
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { history, asked, arrived, answer: (shot: Shot | null) => answer(shot), set: (patch: Partial<PtySessionInfo>) => (info = { ...info!, ...patch }), tick };
}

test('outside tmux, and while it works, the terminal is read and tmux is never asked', () => {
  const plain = world({ tmux: null });
  assert.equal(plain.history.transcript('s1', 240), screen);
  assert.equal(plain.history.ready('s1'), null);
  const busy = world({ status: 'running' });
  assert.equal(busy.history.transcript('s1', 240), screen);
  assert.equal(busy.history.ready('s1'), null);
  assert.deepEqual([...plain.asked, ...busy.asked], []);
});

test('a quiet tmux session is asked once; its rows are read from then on, the readers told when they came', async () => {
  const w = world({});
  assert.equal(w.history.transcript('s1', 240), screen);
  w.history.transcript('s1', 600);
  w.history.transcript('s1', 240);
  assert.deepEqual(w.asked, [600]);
  w.answer(pane);
  await w.tick();
  assert.deepEqual(w.arrived, ['s1']);
  assert.deepEqual(w.history.transcript('s1', 600), pane);
  assert.deepEqual(w.history.transcript('s1', 2)!.rows, ['above the screen', 'only the screen']);
  assert.equal(w.history.ready('s1'), null);
  assert.deepEqual(w.asked, [600]);
});

test('a notice waits for the rows; the next quiet spell asks again', async () => {
  const w = world({});
  const ready = w.history.ready('s1');
  assert.ok(ready);
  w.answer(pane);
  await ready;
  assert.deepEqual(w.history.transcript('s1', 600), pane);
  w.set({ lastOutputAt: 2000 });
  assert.equal(w.history.transcript('s1', 600), screen);
  assert.deepEqual(w.asked, [600, 600]);
});

test('rows that come after the session printed again are not used, and nobody is told', async () => {
  const w = world({});
  const ready = w.history.ready('s1')!;
  w.set({ status: 'running', lastOutputAt: 1500 });
  w.answer(pane);
  await ready;
  assert.deepEqual(w.arrived, []);
  assert.equal(w.history.transcript('s1', 600), screen);
});

test('when tmux does not answer, the terminal is read and tmux is not asked again in that spell', async () => {
  const w = world({});
  const ready = w.history.ready('s1')!;
  w.answer(null);
  await ready;
  assert.equal(w.history.transcript('s1', 600), screen);
  assert.deepEqual(w.asked, [600]);
});
