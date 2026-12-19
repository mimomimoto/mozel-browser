// A project's score: what a turn asked, changed and ran, read from the conversation as it is kept; and the scale of
// time with its quiet stretches folded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, type AgentThread, type AgentTurn, type ToolEntry } from '../src/shared/agent.ts';
import { lightModel, noteworthy, notesFrom, notesPrompt, quietWords, scoreLine, scorePlaces, scoreScale, scoreTies, scoreX, tookWords, turnMatches, type ScoreLine } from '../src/shared/score.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 18, 5, 0, 0);
const at = (minutes: number): number => T0 + minutes * MIN;
const turn = (id: string, from: number, to: number | null, status: AgentTurn['status'], extra: Partial<AgentTurn> = {}): AgentTurn => ({ id, startedAt: at(from), endedAt: to === null ? null : at(to), status, error: null, usage: null, cost: null, before: null, after: null, files: null, anchor: null, ...extra });
const tool = (id: string, turnId: string, kind: ToolEntry['tool'], over: Partial<ToolEntry>): ToolEntry => ({ kind: 'tool', id, turn: turnId, name: kind, tool: kind, title: '', detail: '', status: 'done', output: '', diff: '', path: null, exitCode: null, startedAt: at(0), endedAt: at(0), parent: null, ...over });

function conversation(): AgentThread {
  const thread = newThread({ id: 't', presetId: 'claude', driver: 'claude', cwd: '/work', title: 'Fix the login redirect', access: 'supervised' }, at(0));
  thread.turns = [
    turn('a', 5, 13, 'completed', { usage: { input: 5000, output: 1200, cached: 0 }, anchor: 'x1' }),
    turn('b', 18, 26, 'completed', { usage: { input: 8000, output: 1400, cached: 300 }, before: 'ref-a', after: 'ref-b' }),
    turn('c', 200, null, 'running'),
  ];
  thread.entries = [
    { kind: 'user', id: 'u1', turn: 'a', text: 'After logging in, everyone lands on the home page.\n\nFind out why, and change nothing yet.', images: [], at: at(5) },
    tool('r1', 'a', 'read', { title: 'redirect.ts', path: '/work/src/auth/redirect.ts' }),
    { kind: 'text', id: 'x1', turn: 'a', text: 'Found it: `redirectAfterLogin` ignores where you came from.', streaming: false, parent: null },
    { kind: 'user', id: 'u2', turn: 'b', text: 'Keep the page the user came from, not the home page.', images: [], at: at(18) },
    tool('e1', 'b', 'edit', { title: 'redirect.ts', path: '/work/src/auth/redirect.ts', diff: '@@ -1,2 +1,3 @@\n-old\n+new\n+more\n same' }),
    tool('e2', 'b', 'edit', { title: 'redirect.ts', path: '/work/src/auth/redirect.ts', diff: '@@ -9 +9 @@\n-a\n+b' }),
    // An edit that was refused changed nothing.
    tool('e3', 'b', 'edit', { title: 'session.ts', path: '/work/src/auth/session.ts', diff: '+one', status: 'denied' }),
    tool('c1', 'b', 'command', { title: 'npm test', detail: 'npm test -- --grep redirect', exitCode: 1, endedAt: at(24) }),
    tool('c2', 'b', 'command', { title: 'npm test', detail: 'npm test', exitCode: 0, endedAt: at(25.5) }),
    // Words said into a turn that runs are not its heading, and a helper's words are not the agent's.
    { kind: 'user', id: 'u2b', turn: 'b', text: 'and keep the tests', images: [], at: at(22) },
    { kind: 'text', id: 'x2s', turn: 'b', text: 'inside a helper', streaming: false, parent: 'sub1' },
    { kind: 'text', id: 'x2', turn: 'b', text: 'It reads `returnTo` from the session now.', streaming: false, parent: null },
    { kind: 'user', id: 'u3', turn: 'c', text: 'Never redirect to another origin.', images: [], at: at(200), origin: 'goal' },
    tool('c3', 'c', 'command', { title: 'npm test', status: 'running', endedAt: null, startedAt: at(201) }),
    tool('c4', 'c', 'command', { title: 'rm -r build', status: 'denied', endedAt: at(201) }),
  ];
  thread.requests = [{ id: 'q', kind: 'permission', entry: null, tool: 'command', name: 'Bash', title: 'npm test', detail: 'npm test', diff: '', choices: [], at: at(202) }];
  thread.queue = [{ id: 'm', text: 'Then update the README, and say what changed in two lines for the release notes', images: [] }];
  return thread;
}

