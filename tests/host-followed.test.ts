// Which of a host's conversations a link lets go of (main/host-kit/followed.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toLetGo } from '../src/main/host-kit/followed.ts';
import type { AgentThread } from '../src/shared/agent.ts';

const one = (id: string, status: AgentThread['status'], viewedAt: number) => [id, { thread: { status }, viewedAt }] as const;
const none = (): boolean => false;

test('the longest unseen go first, and only as many as are too many', () => {
  const followed = [one('a', 'idle', 3), one('b', 'failed', 1), one('c', 'idle', 2), one('d', 'idle', 4)];
  assert.deepEqual(toLetGo(followed, 4, none), []);
  assert.deepEqual(toLetGo(followed, 2, none), ['b', 'c']);
});

test('those at work, asking or on screen are kept, and push nobody out', () => {
  const busy = Array.from({ length: 12 }, (_, i) => one(`w${i}`, i % 2 === 0 ? 'working' : 'waiting', 10 + i));
  const rest = [one('front', 'idle', 1), one('older', 'idle', 2), one('newer', 'idle', 3)];
  assert.deepEqual(toLetGo([...busy, ...rest], 3, none), []);
  assert.deepEqual(toLetGo([...busy, ...rest], 1, (id) => id === 'front'), ['older']);
});
