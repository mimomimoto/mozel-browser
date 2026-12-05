// The host kit's teller (docs/decisions/0016-host-kit.md, step P6): each entry told only when it changed, as a host's
// thread reader tells them (Paseo's recorded runs are in archive/tests/paseo-link.test.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventTeller } from '../src/shared/host-kit/teller.ts';
import { jsonWords, ms, rec, str } from '../src/shared/host-kit/readers.ts';

test('a message once; an answer streamed then appended; the same whole answer twice is told once', () => {
  const told = new EventTeller();
  assert.equal(told.user('u1', 'hi', 1).length, 1);
  assert.deepEqual(told.user('u1', 'hi', 1), []);
  assert.deepEqual(told.text('m1', 'Hel', true), [{ type: 'text', id: 'm1', text: 'Hel', append: false, done: false, parent: null }]);
  assert.deepEqual(told.text('m1', 'lo', true), [{ type: 'text', id: 'm1', text: 'lo', append: true, done: false, parent: null }]);
  assert.equal(told.text('m2', 'Whole', false).length, 1);
  assert.deepEqual(told.text('m2', 'Whole', false), []);
  told.forget();
  assert.equal(told.user('u1', 'hi', 1).length, 1);
});

test('a running notice is said again once done; a done one once; empty words never; a thought is closed once', () => {
  const told = new EventTeller();
  assert.equal(told.notice('n1', 'info', 'Compacting…', false).length, 1);
  assert.deepEqual(told.notice('n1', 'info', 'Compacting…', false), []);
  assert.equal(told.notice('n1', 'info', 'Compacted', true).length, 1);
  assert.deepEqual(told.notice('n1', 'info', 'Compacted', true), []);
  assert.deepEqual(told.notice('n2', 'warn', '  '), []);
  told.thinking('k1', 'Hmm', false, false);
  assert.equal(told.thoughtEnd('k1').length, 1);
  assert.deepEqual(told.thoughtEnd('k1'), []);
  assert.equal(told.todos([{ text: 'a', status: 'pending' }]).length, 1);
  assert.deepEqual(told.todos([{ text: 'a', status: 'pending' }]), []);
});

test('a tool call: told, its output as it grows, its end once; told again only when what it is changed', () => {
  const told = new EventTeller();
  const call = { name: 'Bash', tool: 'command' as const, title: 'ls', detail: 'ls', path: null };
  assert.deepEqual(told.tool('c1', call, 's1', 'a', null, 1).map((one) => one.type), ['tool', 'tool-output']);
  assert.deepEqual(told.tool('c1', call, 's1', 'ab', null, 1), [{ type: 'tool-output', id: 'c1', text: 'b' }]);
  const end = { status: 'done' as const, output: 'ab', diff: null, exitCode: 0 };
  assert.deepEqual(told.tool('c1', call, 's1', 'ab', end, 2).map((one) => one.type), ['tool-done']);
  assert.deepEqual(told.tool('c1', call, 's1', 'ab', end, 2), []);
  assert.deepEqual(told.tool('c1', { ...call, title: 'ls -l' }, 's2', 'ab', end, 3).map((one) => one.type), ['tool']);
});

test('the readers take nothing of the wrong shape, and never throw', () => {
  assert.deepEqual(rec([1]), {});
  assert.equal(str(5), '');
  assert.equal(ms('not a time'), null);
  assert.equal(jsonWords({ a: 1 }), '{\n  "a": 1\n}');
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  assert.equal(jsonWords(loop), '');
});