test('a turn of the score: its heading from what was asked, the agent’s own last words, the files it changed and what it ran', () => {
  const line = scoreLine(conversation());
  assert.equal(line.threadId, 't');
  assert.equal(line.title, 'Fix the login redirect');
  assert.deepEqual(line.turns.map((one) => one.id), ['a', 'b', 'c']);
  const [a, b, c] = line.turns;
  assert.equal(a!.title, 'After logging in, everyone lands on…');
  assert.equal(a!.you, 'After logging in, everyone lands on the home page. Find out why, and change nothing yet.');
  assert.equal(a!.said, 'Found it: `redirectAfterLogin` ignores where you came from.');
  // It read, and changed nothing.
  assert.deepEqual(a!.files, []);
  assert.deepEqual(a!.runs, []);
  assert.equal(a!.tokens, 6200);
  // No checkpoint was made before it: its files cannot go back.
  assert.equal(a!.checkpoint, false);
  assert.equal(a!.note, null);
  // Two edits of one file are one file; the refused edit is none.
  assert.deepEqual(b!.files, [{ path: '/work/src/auth/redirect.ts', added: 3, removed: 2 }]);
  // What was run, in order, each with how it ended and when.
  assert.deepEqual(b!.runs, [
    { command: 'npm test -- --grep redirect', ok: false, at: at(24), says: 'exit 1' },
    { command: 'npm test', ok: true, at: at(25.5), says: '' },
  ]);
  assert.equal(b!.title, 'Keep the page the user came from, not…');
  assert.equal(b!.said, 'It reads `returnTo` from the session now.');
  assert.equal(b!.tokens, 9400);
  assert.equal(b!.checkpoint, true);
  // The turn that runs: no end, no words yet; the command still running is not counted, the refused one is.
  assert.equal(c!.endedAt, null);
  assert.equal(c!.status, 'running');
  assert.equal(c!.origin, 'goal');
  assert.equal(c!.said, '');
  assert.deepEqual(c!.runs, [{ command: 'rm -r build', ok: false, at: at(201), says: 'not allowed' }]);
  assert.equal(c!.tokens, null);
  assert.equal(c!.checkpoint, false);
  assert.equal(line.waitsSince, at(202));
  assert.deepEqual(line.queued, ['Then update the README, and say what…']);
  assert.deepEqual(line.asides, []);
});

test('a conversation with no turn yet is an empty line', () => {
  const line = scoreLine(newThread({ id: 'n', presetId: 'codex', driver: 'codex', cwd: '/work', title: 'New', access: 'supervised' }, at(0)));
  assert.deepEqual(line.turns, []);
  assert.equal(line.waitsSince, null);
  assert.deepEqual(line.queued, []);
});

test('the scale of time folds a long quiet, runs at one pace inside a stretch, and always reaches past now', () => {
  const line = scoreLine(conversation());
  const now = at(203);
  const scale = scoreScale([line], now, 8);
  // Two stretches: the morning's two turns (a little room on both sides), and the one around now.
  assert.deepEqual(scale.spans, [
    { from: at(1), to: at(30), x: 0, quietBefore: 0 },
    { from: at(193), to: at(209), x: 260, quietBefore: 163 * MIN },
  ]);
  assert.equal(scale.width, 388);
  // Inside a stretch a minute is eight pixels: a length is a time.
  assert.equal(scoreX(scale, at(5)), 32);
  assert.equal(scoreX(scale, at(13)), 96);
  assert.equal(scoreX(scale, at(26)) - scoreX(scale, at(18)), 64);
  assert.equal(scoreX(scale, at(200)), 316);
  assert.equal(scoreX(scale, now), 340);
  // A time inside the fold stands at its middle; before the first stretch at its start, after the last at its end.
  assert.equal(scoreX(scale, at(100)), 246);
  assert.equal(scoreX(scale, at(0)), 0);
  assert.equal(scoreX(scale, at(400)), 388);
  // Two turns twenty minutes apart or less stay in one stretch.
  const near = scoreScale([{ ...line, waitsSince: null, turns: [line.turns[0]!, { ...line.turns[1]!, startedAt: at(40), endedAt: at(44) }] }], at(60), 8);
  assert.equal(near.spans.length, 1);
  // A project three minutes old begins at its first turn (with the room before a turn), not ten minutes before now, and
  // reaches only a little past now: it grows from the left.
  const young = scoreScale([{ ...line, waitsSince: null, turns: [{ ...line.turns[0]!, startedAt: at(200), endedAt: at(202) }] }], now, 8);
  assert.deepEqual(young.spans, [{ from: at(196), to: at(209), x: 0, quietBefore: 0 }]);
  assert.equal(scoreX(young, at(200)), 32);
  assert.equal(young.width, 104);
  // Nothing at all: the scale still has a stretch around now, with as little before it as before a turn.
  const empty = scoreScale([], now, 8);
  assert.deepEqual(empty.spans, [{ from: at(199), to: at(209), x: 0, quietBefore: 0 }]);
  assert.equal(empty.width, 80);
});

