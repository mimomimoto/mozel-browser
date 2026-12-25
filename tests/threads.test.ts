// The page's copy of a conversation (renderer/lib/threads.ts) against a stand-in for main: whatever order an answer and
// the numbered events come in, nothing that was missed goes unnoticed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, type AgentEvent, type AgentThread } from '../src/shared/agent.ts';

type Told = (payload: { threadId: string; seq: number; event: AgentEvent }) => void;
let tell: Told = () => undefined;
const asked: Array<(view: { thread: AgentThread; seq: number }) => void> = [];
(globalThis as unknown as { window: unknown }).window = {
  mozel: {
    on: (channel: string, run: Told) => {
      if (channel === 'agent:event') tell = run;
      return () => undefined;
    },
    invoke: () => new Promise((resolve) => asked.push(resolve)),
  },
};
const { Threads } = await import('../src/renderer/lib/threads.ts');
const titled = (title: string): AgentThread => newThread({ id: 't', presetId: 't3', driver: 'claude', cwd: '/p', title, access: 'full' }, 0);
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test('a word to read again that overtakes the answer is not lost: the conversation is read once more', async () => {
  const shown: string[] = [];
  const stop = new Threads().watch('t', (loaded) => shown.push(loaded.thread.title));
  // Main puts the conversation together again (its older pages are in) and skips a number, so that the page reads it anew.
  tell({ threadId: 't', seq: 4, event: { type: 'reread' } });
  asked.shift()!({ thread: titled('its last turns'), seq: 2 });
  await settled();
  assert.equal(asked.length, 1, 'read again');
  asked.shift()!({ thread: titled('all of it'), seq: 4 });
  await settled();
  assert.deepEqual(shown, ['its last turns', 'all of it']);
  assert.equal(asked.length, 0);
  stop();
});

test('events that follow the answer are applied to it, those it holds already are not', async () => {
  const shown: string[] = [];
  const stop = new Threads().watch('t', (loaded) => shown.push(loaded.thread.title));
  tell({ threadId: 't', seq: 6, event: { type: 'settings', title: 'renamed' } });
  tell({ threadId: 't', seq: 5, event: { type: 'settings', title: 'long since' } });
  asked.shift()!({ thread: titled('as read'), seq: 5 });
  await settled();
  assert.deepEqual([shown, asked.length], [['renamed'], 0]);
  stop();
});
