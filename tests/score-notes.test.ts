// The score's summaries (main/score-notes.ts): asked of the conversation's agent once for the turns that have none,
// kept in the profile, and never asked where they are off or the agent cannot answer.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ScoreNotes } from '../src/main/score-notes.ts';
import type { OnceAgent } from '../src/main/agent/once.ts';
import type { ScoreTurn } from '../src/shared/score.ts';

const turn = (id: string, over: Partial<ScoreTurn> = {}): ScoreTurn => ({ id, startedAt: 1000, endedAt: 2000, status: 'completed', title: `Ask ${id}`, you: `Do ${id}`, origin: null, said: `Did ${id}.`, files: [], runs: [], tokens: null, checkpoint: false, note: null, ...over });

function rig(answer: (input: string) => string | null, options: { on?: () => boolean } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-score-notes-')));
  const runs: Array<{ model: string | null; input: string }> = [];
  const changed: string[] = [];
  let now = 1_000_000;
  // Mozel's own AI through its host (main/mozel-ai.ts `hostAgent`): the ask is the host's thread, never a program.
  const agent = (): OnceAgent & { by: string } => ({
    driver: 'claude',
    model: 'haiku',
    by: 'Haiku 5.5',
    via: (ask) => {
      runs.push({ model: 'haiku', input: ask.prompt });
      const said = answer(ask.prompt);
      return said === null ? Promise.reject(new Error('no')) : Promise.resolve(JSON.parse(said) as unknown);
    },
  });
  const make = () =>
    new ScoreNotes({
      file: path.join(base, 'score-notes.json'),
      dir: path.join(base, 'score-notes'),
      on: options.on ?? (() => true),
      agent: (threadId) => Promise.resolve(threadId === 'gone' ? null : agent()),
      changed: (threadId) => changed.push(threadId),
      now: () => now,
    });
  return { base, runs, changed, make, later: (ms: number) => (now += ms) };
}

const every = (input: string): string => JSON.stringify({ turns: [...input.matchAll(/^=== turn (\S+)$/gm)].map((match) => ({ id: match[1], title: `About ${match[1]}`, did: `It did ${match[1]}.` })) });

test('turns the score shows are summarised once, by the model named, in a folder of Mozel’s own, and kept over a restart', async () => {
  const r = rig(every);
  const notes = r.make();
  await notes.load();
  assert.equal(notes.of('t', 'a'), null);
  // The turn that still runs, and one that said and did nothing, are not asked about.
  notes.want('t', [turn('a'), turn('b'), turn('c', { endedAt: null }), turn('d', { said: '' })]);
  // Asked again before the answer is there: one question, not two.
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.equal(r.runs.length, 1);
  assert.deepEqual([...r.runs[0]!.input.matchAll(/^=== turn (\S+)$/gm)].map((match) => match[1]), ['a', 'b']);
  assert.equal(r.runs[0]!.model, 'haiku');
  assert.deepEqual(notes.of('t', 'a'), { title: 'About a', did: 'It did a.', by: 'Haiku 5.5' });
  assert.deepEqual(notes.of('t', 'b'), { title: 'About b', did: 'It did b.', by: 'Haiku 5.5' });
  assert.deepEqual(r.changed, ['t']);
  // Nothing is missing any more: nothing is asked.
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.equal(r.runs.length, 1);
  // A new turn: that one alone.
  notes.want('t', [turn('a'), turn('b'), turn('e')]);
  await notes.settled();
  assert.deepEqual([...r.runs[1]!.input.matchAll(/^=== turn (\S+)$/gm)].map((match) => match[1]), ['e']);
  await notes.shutdown();
  assert.deepEqual(Object.keys((JSON.parse(readFileSync(path.join(r.base, 'score-notes.json'), 'utf8')) as { threads: Record<string, object> }).threads['t']!), ['a', 'b', 'e']);
  const second = r.make();
  await second.load();
  assert.deepEqual(second.of('t', 'e'), { title: 'About e', did: 'It did e.', by: 'Haiku 5.5' });
  // A conversation that holds the same turns (what was put aside, brought back) has their notes without a question.
  second.adopt('t', 'kept');
  assert.deepEqual(second.of('kept', 'a'), { title: 'About a', did: 'It did a.', by: 'Haiku 5.5' });
  second.want('kept', [turn('a'), turn('b'), turn('e')]);
  await second.settled();
  assert.equal(r.runs.length, 2);
  // The conversation is gone: its notes go with it.
  second.forget('t');
  assert.equal(second.of('t', 'e'), null);
  assert.deepEqual(second.of('kept', 'e'), { title: 'About e', did: 'It did e.', by: 'Haiku 5.5' });
});

test('only the newest six turns are asked about at once', async () => {
  const r = rig(every);
  const notes = r.make();
  notes.want('t', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => turn(id)));
  await notes.settled();
  assert.deepEqual([...r.runs[0]!.input.matchAll(/^=== turn (\S+)$/gm)].map((match) => match[1]), ['c', 'd', 'e', 'f', 'g', 'h']);
});

test('where summaries are off nothing is asked', async () => {
  let on = false;
  const r = rig(every, { on: () => on });
  const notes = r.make();
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 0);
  on = true;
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 1);
});

test('a question that fails rests its conversation, and a turn that cannot be summarised is left after two tries', async () => {
  let fail = true;
  const r = rig((input) => (fail ? null : every(input)));
  const notes = r.make();
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 1);
  assert.equal(notes.of('t', 'a'), null);
  assert.deepEqual(r.changed, []);
  // At once again: it rests.
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 1);
  // Ten minutes later it is tried once more, and fails again: that turn is left.
  r.later(11 * 60_000);
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 2);
  r.later(11 * 60_000);
  fail = false;
  notes.want('t', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 2);
  // Another turn of the same conversation is asked about as ever.
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.equal(r.runs.length, 3);
  assert.deepEqual(notes.of('t', 'b'), { title: 'About b', did: 'It did b.', by: 'Haiku 5.5' });
  // An agent whose program is not there cannot be asked: no run, and no loop.
  notes.want('gone', [turn('a')]);
  await notes.settled();
  assert.equal(r.runs.length, 3);
});

test('an answer that leaves a turn out counts as a try for that turn alone', async () => {
  const r = rig((input) => JSON.stringify({ turns: [...input.matchAll(/^=== turn (\S+)$/gm)].filter((match) => match[1] !== 'b').map((match) => ({ id: match[1], title: 'T', did: 'D' })) }));
  const notes = r.make();
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.deepEqual([notes.of('t', 'a')?.title, notes.of('t', 'b')], ['T', null]);
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.equal(r.runs.length, 2);
  // Two tries were made of b: it is left.
  notes.want('t', [turn('a'), turn('b')]);
  await notes.settled();
  assert.equal(r.runs.length, 2);
});