test('the words for a quiet stretch and for how long something took', () => {
  assert.equal(quietWords(25 * MIN), '25m quiet');
  assert.equal(quietWords(60 * MIN), '1h quiet');
  assert.equal(quietWords(260 * MIN), '4h 20m quiet');
  assert.equal(quietWords(47 * 60 * MIN), '47h quiet');
  assert.equal(quietWords(49 * 60 * MIN), '2d quiet');
  assert.equal(tookWords(0), '0s');
  assert.equal(tookWords(9000), '9s');
  assert.equal(tookWords(59_400), '59s');
  assert.equal(tookWords(61_000), '1m');
  assert.equal(tookWords(12 * MIN), '12m');
  assert.equal(tookWords(60 * MIN), '1h');
  assert.equal(tookWords(65 * MIN), '1h 5m');
});

test('what a light model is asked of turns: their records as the card holds them, and nothing else', () => {
  const line = scoreLine(conversation());
  // The turn that still runs has nothing to say of yet.
  assert.deepEqual(line.turns.map(noteworthy), [true, true, false]);
  const prompt = notesPrompt(line.turns.slice(0, 2));
  assert.match(prompt, /^Below are turns of a conversation between a person and a coding agent/);
  assert.match(prompt, /=== turn a\nended: completed\nthe user asked: After logging in, everyone lands on the home page\. Find out why, and change nothing yet\.\nthe agent said last: Found it: `redirectAfterLogin` ignores where you came from\.\nfiles changed: none\ncommands run: none/);
  assert.match(prompt, /=== turn b\n[\s\S]*files changed:\n {2}- \/work\/src\/auth\/redirect\.ts \(\+3 −2\)\ncommands run:\n {2}- npm test -- --grep redirect: exit 1\n {2}- npm test: went well/);
  // Nothing of a turn that was not asked about.
  assert.equal(prompt.includes('=== turn c'), false);
});

test('the answer of a light model: only the turns that were asked about, each cut to its room', () => {
  const asked = new Set(['a', 'b']);
  const notes = notesFrom({ turns: [{ id: 'a', title: 'Find the redirect bug.', did: 'It read the code and found the cause.' }, { id: 'zzz', title: 'Not asked', did: 'x' }, { id: 'b', title: '', did: 'no heading' }, { id: 'a', title: 'Twice', did: 'again' }, 'junk'] }, asked);
  assert.ok(typeof notes !== 'string');
  assert.deepEqual([...notes], [['a', { title: 'Find the redirect bug', did: 'It read the code and found the cause.' }]]);
  const long = notesFrom({ turns: [{ id: 'b', title: 'T'.repeat(200), did: `${'word '.repeat(100)}end` }] }, asked);
  assert.ok(typeof long !== 'string');
  assert.ok(long.get('b')!.title.length <= 60 && long.get('b')!.did.length <= 240);
  assert.equal(notesFrom({ turns: [] }, asked), 'The agent summarised none of the turns it was asked about.');
  assert.equal(notesFrom('no', asked), 'The agent gave no summaries in their shape.');
  assert.equal(notesFrom({ turns: 'no' }, asked), 'The agent gave no summaries in their shape.');
});

test('the lightest model an agent lists is found by its name, as a word of its own', () => {
  const model = (id: string, name = id) => ({ id, name });
  assert.equal(lightModel([model('opus', 'Opus 5.5'), model('sonnet', 'Sonnet 5.5'), model('haiku', 'Haiku 5.5')]), 'haiku');
  assert.equal(lightModel([model('gpt-5.1-codex'), model('gpt-5.1-codex-mini'), model('gpt-5-nano')]), 'gpt-5.1-codex-mini');
  // "mini" is not the end of "Gemini".
  assert.equal(lightModel([model('gemini-2.5-pro', 'Gemini 2.5 Pro')]), null);
  assert.equal(lightModel([model('gemini-2.5-pro'), model('gemini-2.5-flash'), model('gemini-2.5-flash-lite')]), 'gemini-2.5-flash-lite');
  assert.equal(lightModel([model('x1', 'Fast (Mini)')]), 'x1');
  assert.equal(lightModel([]), null);
});

