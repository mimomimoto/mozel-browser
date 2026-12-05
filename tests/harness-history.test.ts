// Agent setup's history (stage 3; main/harness-history.ts, shared/harness-history.ts): a repository made here with
// three commits of the harness (a file added, changed, removed) and one that touches nothing of it; the versions read
// from git with their files, the files there then, the tokens then and who made each where it can be told; the picture
// at a version: parts not there yet absent, removed ones as ghosts, what the version touched marked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readHarness } from '../src/main/harness.ts';
import { readHistory } from '../src/main/harness-history.ts';
import { bandSpan, commitsGit, compareWithNow, countedAs, harnessPathspecs, logFrom, partOfFile, partsAt, periodOf, threadsIn, whoOf, type HarnessHistory } from '../src/shared/harness-history.ts';
import { placeOf } from '../src/shared/harness-place.ts';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const T = (n: number): number => Date.UTC(2026, 10, n, 12);

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function repo(): { home: string; proj: string; git: (at: number, ...args: string[]) => void } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-history-')));
  const home = path.join(base, 'home');
  const proj = path.join(base, 'proj');
  mkdirSync(proj, { recursive: true });
  const git = (at: number, ...args: string[]): void => {
    const when = new Date(at).toISOString();
    execFileSync('git', args, { cwd: proj, env: { ...GIT_ENV, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }, stdio: 'ignore' });
  };
  git(T(1), 'init', '--quiet', '-b', 'main');
  git(T(1), 'config', 'user.email', 't@example.invalid');
  git(T(1), 'config', 'user.name', 'T');
  return { home, proj, git };
}

