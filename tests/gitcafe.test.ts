// GitCafe with the user's token (main/gitcafe.ts, shared/gitcafe.ts; docs/decisions/0009-the-remaining-gaps.md): its
// remotes, what its API answers, read as data, and how each call is asked: every change fenced on the version GitCafe
// last showed. The answers are made from T3 Code's schemas of them, not recorded from git.cafe: they show that Mozel
// speaks them, no more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitCafeLines, gitCafePullRequestFrom, gitCafeRepository, gitCafeReviewComments, gitCafeWays, isGitCafeRemote } from '../src/shared/gitcafe.ts';
import { GitCafeRequests } from '../src/main/gitcafe.ts';
import type { HostCall } from '../src/main/host-fetch.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const WHERE = { host: 'git.cafe' as const, repo: 'acme/web' };
const PULL = { id: 'p1', number: 4, title: 'Keep the query string', state: 'open', draft: true, sourceBranch: 'mozel/keep-0a1b2c', targetBranch: 'main', headOid: HEAD, version: 3, mergeRoute: 'native', observedBaseOid: null, author: { kind: 'local', actorId: 'u1', handle: 'ana', displayName: null, avatarUrl: null } };

test('a remote on git.cafe is read for its repository; any other host is not GitCafe’s', () => {
  for (const url of ['git@git.cafe:acme/web.git', 'https://git.cafe/acme/web.git', 'ssh://git@staging.git.cafe/acme/web']) assert.equal(isGitCafeRemote(url), true, url);
  assert.deepEqual(gitCafeRepository('git@git.cafe:acme/web.git'), WHERE);
  assert.deepEqual(gitCafeRepository('https://staging.git.cafe/acme/web'), { host: 'staging.git.cafe', repo: 'acme/web' });
  for (const url of ['git@github.com:acme/web.git', 'https://git.cafe.example.com/acme/web', 'https://git.cafe/acme']) assert.equal(isGitCafeRemote(url), false, url);
});

test('what the API answers is read into Mozel’s shapes: each reviewer’s last verdict, the checks as GitCafe counts them, its conflicts', () => {
  const status = { merge: { conflicts: 'none', fastForward: null, strategies: ['merge', 'squash', 'rebase'], blockers: [{ blockedStrategies: ['rebase'] }] }, checks: { pending: 1, failing: 1, total: 5 } };
  const reviews = {
    items: [
      { id: 'r1', author: { kind: 'local', handle: 'bo' }, verdict: 'request_changes', body: 'Keep the hash too.', dismissedAt: null },
      { id: 'r2', author: { kind: 'local', handle: 'bo' }, verdict: 'approve', body: '', dismissedAt: null },
      { id: 'r3', author: { kind: 'github', login: 'cy' }, verdict: 'comment', body: 'Nice.', dismissedAt: null },
      { id: 'r4', author: { kind: 'local', handle: 'di' }, verdict: 'request_changes', body: 'old', dismissedAt: '2026-11-01T00:00:00Z' },
      { id: 'r5', author: { kind: 'unavailable', actorId: 'x' }, verdict: 'approve', body: '', dismissedAt: null },
    ],
    next: null,
  };
  assert.deepEqual(gitCafePullRequestFrom(PULL, WHERE, status, reviews), {
    number: 4,
    url: 'https://git.cafe/acme/web/pull/4',
    title: 'Keep the query string',
    state: 'open',
    draft: true,
    review: 'approved',
    checks: { passed: 3, failed: 1, running: 1 },
    mergeable: true,
    reviews: [
      { author: 'bo', state: 'changes', body: 'Keep the hash too.' },
      { author: 'bo', state: 'approved', body: '' },
      { author: 'cy', state: 'commented', body: 'Nice.' },
    ],
    failing: [],
  });
  assert.equal(gitCafePullRequestFrom(PULL, WHERE, { merge: { conflicts: 'conflicting' } })?.mergeable, false);
  assert.equal(gitCafePullRequestFrom(PULL, WHERE, { merge: { conflicts: 'pending' } })?.mergeable, null);
  assert.equal(gitCafePullRequestFrom({ ...PULL, state: 'merged' }, WHERE)?.state, 'merged');
  assert.deepEqual(gitCafeWays(status), ['merge', 'squash']);
  assert.deepEqual(gitCafeWays(null), ['merge', 'squash', 'rebase']);
  assert.deepEqual(gitCafeLines({ items: [PULL, { number: 0 }], next: null }, WHERE), [{ number: 4, title: 'Keep the query string', state: 'open', draft: true, head: 'mozel/keep-0a1b2c', base: 'main', url: 'https://git.cafe/acme/web/pull/4' }]);
  assert.deepEqual(gitCafeReviewComments({ items: [{ author: { kind: 'local', handle: 'bo' }, body: 'Why?', path: 'src/a.ts', line: 9 }, { author: { kind: 'local', handle: 'bo' }, body: 'top', path: null, line: null }] }), [{ author: 'bo', path: 'src/a.ts', line: 9, body: 'Why?' }]);
});