test('a turn Mozel began is headed by what it was for, not by the words Mozel sent', () => {
  const thread = conversation();
  assert.equal(scoreLine(thread).turns[2]!.title, 'On towards the goal');
  thread.entries = thread.entries.map((entry) => (entry.kind === 'user' && entry.id === 'u3' ? { ...entry, origin: 'compact' as const } : entry));
  assert.equal(scoreLine(thread).turns[2]!.title, 'Made shorter');
});

test('two conversations that changed the same file are tied, the later turn to the last one before it', () => {
  const base = scoreLine(conversation());
  const file = (path: string) => ({ path, added: 1, removed: 0 });
  const line = (threadId: string, cwd: string, turns: Array<[string, number, string[]]>): ScoreLine => ({
    ...base,
    threadId,
    cwd,
    turns: turns.map(([id, from, paths]) => ({ ...base.turns[0]!, id, startedAt: at(from), endedAt: at(from + 5), files: paths.map((path) => file(`${cwd}/${path}`)) })),
  });
  // Two worktrees of one repository: the same file has two paths, and is one file.
  const a = line('a', '/work/atlas', [['a1', 0, ['src/auth.ts', 'README.md']], ['a2', 60, ['src/auth.ts']]]);
  const b = line('b', '/work/atlas-b', [['b1', 30, ['src/auth.ts', 'README.md']], ['b2', 90, ['docs/guide.md']]]);
  const c = line('c', '/work/atlas', [['c1', 3000, ['src/auth.ts']]]);
  assert.deepEqual(scoreTies([a, b, c]), [
    // b1 changed two files a1 had changed; a2 changed again what b1 had changed since.
    { path: 'src/auth.ts', files: 2, from: { threadId: 'a', turnId: 'a1' }, to: { threadId: 'b', turnId: 'b1' } },
    { path: 'src/auth.ts', files: 1, from: { threadId: 'b', turnId: 'b1' }, to: { threadId: 'a', turnId: 'a2' } },
  ]);
  // Two days later is history: c1 is tied to nothing. And one conversation is never tied to itself.
  assert.deepEqual(scoreTies([a]), []);
  // A branch holds the turns it came from: they are its own past, and tie nothing to it. What it did after is its own.
  const branch = line('d', '/work/atlas', [['a1', 0, ['src/auth.ts', 'README.md']], ['d2', 45, ['README.md']]]);
  assert.deepEqual(scoreTies([a, branch]).map((tie) => [tie.from.turnId, tie.to.turnId, tie.path]), []);
  assert.deepEqual(scoreTies([b, branch]).map((tie) => [tie.from.turnId, tie.to.turnId, tie.path]), [['a1', 'b1', 'src/auth.ts'], ['b1', 'd2', 'README.md']]);
});

test('the lens finds a turn by a file, a command or a word, whatever the case', () => {
  const [, b] = scoreLine(conversation()).turns;
  assert.equal(turnMatches(b!, ''), true);
  assert.equal(turnMatches(b!, 'redirect.ts'), true);
  assert.equal(turnMatches(b!, 'NPM TEST'), true);
  assert.equal(turnMatches(b!, 'returnTo'), true);
  assert.equal(turnMatches(b!, 'session.ts'), false);
  assert.equal(turnMatches({ ...b!, note: { title: 'Keep the page', did: 'It added a cookie.', by: 'x' } }, 'cookie'), true);
});

test('no bar of a line lies over another: one is cut short, or gives way to the left, or at the very start to the right', () => {
  // Far apart: as time puts them, each at least six pixels wide.
  assert.deepEqual(scorePlaces([{ from: 10, to: 40 }, { from: 80, to: 81 }]), [{ left: 10, width: 30 }, { left: 80, width: 6 }]);
  // One ends where the next begins: it is cut short by the gap.
  assert.deepEqual(scorePlaces([{ from: 0, to: 100 }, { from: 100, to: 160 }]), [{ left: 0, width: 98 }, { left: 100, width: 60 }]);
  // Two turns a second apart: the newest stays, the one before gives way to the left.
  assert.deepEqual(scorePlaces([{ from: 100, to: 100 }, { from: 101, to: 101 }]), [{ left: 93, width: 6 }, { left: 101, width: 6 }]);
  assert.deepEqual(scorePlaces([{ from: 100, to: 100 }, { from: 100, to: 100 }, { from: 100, to: 100 }]).map((place) => place.left), [84, 92, 100]);
  // At the start of the scale there is no room to the left: they give way to the right.
  assert.deepEqual(scorePlaces([{ from: 0, to: 0 }, { from: 1, to: 1 }]), [{ left: 0, width: 6 }, { left: 8, width: 6 }]);
  assert.deepEqual(scorePlaces([]), []);
});
