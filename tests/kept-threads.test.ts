// The conversations kept in the profile (main/agent/kept-threads.ts): read back at rest, named, snoozed, settled and
// removed; nothing is sent from them and no program is started.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { KeptThreads } from '../src/main/agent/kept-threads.ts';
import { newThread, reduceThread, SNOOZE_MAX_MS, type AgentEvent, type AgentThread, type ThreadSummary } from '../src/shared/agent.ts';

const HOUR = 60 * 60_000;
const PICTURE = '0f3c9a2b-1d2e-4f5a-8b6c-7d8e9f0a1b2c.png';

/** A conversation of one turn, as its file holds it. */
function conversation(id: string, title: string, said: string, at: number): AgentThread {
  let thread = newThread({ id, presetId: 'claude', driver: 'claude', cwd: '/work/atlas', title, access: 'supervised' }, at);
  const events: AgentEvent[] = [
    { type: 'turn-started', turn: 'turn-1', at, before: null },
    { type: 'user', id: 'u1', text: `Look into the ${title}`, images: [], at },
    { type: 'text', id: 'a1', text: said, append: false, done: true, parent: null },
    { type: 'turn-ended', status: 'completed', error: null, usage: null, cost: null, at },
  ];
  for (const event of events) thread = reduceThread(thread, event, at);
  return thread;
}