function rig(key: { key: string } | null = { key: 'cafe_0123456789' }) {
  const calls: HostCall[] = [];
  const answers = new Map<string, { status: number; body: unknown }>();
  const gitcafe = new GitCafeRequests({
    key: () => key,
    origin: () => Promise.resolve('git@git.cafe:acme/web.git'),
    send: (call) => {
      calls.push(call);
      const route = `${call.method} ${call.url.replace('https://git.cafe/api', '').split('?')[0]}`;
      const answer = answers.get(route) ?? { status: 404, body: { title: 'Not Found' } };
      return Promise.resolve({ status: answer.status, text: JSON.stringify(answer.body) });
    },
  });
  return { gitcafe, calls, answers };
}

test('a pull request is opened as a draft, made ready and landed, each change fenced on the version it read', async () => {
  const { gitcafe, calls, answers } = rig();
  const repo = '/repos/acme/web';
  answers.set(`GET ${repo}`, { status: 200, body: { id: 'repo-9' } });
  answers.set(`POST ${repo}/pulls`, { status: 201, body: { number: 4 } });
  answers.set(`GET ${repo}/pulls`, { status: 200, body: { items: [PULL], next: null } });
  answers.set(`GET ${repo}/pulls/4`, { status: 200, body: PULL });
  answers.set(`GET ${repo}/pulls/4/status`, { status: 200, body: { merge: { conflicts: 'none', strategies: ['merge'] }, checks: { pending: 0, failing: 0, total: 0 } } });
  answers.set(`GET ${repo}/pulls/4/reviews`, { status: 200, body: { items: [], next: null } });
  answers.set(`POST ${repo}/pulls/4/draft`, { status: 200, body: PULL });
  answers.set(`POST ${repo}/pulls/4/ready`, { status: 200, body: PULL });
  answers.set(`GET ${repo}/commit`, { status: 200, body: { oid: BASE } });
  answers.set(`POST ${repo}/pulls/4/merge`, { status: 202, body: { id: 'm1', state: 'accepted' } });
  const made = await gitcafe.create('/work/web', { title: 'Keep the query string', body: 'Why', base: 'main', branch: 'mozel/keep-0a1b2c', draft: true });
  assert.equal(made.ok && made.pr?.number, 4);
  assert.equal(calls[0]!.headers['Authorization'], 'Bearer cafe_0123456789');
  assert.deepEqual(JSON.parse(calls.find((call) => call.method === 'POST' && call.url.endsWith('/pulls'))!.body!), { repo: 'repo-9', source: 'mozel/keep-0a1b2c', target: 'main', title: 'Keep the query string', description: 'Why' });
  assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith('/draft'))!.body!), { expectedVersion: 3 });
  calls.length = 0;
  await gitcafe.ready('/work/web', 'mozel/keep-0a1b2c');
  assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith('/ready'))!.body!), { expectedVersion: 3 });
  // The branch is asked for by name, as a list in JSON.
  assert.match(decodeURIComponent(calls[0]!.url), /sourceBranches=\["mozel\/keep-0a1b2c"\]/);
  calls.length = 0;
  const landed = await gitcafe.land('/work/web', 'mozel/keep-0a1b2c', 'squash');
  assert.equal(landed.ok, true);
  assert.match(decodeURIComponent(calls.find((call) => call.url.includes('/commit?'))!.url), /ref=refs\/heads\/main$/);
  const merge = JSON.parse(calls.find((call) => call.url.endsWith('/merge'))!.body!) as Record<string, unknown>;
  assert.deepEqual({ ...merge, requestId: typeof merge['requestId'] }, { requestId: 'string', expectedVersion: 3, headOid: HEAD, baseOid: BASE, strategy: 'squash' });
  assert.ok(calls.every((call) => call.url.startsWith('https://git.cafe/api/')));
});