test('the commits that touched the harness: their files, the files there then, the tokens then, who made each where it can be told', async () => {
  const { home, proj, git } = repo();
  write(path.join(proj, 'CLAUDE.md'), '# Build\n- Typecheck.\n');
  write(path.join(proj, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: A demo skill.\n---\n- Step.\n');
  git(T(1), 'add', '-A');
  git(T(1), 'commit', '--quiet', '-m', 'Add the harness');
  write(path.join(proj, 'README.md'), '# Not the harness\n');
  git(T(2), 'add', '-A');
  git(T(2), 'commit', '--quiet', '-m', 'Add a readme');
  write(path.join(proj, 'CLAUDE.md'), `# Build\n- Typecheck.\n- ${'Run the tests before each commit. '.repeat(20)}\n`);
  git(T(3), 'add', '-A');
  git(T(3), 'commit', '--quiet', '-m', 'Say more in CLAUDE.md', '-m', 'Co-authored-by: Claude <noreply@anthropic.com>');
  unlinkSync(path.join(proj, '.claude', 'skills', 'demo', 'SKILL.md'));
  write(path.join(proj, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\n---\n- Never edit.\n');
  git(T(4), 'add', '-A');
  git(T(4), 'commit', '--quiet', '-m', 'Drop the demo skill, add a reviewer');
  // Not committed: a command.
  write(path.join(proj, '.claude', 'commands', 'ship.md'), '- Push.\n');
  const map = await readHarness({ threadId: 't1', driver: 'claude', cwd: proj, home, access: 'Ask first' });
  // An agent of the project ran git commit just as the last one was made (Mozel's record): it was the agent's.
  const history = await readHistory(map, { runs: [{ from: T(4) - 3000, to: T(4) + 400, title: 'Tidy the skills' }] });
  assert.ok(history);
  assert.deepEqual(
    history.versions.map((one) => [one.subject, one.who, one.whyWho, one.files.map((file) => `${file.change} ${file.path}`)]),
    [
      ['Add the harness', 'unknown', '', ['added .claude/skills/demo/SKILL.md', 'added CLAUDE.md']],
      ['Say more in CLAUDE.md', 'agent', 'Co-authored-by: Claude <noreply@anthropic.com>', ['modified CLAUDE.md']],
      ['Drop the demo skill, add a reviewer', 'agent', 'an agent ran git commit in “Tidy the skills”', ['added .claude/agents/reviewer.md', 'deleted .claude/skills/demo/SKILL.md']],
    ],
  );
  assert.deepEqual(history.versions.map((one) => one.present), [['.claude/skills/demo/SKILL.md', 'CLAUDE.md'], ['.claude/skills/demo/SKILL.md', 'CLAUDE.md'], ['.claude/agents/reviewer.md', 'CLAUDE.md']]);
  assert.deepEqual(history.versions.map((one) => one.at), [T(1), T(3), T(4)]);
  assert.deepEqual(history.versions[1]!.files.map((file) => [file.plus, file.minus]), [[1, 0]]);
  // The tokens then: more words in CLAUDE.md, then a skill's head less; now (the last version's files) is the map's own figure.
  const [first, second, third] = history.versions.map((one) => one.tokens);
  assert.ok(second! > first! && third! < second!, `${first} ${second} ${third}`);
  assert.equal(third, history.now.tokens);
  assert.deepEqual(history.now.present, ['.claude/agents/reviewer.md', '.claude/commands/ship.md', 'CLAUDE.md']);
  assert.deepEqual(history.now.changed, ['.claude/commands/ship.md']);
  assert.equal(history.cut, false);
  // At most so many, the newest.
  const two = await readHistory(map, { max: 2 });
  assert.deepEqual([two!.versions.map((one) => one.subject), two!.cut], [['Say more in CLAUDE.md', 'Drop the demo skill, add a reviewer'], true]);
});

test('no history where there is none: a folder without git, or a repository whose commits never touched the harness', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-history-none-')));
  write(path.join(base, 'plain', 'CLAUDE.md'), '- A rule.\n');
  const plain = await readHarness({ threadId: 't', driver: 'claude', cwd: path.join(base, 'plain'), home: path.join(base, 'home'), access: 'Ask first' });
  assert.equal(await readHistory(plain), null);
  const { home, proj, git } = repo();
  write(path.join(proj, 'README.md'), 'x\n');
  git(T(1), 'add', '-A');
  git(T(1), 'commit', '--quiet', '-m', 'first');
  write(path.join(proj, 'CLAUDE.md'), '- Not committed.\n');
  const map = await readHarness({ threadId: 't', driver: 'claude', cwd: proj, home, access: 'Ask first' });
  assert.equal(await readHistory(map), null);
});

test('the picture at a version: parts not there yet absent, parts gone since as ghosts, what the version touched marked', async () => {
  const { home, proj, git } = repo();
  write(path.join(proj, 'CLAUDE.md'), '- One.\n');
  write(path.join(proj, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\n');
  git(T(1), 'add', '-A');
  git(T(1), 'commit', '--quiet', '-m', 'one');
  write(path.join(proj, 'CLAUDE.md'), '- One.\n- Two.\n');
  git(T(2), 'add', '-A');
  git(T(2), 'commit', '--quiet', '-m', 'two');
  unlinkSync(path.join(proj, '.claude', 'skills', 'demo', 'SKILL.md'));
  write(path.join(proj, '.claude', 'agents', 'reviewer.md'), '- Review.\n');
  git(T(3), 'add', '-A');
  git(T(3), 'commit', '--quiet', '-m', 'three');
  const map = await readHarness({ threadId: 't', driver: 'claude', cwd: proj, home, access: 'Ask first' });
  const history = (await readHistory(map))!;
  const view = placeOf(map);
  const first = partsAt(view, history, 0);
  // The reviewer was not there yet; the demo skill was, and is gone now: a ghost in its cluster.
  assert.deepEqual(first.view.agents, []);
  assert.deepEqual(first.ghosts, [{ id: 'ghost:.claude/skills/demo/SKILL.md', label: 'demo', cat: 'skills', path: '.claude/skills/demo/SKILL.md' }]);
  assert.deepEqual([...first.added], [path.join(proj, 'CLAUDE.md')]);
  assert.equal(first.view.tokens, history.versions[0]!.tokens);
  // What a file of the project weighed then is not read part by part: no figure on its pebble or its cluster.
  assert.deepEqual(first.view.clusters.map((one) => [one.id, one.tokens, one.parts.map((part) => part.tokens)]), [['context', null, [null]], ['permissions', null, [null]]]);
  const second = partsAt(view, history, 1);
  assert.deepEqual([...second.changed], [path.join(proj, 'CLAUDE.md')]);
  const third = partsAt(view, history, 2);
  assert.deepEqual([third.ghosts, [...third.added]], [[], [`agent:${path.join(proj, '.claude', 'agents', 'reviewer.md')}`]]);
  // The period each version held, and the sessions that began in it.
  assert.deepEqual(periodOf(history, 1, T(9)), { from: T(2), to: T(3) });
  assert.deepEqual(periodOf(history, 2, T(9)), { from: T(3), to: T(9) });
  const facts = (id: string, first: number) => ({ id, title: id, driver: 'claude' as const, first, last: first, turns: [], uses: [], denied: [], context: null });
  assert.deepEqual(threadsIn([facts('a', T(2) + 5), facts('b', T(3)), facts('c', T(1))], T(2), T(3)).map((one) => one.id), ['a']);
});

test('the pieces: the paths asked of git, what counts at start, a log read, who made a commit, a command that commits', () => {
  assert.deepEqual(harnessPathspecs('claude', '', ['', 'web']), ['CLAUDE.md', 'CLAUDE.local.md', '.claude', 'web/CLAUDE.md', 'web/CLAUDE.local.md', 'web/.claude', '.mcp.json']);
  assert.deepEqual(harnessPathspecs('codex', '', ['']), ['AGENTS.md', 'AGENTS.override.md', '.agents/skills', '.codex']);
  assert.deepEqual(harnessPathspecs('acp', 'other', ['']), []);
  assert.deepEqual(['CLAUDE.md', 'web/CLAUDE.md', '.claude/rules/a.md', '.claude/skills/x/SKILL.md', '.claude/settings.json', '.claude/agents/r.md'].map((file) => countedAs('claude', file)), ['text', 'text', 'text', 'head', null, null]);
  assert.deepEqual([partOfFile('.claude/commands/ship.md'), partOfFile('web/CLAUDE.md'), partOfFile('.claude/settings.json')], [{ cat: 'commands', label: '/ship' }, { cat: 'context', label: 'web/CLAUDE.md' }, null]);
  const hash = 'a'.repeat(40);
  const logged = logFrom(`\x1e${hash}\x1f1700000000\x1fT\x1fAdd things\x1fClaude <noreply@anthropic.com>\x1dSomeone <s@example.invalid>\n\n3\t0\tCLAUDE.md\n-\t-\tpic.png\n0\t4\told.md\n create mode 100644 CLAUDE.md\n delete mode 100644 old.md\n`);
  assert.deepEqual(logged, [{ commit: hash, at: 1_700_000_000_000, author: 'T', subject: 'Add things', trailers: ['Claude <noreply@anthropic.com>', 'Someone <s@example.invalid>'], files: [{ path: 'CLAUDE.md', change: 'added', plus: 3, minus: 0 }, { path: 'pic.png', change: 'modified', plus: null, minus: null }, { path: 'old.md', change: 'deleted', plus: 0, minus: 4 }] }]);
  // Never guessed: a person's trailer or a commit at another time says nothing.
  assert.deepEqual(whoOf(['Someone <s@example.invalid>'], 5000, [{ from: 9000, to: 9500, title: 'x' }]), { who: 'unknown', why: '' });
  assert.equal(whoOf([], 9000, [{ from: 9100, to: 9500, title: 'x' }]).who, 'agent');
  assert.deepEqual(['git commit -m "x"', 'npm test && git commit -am x', 'git -C web commit -m x', 'git status', 'echo git commit', 'git log --grep commit'].map(commitsGit), [true, true, true, false, false, false]);
});

test('a version compared with now: tokens, sessions in each period, uses per session; a verdict only with four sessions in each', () => {
  const version = (at: number, tokens: number) => ({ commit: String(at).padEnd(40, '0'), short: '', at, subject: '', author: '', who: 'unknown' as const, whyWho: '', files: [], present: [], tokens });
  const history: HarnessHistory = { root: '/p', versions: [version(T(1), 900), version(T(5), 600)], now: { present: [], changed: [], tokens: 600 }, cut: false };
  const session = (id: string, at: number, input: number, uses: Array<'skill' | 'mcp'>) => ({ id, title: id, driver: 'claude' as const, first: at, last: at, turns: [{ at, input, output: 10, cached: 0 }], uses: uses.map((kind) => ({ kind, name: 'x', at })), denied: [], context: null });
  const before = [1, 2, 3, 4].map((n) => session(`b${n}`, T(1) + n * 1000, 1000, ['skill', 'skill']));
  const after = [1, 2, 3].map((n) => session(`a${n}`, T(5) + n * 1000, 700, ['mcp']));
  const few = compareWithNow(history, 0, [...before, ...after], T(9));
  assert.deepEqual([few.tokens, few.sessions, few.input, few.verdict], [{ then: 900, now: 600 }, { then: 4, now: 3 }, { then: 1000, now: 700 }, 'few']);
  assert.deepEqual(few.perSession, [{ verb: 'loaded', then: 2, now: 0 }, { verb: 'called', then: 0, now: 1 }]);
  const enough = compareWithNow(history, 0, [...before, ...after, session('a4', T(6), 650, [])], T(9));
  assert.equal(enough.verdict, 'lighter');
  // The newest version against now: now has no sessions of its own yet.
  assert.deepEqual(compareWithNow(history, 1, after, T(9)).sessions, { then: 3, now: 0 });
});

test('the band spans at least a day, now at its right end: a history made today does not stand on one spot', () => {
  const DAY = 24 * 60 * 60 * 1000;
  assert.deepEqual(bandSpan(T(20), T(20) + 60_000, []), { start: T(20), end: T(20) + DAY });
  assert.deepEqual(bandSpan(T(1), T(20), [T(5)]), { start: T(1), end: T(20) });
  assert.deepEqual(bandSpan(T(1), T(20), [T(21)]), { start: T(1), end: T(21) });
});
