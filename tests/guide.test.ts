// Review guides (shared/guide.ts, main/guides.ts; docs/decisions/0009-the-remaining-gaps.md): the shape a guide is
// written in, what the agent is asked (through the host of Mozel's own AI, never a program), when a guide is stale, and
// how a failure is said.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUIDE_SHAPE, guideFromRecord, guidePrompt, guideStopsFrom, stopQuote, type GuideStop } from '../src/shared/guide.ts';
import { shapeProblem } from '../src/shared/result-shape.ts';
import { Guides, namedAsListed, type GuidesDeps } from '../src/main/guides.ts';

const STOP: GuideStop = {
  title: 'The callback keeps where the user came from',
  summary: 'Before, next was read after the session middleware rewrote the request. Now it is kept in the sign-in state.',
  attention: { kind: 'contract', note: 'next must be a path of our own' },
  excerpts: [{ path: 'src/auth/callback.ts', side: 'new', start: 12, end: 18, caption: 'next is read from the state' }],
  files: [{ path: 'src/auth/state.ts', note: 'the state carries next' }],
  notes: [{ path: 'src/auth/callback.ts', line: 14, title: 'Why the state', body: 'The middleware rewrites the request before this runs.' }],
  questions: ['Why not keep it in a cookie?'],
};

test('a guide’s shape is one Mozel checks itself, and what an agent returns is held to it', () => {
  assert.equal(shapeProblem(GUIDE_SHAPE), null);
  assert.deepEqual(guideStopsFrom({ stops: [STOP] }), [STOP]);
  // An excerpt written the wrong way round is put right; a stop without its parts is refused, by the path.
  assert.deepEqual((guideStopsFrom({ stops: [{ ...STOP, excerpts: [{ ...STOP.excerpts[0]!, start: 18, end: 12 }] }] }) as GuideStop[])[0]!.excerpts[0], { ...STOP.excerpts[0]!, start: 12, end: 18 });
  assert.match(guideStopsFrom({ stops: [{ title: 'x' }] }) as string, /^The guide does not have its shape: \$\.stops\[0\]: "summary" is missing/);
  assert.match(guideStopsFrom({ stops: [] }) as string, /has 0 items, fewer than 1/);
  assert.match(guideStopsFrom({ stops: [{ ...STOP, attention: { kind: 'style', note: 'x' } }] }) as string, /"style" is not one of "tradeoff", "contract", "product", "risk", "accessibility"/);
});