test('what goes wrong is said: no token, a refusal, a merge GitCafe would not do, a base it cannot change here', async () => {
  const none = rig(null);
  const nothing = await none.gitcafe.list('/work/web');
  assert.deepEqual(nothing, { ok: false, message: 'GitCafe needs a token: enter it in Settings › Agents' });
  const refused = rig();
  refused.answers.set('GET /repos/acme/web/pulls', { status: 401, body: { title: 'Unauthorized' } });
  const said = await refused.gitcafe.list('/work/web');
  assert.match(said.ok ? '' : said.message, /^GitCafe refused the token/);
  const failed = rig();
  failed.answers.set('GET /repos/acme/web/pulls', { status: 200, body: { items: [PULL], next: null } });
  failed.answers.set('GET /repos/acme/web/pulls/4', { status: 200, body: PULL });
  failed.answers.set('GET /repos/acme/web/commit', { status: 200, body: { oid: BASE } });
  failed.answers.set('POST /repos/acme/web/pulls/4/merge', { status: 200, body: { id: 'm1', state: 'failed', reason: 'Checks have not passed' } });
  assert.deepEqual(await failed.gitcafe.land('/work/web', 'mozel/keep-0a1b2c'), { ok: false, message: 'GitCafe could not merge it: Checks have not passed' });
  const problem = rig();
  problem.answers.set('GET /repos/acme/web/pulls', { status: 422, body: { title: 'Unprocessable', detail: 'sourceBranches must be a JSON list' } });
  assert.deepEqual(await problem.gitcafe.list('/work/web'), { ok: false, message: 'GitCafe: sourceBranches must be a JSON list' });
});

test('a pull request pointed at another base, fenced on its version; a rule reads the open issues with a label', async () => {
  const { gitcafe, calls, answers } = rig();
  const repo = '/repos/acme/web';
  answers.set(`GET ${repo}/pulls`, { status: 200, body: { items: [PULL], next: null } });
  answers.set(`GET ${repo}/pulls/4`, { status: 200, body: PULL });
  answers.set(`PATCH ${repo}/pulls/4`, { status: 200, body: { ...PULL, targetBranch: 'release' } });
  assert.deepEqual(await gitcafe.retarget('/work/web', 'mozel/keep-0a1b2c', '-delete'), { ok: false, message: 'Not a branch name' });
  const moved = await gitcafe.retarget('/work/web', 'mozel/keep-0a1b2c', 'release');
  assert.equal(moved.ok, true);
  // The PATCH of GitCafe's OpenAPI document: the new target, fenced on the version the pull request was read at.
  assert.deepEqual(JSON.parse(calls.find((call) => call.method === 'PATCH')!.body!), { expectedVersion: 3, targetBranch: 'release' });
  answers.set(`GET ${repo}/issues/`, { status: 200, body: { items: [{ number: 12, title: 'Crash on start', description: 'Steps…', labels: [{ id: 'l1', name: 'agent', color: '#f00' }] }, { number: 'x' }], next: null, total: 1 } });
  calls.length = 0;
  assert.deepEqual(await gitcafe.issues('/work/web', 'agent'), { ok: true, list: [{ number: 12, title: 'Crash on start', body: 'Steps…', url: 'https://git.cafe/acme/web/issues/12', branch: null }] });
  assert.equal(calls[0]!.url, 'https://git.cafe/api/repos/acme/web/issues/?label=agent&limit=30');
  assert.deepEqual(await gitcafe.issues('/work/web', 'agent', 'pull'), { ok: false, message: 'A rule reads GitCafe’s issues; its pull requests by label are not built yet' });
});

test('a project on GitCafe is spoken to with its token', async () => {
  const stub = (name: string): HostRequests => ({ list: () => Promise.resolve({ ok: false, message: name }) }) as unknown as HostRequests;
  const hosts = new Hosts({ github: stub('github'), gitlab: stub('gitlab'), gitcafe: stub('gitcafe'), origin: () => Promise.resolve('git@git.cafe:acme/web.git') });
  assert.equal(await hosts.which('/x'), 'gitcafe');
  assert.deepEqual(await hosts.list('/x'), { ok: false, message: 'gitcafe' });
});
