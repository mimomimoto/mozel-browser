// A project's day across its conversations, and what an agent suggests doing next (shared/digest.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayStart, digestWords, projectDigest, suggestionsFrom, suggestPrompt, SUGGESTIONS_MAX } from '../src/shared/digest.ts';
import type { ScoreLine, ScoreTurn } from '../src/shared/score.ts';

const MIN = 60_000;
const NOW = new Date(2026, 10, 19, 15, 0, 0).getTime();
const turn = (id: string, startedAt: number, endedAt: number | null, over: Partial<ScoreTurn> = {}): ScoreTurn => ({ id, startedAt, endedAt, status: endedAt === null ? 'running' : 'completed', title: id, you: `asked ${id}`, origin: null, said: '', files: [], runs: [], tokens: null, checkpoint: false, note: null, ...over });
const line = (threadId: string, cwd: string, turns: ScoreTurn[], over: Partial<ScoreLine> = {}): ScoreLine => ({ threadId, title: `T ${threadId}`, cwd, createdAt: 0, presetId: 'claude', status: 'idle', turns, waitsSince: null, queued: [], unseen: false, asides: [], ...over });

test('the day starts at the machine’s midnight', () => {
  assert.equal(dayStart(NOW), new Date(2026, 10, 19, 0, 0, 0).getTime());
});

test('a project’s day: turns since midnight, files once each from each conversation’s own folder, commands and the failed ones', () => {
  const since = dayStart(NOW);
  const yesterday = since - 60 * MIN;
  const lines = [
    // Yesterday's turn does not count; today's two do, one of them still running.
    line('a', '/work', [
      turn('old', yesterday - 10 * MIN, yesterday, { files: [{ path: '/work/old.ts', added: 9, removed: 9 }] }),
      turn('t1', since + 60 * MIN, since + 70 * MIN, { files: [{ path: '/work/src/a.ts', added: 5, removed: 1 }], runs: [{ command: 'npm test', ok: false, at: since + 69 * MIN, says: 'exit 1' }], note: { title: 'Fixed', did: 'Fixed the redirect.', by: 'Haiku' } }),
      // An edit that waits for the user's leave has changed no line yet: not counted.
      turn('t2', since + 80 * MIN, null, { said: 'Working on it', files: [{ path: '/work/src/b.ts', added: 0, removed: 0 }] }),
    ]),
    // A worktree of the same repository changed the same file: counted once for the project.
    line('b', '/trees/b', [turn('u1', since + 20 * MIN, since + 30 * MIN, { files: [{ path: '/trees/b/src/a.ts', added: 2, removed: 0 }], runs: [{ command: 'ls', ok: true, at: since + 25 * MIN, says: '' }], said: 'Done.' })], { waitsSince: since + 31 * MIN }),
    // Nothing today: no row.
    line('c', '/work', [turn('v1', yesterday - 5 * MIN, yesterday)]),
  ];
  const digest = projectDigest(lines, since, NOW);
  assert.deepEqual({ conversations: digest.conversations, turns: digest.turns, files: digest.files, added: digest.added, removed: digest.removed, ran: digest.ran, failed: digest.failed }, { conversations: 2, turns: 3, files: 1, added: 7, removed: 1, ran: 2, failed: 1 });
  // The one that did something last first; what it did last is its summary, else its own words, else what it was asked.
  assert.deepEqual(digest.rows.map((row) => [row.threadId, row.turns, row.files, row.failed, row.said, row.working, row.waits]), [
    ['a', 2, 1, 1, 'Working on it', true, false],
    ['b', 1, 1, 0, 'Done.', false, true],
  ]);
  assert.equal(digestWords(digest), '2 conversations · 3 turns · 1 file +7 −1 · 2 commands, 1 failed');
  assert.equal(digestWords(projectDigest([], since, NOW)), '');
});

test('what next: the prompt names the project and the day, and the answer is taken only in its shape, at most five', () => {
  const since = dayStart(NOW);
  const digest = projectDigest([line('a', '/work', [turn('t1', since + MIN, since + 2 * MIN, { said: 'Wrote the parser.' })])], since, NOW);
  const prompt = suggestPrompt('atlas', digest);
  assert.ok(prompt.startsWith('Suggest what to do next in the project “atlas”'));
  assert.match(prompt, /read and search only, change nothing and run nothing/);
  assert.match(prompt, /Done here today \(1 conversation · 1 turn\):\n- “T a”: Wrote the parser\./);
  assert.match(suggestPrompt('atlas', projectDigest([], since, NOW)), /Nothing was done here today\./);
  assert.equal(suggestionsFrom(null), 'The agent gave no suggestions in their shape.');
  assert.equal(suggestionsFrom({ tasks: 'no' }), 'The agent gave no suggestions in their shape.');
  const many = Array.from({ length: 8 }, (_, index) => ({ title: `Task ${index}`, why: 'Because.', prompt: `Do ${index}.` }));
  assert.equal((suggestionsFrom({ tasks: many }) as unknown[]).length, SUGGESTIONS_MAX);
  // Without words for an agent, or a second of the same title, it is no suggestion; long words are cut at a word.
  const found = suggestionsFrom({ tasks: [{ title: 'A', why: 'x', prompt: '' }, { title: 'B', why: 'y '.repeat(200), prompt: ' Do B. ' }, { title: 'B', why: 'z', prompt: 'again' }, 7] });
  assert.ok(Array.isArray(found));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.prompt, 'Do B.');
  assert.ok(found[0]!.why.length <= 240 && found[0]!.why.endsWith('…'));
});