test('the agent is asked for a tour, read-only, with the changes as data and the user’s own words last', () => {
  const prompt = guidePrompt({ title: 'Fix the login redirect', base: 'main', stat: 'M src/auth/callback.ts', log: 'abc123 Keep next', diff: '@@ -1 +1 @@\n-a\n+b\n', instructions: 'Put tests last.' });
  assert.match(prompt, /^You prepare a guided tour of a task's changes/);
  assert.match(prompt, /Investigate before you answer, read-only: change nothing, run nothing\./);
  assert.ok(prompt.includes('<diff>\n@@ -1 +1 @@\n-a\n+b\n\n</diff>'));
  assert.ok(prompt.includes('<commits>\nabc123 Keep next\n</commits>'));
  assert.ok(prompt.endsWith('<preferences>\nPut tests last.\n</preferences>'));
  assert.ok(!guidePrompt({ title: 'T', base: 'main', stat: '', log: '', diff: '', instructions: ' ' }).includes('<preferences>'));
});

test('a stop is quoted for the conversation: its title, summary, what to look at, and where', () => {
  assert.equal(
    stopQuote(STOP, 1, 4),
    '> Stop 2 of 4 of the review guide: The callback keeps where the user came from\n>\n> Before, next was read after the session middleware rewrote the request. Now it is kept in the sign-in state.\n>\n> To look closely at (contract): next must be a path of our own\n>\n> Where: src/auth/callback.ts:12-18, src/auth/state.ts\n\n',
  );
});

/** A task with one changed file, Mozel's own AI as given (through its host: `via`), and each ask recorded. */
function rig(answer: () => unknown = () => ({ stops: [STOP] }), asked = true) {
  let diff = 'diff --git a/src/auth/callback.ts b/src/auth/callback.ts\n@@ -10,2 +10,3 @@\n a\n+b\n c\n';
  const asks: Array<{ prompt: string; shape: object; what: string }> = [];
  const told: string[] = [];
  const deps: GuidesDeps = {
    file: '/nowhere/guides.json',
    changes: () => Promise.resolve({ dir: '/work/acme', against: 'a'.repeat(40), base: 'main', title: 'Fix the login redirect', files: [{ path: 'src/auth/callback.ts', untracked: false, status: 'M' }] }),
    diff: () => Promise.resolve(diff),
    log: () => Promise.resolve('abc123 Keep next\n'),
    program: () =>
      Promise.resolve(
        asked
          ? {
              driver: 'claude' as const,
              model: 'opus',
              via: (ask: { prompt: string; shape: object; what: string }) => {
                asks.push(ask);
                const said = answer();
                return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
              },
            }
          : null,
      ),
    instructions: () => 'Put tests last.',
    changed: (taskId) => told.push(taskId),
    now: () => 5_000,
  };
  const guides = new Guides(deps);
  return { guides, asks, told, change: (next: string) => (diff = next) };
}
const settle = async (guides: Guides, taskId: string) => {
  for (let i = 0; i < 50 && (await guides.state(taskId)).running; i++) await new Promise((resolve) => setTimeout(resolve, 2));
};

test('a guide is asked of Mozel’s own AI through its host, in its shape, with the diff; no program of this Mac is named', async () => {
  const { guides, asks, told } = rig();
  assert.deepEqual(await guides.state('t1'), { guide: null, running: false, error: null, stale: false, can: true });
  guides.write('t1');
  await settle(guides, 't1');
  const ask = asks[0]!;
  assert.equal(asks.length, 1);
  assert.deepEqual(ask.shape, GUIDE_SHAPE);
  assert.equal(ask.what, 'guide');
  assert.ok(ask.prompt.includes('<diff>\ndiff --git a/src/auth/callback.ts'), ask.prompt);
  const state = await guides.state('t1');
  assert.deepEqual([state.guide?.stops, state.guide?.agent, state.guide?.writtenAt, state.stale, state.error], [[STOP], 'claude', 5_000, false, null]);
  // Told when it began and when it ended.
  assert.deepEqual(told, ['t1', 't1']);
});

test('a guide is stale once the changes move on; the host’s refusal is said as it is, and with no one to ask none is written', async () => {
  const { guides, change } = rig();
  guides.write('t1');
  await settle(guides, 't1');
  change('diff --git a/src/auth/callback.ts b/src/auth/callback.ts\n@@ -10,2 +10,4 @@\n a\n+b\n+c\n c\n');
  assert.equal((await guides.state('t1')).stale, true);

  const failing = rig(() => new Error('T3 Code is off: turn it on above. Mozel’s own AI for its helpers is set in Settings › Agents'));
  failing.guides.write('t1');
  await settle(failing.guides, 't1');
  assert.deepEqual([(await failing.guides.state('t1')).error, (await failing.guides.state('t1')).guide], ['T3 Code is off: turn it on above. Mozel’s own AI for its helpers is set in Settings › Agents', null]);

  const shapeless = rig(() => ({ stops: [{ title: 'only a title' }] }));
  shapeless.guides.write('t1');
  await settle(shapeless.guides, 't1');
  assert.match((await shapeless.guides.state('t1')).error!, /^The guide does not have its shape: \$\.stops\[0\]: "summary" is missing/);

  const none = rig(undefined, false);
  assert.equal((await none.guides.state('t1')).can, false);
  none.guides.write('t1');
  await settle(none.guides, 't1');
  assert.equal((await none.guides.state('t1')).error, 'Nothing can be asked about the task’s changes.');
  assert.equal(none.asks.length, 0);
});

test('a kept guide is read back only whole', () => {
  const kept = { taskId: 't1', key: 'k', writtenAt: 1, agent: 'claude', stops: [STOP] };
  assert.deepEqual(guideFromRecord(kept)?.stops, [STOP]);
  assert.equal(guideFromRecord({ ...kept, agent: 'acp' }), null);
  assert.equal(guideFromRecord({ ...kept, stops: [{ title: 'x' }] }), null);
});

test('a file Git does not track is named in the guide’s diff as the list of changes names it (an absolute path otherwise)', () => {
  const untracked = 'diff --git a/private/var/x/work/notes.txt b/private/var/x/work/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/private/var/x/work/notes.txt\n@@ -0,0 +1 @@\n+a new file\n';
  assert.equal(namedAsListed(untracked, 'notes.txt'), 'diff --git a/notes.txt b/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1 @@\n+a new file\n');
  const tracked = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(namedAsListed(tracked, 'src/a.ts'), tracked);
});