/** A profile with these conversations, read by a `KeptThreads` of its own each time. */
function profile(threads: AgentThread[]) {
  const dir = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-kept-'))), 'agents');
  mkdirSync(dir);
  for (const thread of threads) writeFileSync(path.join(dir, `${thread.id}.json`), JSON.stringify({ version: 1, thread }));
  const clock = { now: 10 * HOUR };
  const events: Array<{ threadId: string; seq: number; type: string }> = [];
  const lists: ThreadSummary[][] = [];
  const read = async (): Promise<KeptThreads> => {
    const kept = new KeptThreads({
      dir,
      presets: () => [{ id: 'claude', name: 'Claude Code' }],
      event: (threadId, seq, event) => events.push({ threadId, seq, type: event.type }),
      changed: (summaries) => lists.push(summaries),
      now: () => clock.now,
    });
    await kept.load();
    return kept;
  };
  const onDisk = (id: string): AgentThread => (JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')) as { thread: AgentThread }).thread;
  return { dir, clock, events, lists, read, onDisk };
}

test('conversations are read back whole and at rest; a file that is none, or named after another, is not read and not lost', async () => {
  const working = reduceThread(conversation('kept-2', 'sidebar', 'Half of it.', HOUR), { type: 'turn-started', turn: 'turn-2', at: 2 * HOUR, before: null }, 2 * HOUR);
  const p = profile([conversation('kept-1', 'parser', 'It dropped the last line.', HOUR), working]);
  writeFileSync(path.join(p.dir, 'broken.json'), '{ not json');
  writeFileSync(path.join(p.dir, 'other.json'), JSON.stringify({ version: 1, thread: conversation('someone-else', 'x', 'y', HOUR) }));
  const kept = await p.read();
  assert.deepEqual(kept.list().map((line) => [line.id, line.title, line.status]).sort(), [['kept-1', 'parser', 'idle'], ['kept-2', 'sidebar', 'idle']]);
  assert.equal(kept.has('someone-else'), false);
  const view = kept.view('kept-1')!;
  assert.deepEqual([view.agent, view.seq, view.thread.entries.map((entry) => entry.kind)], ['Claude Code', 0, ['user', 'text']]);
  // It takes no message, no picture and no plan, and names no model.
  assert.deepEqual([view.capabilities.steer, view.capabilities.images, view.capabilities.plan, view.catalog.models], [false, false, false, []]);
  assert.equal(kept.view('nobody'), null);
  assert.deepEqual(readdirSync(p.dir).filter((name) => /^(broken|other)/.test(name)).map((name) => name.replace(/-\d+$/, '')).sort(), ['broken.json.unreadable', 'other.json']);
});

test('what was said is found again, the conversation used last first', async () => {
  const p = profile([conversation('kept-1', 'parser', 'The colour is teal.', HOUR), conversation('kept-2', 'theme', 'Teal, then sand.', 2 * HOUR)]);
  const kept = await p.read();
  assert.deepEqual(kept.search('teal').map((hit) => hit.threadId), ['kept-2', 'kept-1']);
  assert.deepEqual(kept.search('violet'), []);
});

test('a name, a draft, unread and settled are kept in its file; the window hears of a change once, and of a draft not at all', async () => {
  const p = profile([conversation('kept-1', 'parser', 'Done.', HOUR)]);
  const kept = await p.read();
  kept.rename('kept-1', '  The   parser, again ');
  kept.rename('kept-1', '   ');
  kept.seen('kept-1');
  kept.unsee('kept-1');
  kept.draft('kept-1', 'Then the lexer');
  kept.settle('kept-1');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(p.events.map((one) => [one.seq, one.type]), [[1, 'settings'], [2, 'seen'], [3, 'unseen'], [4, 'settled']]);
  assert.equal(p.lists.length, 1);
  assert.deepEqual([p.lists[0]![0]!.title, p.lists[0]![0]!.settled], ['The parser, again', p.clock.now]);
  await kept.flush();
  assert.deepEqual([p.onDisk('kept-1').title, p.onDisk('kept-1').draft, p.onDisk('kept-1').settled], ['The parser, again', 'Then the lexer', p.clock.now]);
  const again = await p.read();
  again.unsettle('kept-1');
  assert.equal(again.thread('kept-1')!.settled, null);
  // Its folder moved with it; a folder that is no path is refused.
  again.moveTo('kept-1', '/work/moved');
  assert.equal(again.thread('kept-1')!.cwd, '/work/moved');
  assert.throws(() => again.moveTo('kept-1', 'moved'), /That folder is not there/);
  await again.flush();
});

test('a snooze ends at its time, also over a restart, and is never longer than the longest', async () => {
  const p = profile([conversation('kept-1', 'parser', 'Done.', HOUR)]);
  const kept = await p.read();
  kept.snooze('kept-1', p.clock.now + 30 * 24 * HOUR);
  assert.equal(kept.thread('kept-1')!.snooze, p.clock.now + SNOOZE_MAX_MS);
  kept.snooze('kept-1', p.clock.now + 20);
  await kept.flush();
  p.clock.now += 30;
  const again = await p.read();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(again.thread('kept-1')!.snooze, null);
  // A time that has passed is none.
  again.snooze('kept-1', p.clock.now - 1);
  assert.equal(again.thread('kept-1')!.snooze, null);
  again.snooze('kept-1', null);
  kept.snooze('kept-1', null);
  await Promise.all([kept.flush(), again.flush()]);
});

test('a picture is given by its own name only; removed, a conversation takes its file and its pictures along', async () => {
  const p = profile([conversation('kept-1', 'parser', 'Done.', HOUR), conversation('kept-2', 'theme', 'Done.', HOUR)]);
  const kept = await p.read();
  const files = kept.filesDir('kept-1');
  mkdirSync(files, { recursive: true });
  writeFileSync(path.join(files, PICTURE), 'png');
  assert.deepEqual(await kept.image('kept-1', PICTURE), { mediaType: 'image/png', data: Buffer.from('png').toString('base64') });
  for (const name of ['../kept-2.json', PICTURE.replace('.png', '.svg'), 'other.png']) assert.equal(await kept.image('kept-1', name), null, name);
  assert.equal(await kept.image('nobody', PICTURE), null);
  await kept.remove('kept-1');
  assert.deepEqual([kept.has('kept-1'), existsSync(path.join(p.dir, 'kept-1.json')), existsSync(files), existsSync(path.join(p.dir, 'kept-2.json'))], [false, false, false, true]);
  assert.throws(() => kept.settle('kept-1'), /Unknown conversation/);
});
