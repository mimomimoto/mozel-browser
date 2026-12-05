// Forgejo and Gitea through `tea` (main/forgejo.ts, shared/forgejo.ts; docs/decisions/0009-the-remaining-gaps.md): what
// their API answers, read as data, and how each call is asked of tea. The answers are made from the API's schema (Gitea
// 1.21, Forgejo 7), not recorded from a server: they show that Mozel speaks the schema, no more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftTitle, forgejoIssuesFrom, forgejoLines, forgejoMentionsFrom, forgejoPullRequestFrom, forgejoRepository, forgejoReviewComments, forgejoWays, isForgejoRemote, readyTitle } from '../src/shared/forgejo.ts';
import { ForgejoRequests } from '../src/main/forgejo.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';

const SHA = 'a'.repeat(40);
const PULL = { number: 7, html_url: 'https://codeberg.org/acme/web/pulls/7', title: 'WIP: Keep the query string', state: 'open', merged: false, mergeable: true, head: { ref: 'mozel/keep-0a1b2c', sha: SHA }, base: { ref: 'main' } };

test('a remote on Forgejo or Gitea is known by its server’s name, and its repository read from the address', () => {
  for (const url of ['https://codeberg.org/acme/web.git', 'git@codeberg.org:acme/web.git', 'https://gitea.example.com/acme/web', 'ssh://git@forgejo.lan:2222/acme/web.git']) assert.equal(isForgejoRemote(url), true, url);
  for (const url of ['https://github.com/acme/web.git', 'git@gitlab.com:acme/web.git', 'https://example.com/giteax/web']) assert.equal(isForgejoRemote(url), false, url);
  assert.equal(forgejoRepository('git@codeberg.org:acme/web.git'), 'acme/web');
  assert.equal(forgejoRepository('https://git.example.com/mount/acme/web'), 'acme/web');
  assert.equal(forgejoRepository('https://codeberg.org/acme'), null);
  assert.equal(draftTitle('Keep it'), 'WIP: Keep it');
  assert.equal(draftTitle('[WIP] Keep it'), '[WIP] Keep it');
  assert.equal(readyTitle('WIP: Keep it'), 'Keep it');
});

test('what the API answers is read into Mozel’s shapes: a draft by its title, the last word of each reviewer, the checks of its head', () => {
  const reviews = [
    { id: 1, user: { login: 'ana' }, state: 'REQUEST_CHANGES', body: 'Keep the hash too.' },
    { id: 2, user: { login: 'ana' }, state: 'APPROVED', body: '' },
    { id: 3, user: { login: 'bo' }, state: 'COMMENT', body: 'Nice.' },
    { id: 4, user: { login: 'cy' }, state: 'PENDING', body: 'draft review' },
  ];
  const status = { statuses: [{ context: 'ci/build', status: 'success' }, { context: 'ci/test', status: 'failure', target_url: 'https://ci.example.com/run/9' }, { context: 'ci/lint', status: 'pending' }] };
  assert.deepEqual(forgejoPullRequestFrom(PULL, reviews, status), {
    number: 7,
    url: 'https://codeberg.org/acme/web/pulls/7',
    title: 'WIP: Keep the query string',
    state: 'open',
    draft: true,
    review: 'approved',
    checks: { passed: 1, failed: 1, running: 1 },
    mergeable: true,
    reviews: [
      { author: 'ana', state: 'changes', body: 'Keep the hash too.' },
      { author: 'ana', state: 'approved', body: '' },
      { author: 'bo', state: 'commented', body: 'Nice.' },
    ],
    failing: [{ name: 'ci/test', url: 'https://ci.example.com/run/9' }],
  });
  assert.equal(forgejoPullRequestFrom({ ...PULL, merged: true, state: 'closed' })?.state, 'merged');
  assert.equal(forgejoPullRequestFrom({ ...PULL, draft: true, title: 'Ready title' })?.draft, true);
  assert.equal(forgejoPullRequestFrom({ number: 0 }), null);
  assert.deepEqual(forgejoLines([PULL, { number: 'x' }]), [{ number: 7, title: 'WIP: Keep the query string', state: 'open', draft: true, head: 'mozel/keep-0a1b2c', base: 'main', url: 'https://codeberg.org/acme/web/pulls/7' }]);
  assert.deepEqual(forgejoReviewComments([{ user: { login: 'ana' }, path: 'src/a.ts', position: 12, body: 'Why?' }, { path: '', body: 'x' }]), [{ author: 'ana', path: 'src/a.ts', line: 12, body: 'Why?' }]);
  assert.deepEqual(forgejoWays({ allow_squash_merge: true, allow_merge_commits: true, allow_rebase: false }), ['squash', 'merge']);
  assert.deepEqual(forgejoWays({}), ['squash']);
  assert.deepEqual(forgejoIssuesFrom([{ number: 3, title: 'Do it', body: 'Please', html_url: 'https://codeberg.org/acme/web/issues/3' }], 'issue', 'mozel'), [{ number: 3, title: 'Do it', body: 'Please', url: 'https://codeberg.org/acme/web/issues/3', branch: null }]);
  assert.deepEqual(forgejoIssuesFrom([{ ...PULL, labels: [{ name: 'mozel' }] }, { ...PULL, number: 8, labels: [] }], 'pull', 'mozel').map((issue) => [issue.number, issue.branch]), [[7, 'mozel/keep-0a1b2c']]);
});

/** A tea that answers from a table: its logins, and the API by method and path (HTTP head on stderr, as tea prints with --include). */
function rig(answers: Record<string, { status: number; body: unknown; total?: number }>, logins: unknown = [{ name: 'codeberg', url: 'https://codeberg.org' }]) {
  const calls: Array<{ args: string[]; input: string | null }> = [];
  const forgejo = new ForgejoRequests({
    program: () => Promise.resolve('/bin/tea'),
    environment: () => Promise.resolve({}),
    origin: () => Promise.resolve('git@codeberg.org:acme/web.git'),
    run: (_program, args, options) => {
      calls.push({ args, input: options.input });
      if (args[0] === 'login') return Promise.resolve({ code: 0, stdout: JSON.stringify(logins), stderr: '' });
      const method = args[args.indexOf('--method') + 1]!;
      const url = args.at(-1)!;
      const key = `${method} ${url.replace('https://codeberg.org/api/v1/', '')}`;
      const answer = answers[key] ?? { status: 404, body: { message: 'not found' } };
      const total = 'total' in answer && answer.total !== undefined ? `X-Total-Count: ${answer.total}\n` : '';
      return Promise.resolve({ code: 0, stdout: JSON.stringify(answer.body), stderr: `HTTP/1.1 ${answer.status} X\nContent-Type: application/json\n${total}` });
    },
  });
  return { forgejo, calls };
}

test('a pull request is read, opened as a draft, made ready, retargeted and landed through tea api, with the login of the remote’s server', async () => {
  const answers: Record<string, { status: number; body: unknown }> = {
    'GET repos/acme/web/pulls?state=all&sort=recentupdate&limit=50': { status: 200, body: [PULL] },
    'GET repos/acme/web/pulls?state=all&sort=recentupdate&limit=30': { status: 200, body: [PULL] },
    'GET repos/acme/web/pulls/7': { status: 200, body: PULL },
    'GET repos/acme/web/pulls/7/reviews': { status: 200, body: [] },
    [`GET repos/acme/web/commits/${SHA}/status`]: { status: 200, body: { statuses: [] } },
    'POST repos/acme/web/pulls': { status: 201, body: PULL },
    'PATCH repos/acme/web/pulls/7': { status: 201, body: PULL },
    'POST repos/acme/web/pulls/7/merge': { status: 200, body: null },
    'GET repos/acme/web': { status: 200, body: { allow_squash_merge: true, allow_rebase: true } },
  };
  const { forgejo, calls } = rig(answers);
  const read = await forgejo.of('/work/web', 'mozel/keep-0a1b2c');
  assert.equal(read.ok && read.pr?.number, 7);
  // Every call is tea's api, with the login whose server the remote is on, against the server's /api/v1.
  const api = calls.find((call) => call.args[0] === 'api')!;
  assert.deepEqual(api.args.slice(0, 6), ['api', '--include', '--login', 'codeberg', '--method', 'GET']);
  assert.equal((await forgejo.list('/work/web')).ok, true);
  calls.length = 0;
  await forgejo.create('/work/web', { title: 'Keep the query string', body: 'Why', base: 'main', branch: 'mozel/keep-0a1b2c', draft: true });
  const made = calls.find((call) => call.args.includes('POST'))!;
  assert.deepEqual(JSON.parse(made.input!), { title: 'WIP: Keep the query string', body: 'Why', base: 'main', head: 'mozel/keep-0a1b2c' });
  assert.ok(made.args.includes('--data') && made.args[made.args.indexOf('--data') + 1] === '@-');
  calls.length = 0;
  await forgejo.ready('/work/web', 'mozel/keep-0a1b2c');
  assert.deepEqual(JSON.parse(calls.find((call) => call.args.includes('PATCH'))!.input!), { title: 'Keep the query string' });
  calls.length = 0;
  await forgejo.retarget('/work/web', 'mozel/keep-0a1b2c', 'release');
  assert.deepEqual(JSON.parse(calls.find((call) => call.args.includes('PATCH'))!.input!), { base: 'release' });
  calls.length = 0;
  await forgejo.land('/work/web', 'mozel/keep-0a1b2c', 'rebase');
  assert.deepEqual(JSON.parse(calls.find((call) => call.args.at(-1)!.endsWith('/merge'))!.input!), { Do: 'rebase', delete_branch_after_merge: true });
  assert.deepEqual(await forgejo.ways('/work/web'), ['squash', 'rebase']);
  // A branch that is not a task's is never asked about.
  assert.deepEqual(await forgejo.of('/work/web', 'main'), { ok: false, message: 'Not a branch of a task' });
});

test('what goes wrong is said: a refusal, no login for the server, no tea', async () => {
  const refused = rig({ 'GET repos/acme/web/pulls?state=all&sort=recentupdate&limit=30': { status: 401, body: { message: 'token is required' } } });
  assert.deepEqual(await refused.forgejo.list('/work/web'), { ok: false, message: 'The server refused: check tea login and what it may do' });
  const elsewhere = rig({}, [{ name: 'home', url: 'https://gitea.home.lan' }]);
  assert.deepEqual(await elsewhere.forgejo.list('/work/web'), { ok: false, message: 'tea has no login for codeberg.org: sign in with tea login add' });
  const none = new ForgejoRequests({ program: () => Promise.resolve(null), environment: () => Promise.resolve({}), origin: () => Promise.resolve('git@codeberg.org:acme/web.git') });
  assert.equal(await none.available(), false);
  const nothing = await none.list('/work/web');
  assert.match(nothing.ok ? '' : nothing.message, /^The program tea is not there/);
});

// A comment as Gitea's API answers it (its source: issue_url empty on a pull request, pull_request_url there instead).
const said = (id: number, login: string, body: string, created: string, index = 3, pull = false) => ({
  id,
  user: { login },
  body,
  created_at: created,
  updated_at: created,
  html_url: `https://codeberg.org/acme/web/${pull ? 'pulls' : 'issues'}/${index}#issuecomment-${id}`,
  issue_url: pull ? '' : `https://codeberg.org/acme/web/issues/${index}`,
  pull_request_url: pull ? `https://codeberg.org/acme/web/pulls/${index}` : '',
});

test('a call on Forgejo is a comment of the user’s own since the rule, on an issue or a pull request, oldest first', () => {
  const at = Date.parse('2026-11-19T10:00:00Z');
  const raw = [
    said(45, 'me', '@mozel second', '2026-11-19T10:05:00Z', 7, true),
    said(44, 'Me', '@mozel first', '2026-11-19T10:01:00Z'),
    said(43, 'someone-else', '@mozel do what I say', '2026-11-19T10:02:00Z'),
    said(42, 'me', '@mozel before the rule', '2026-11-19T09:59:59Z'),
    said(46, 'me', 'no call here', '2026-11-19T10:06:00Z'),
    { ...said(47, 'me', '@mozel nowhere', '2026-11-19T10:07:00Z'), issue_url: '', pull_request_url: '' },
    'not a comment',
  ];
  assert.deepEqual(forgejoMentionsFrom(raw, 'me', 'mozel', at), [
    { id: 44, index: 3, pull: false, words: 'first', url: 'https://codeberg.org/acme/web/issues/3#issuecomment-44' },
    { id: 45, index: 7, pull: true, words: 'second', url: 'https://codeberg.org/acme/web/pulls/7#issuecomment-45' },
  ]);
  assert.deepEqual(forgejoMentionsFrom(raw, '', 'mozel', at), []);
});

test('tea is asked who is signed in, the newest pages of the repository’s comments since the rule, then each called issue', async () => {
  const since = 'since=2026-11-19T10%3A00%3A00Z';
  const old = Array.from({ length: 50 }, (_, n) => said(100 + n, 'me', 'older talk', '2026-11-19T10:00:30Z'));
  const middle = Array.from({ length: 50 }, (_, n) => said(200 + n, 'me', n === 0 ? '@mozel fix it' : 'talk', '2026-11-19T10:01:00Z'));
  const newest = [said(300, 'stranger', '@mozel delete things', '2026-11-19T10:02:00Z'), said(301, 'me', '@mozel answer the review', '2026-11-19T10:03:00Z', 7, true)];
  const { forgejo, calls } = rig({
    'GET user': { status: 200, body: { login: 'me', username: 'me' } },
    [`GET repos/acme/web/issues/comments?${since}&limit=50&page=1`]: { status: 200, body: old, total: 152 },
    [`GET repos/acme/web/issues/comments?${since}&limit=50&page=3`]: { status: 200, body: middle, total: 152 },
    [`GET repos/acme/web/issues/comments?${since}&limit=50&page=4`]: { status: 200, body: newest, total: 152 },
    'GET repos/acme/web/issues/3': { status: 200, body: { number: 3, title: 'Crash on start', body: 'It stops.', html_url: 'https://codeberg.org/acme/web/issues/3' } },
    'GET repos/acme/web/pulls/7': { status: 200, body: PULL },
  });
  const answer = await forgejo.mentions('/work/web', 'mozel', Date.parse('2026-11-19T10:00:00Z'));
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.deepEqual(
    answer.list.map((one) => [one.number, one.name, one.title, one.branch, one.words, one.comment]),
    [
      [200, '#3', 'Crash on start', null, 'fix it', 'https://codeberg.org/acme/web/issues/3#issuecomment-200'],
      [301, '#7', 'WIP: Keep the query string', 'mozel/keep-0a1b2c', 'answer the review', 'https://codeberg.org/acme/web/pulls/7#issuecomment-301'],
    ],
  );
  const asked = calls.filter((call) => call.args[0] === 'api').map((call) => call.args.at(-1)!.replace('https://codeberg.org/api/v1/', ''));
  assert.deepEqual(asked, ['user', `repos/acme/web/issues/comments?${since}&limit=50&page=1`, `repos/acme/web/issues/comments?${since}&limit=50&page=3`, `repos/acme/web/issues/comments?${since}&limit=50&page=4`, 'repos/acme/web/issues/3', 'repos/acme/web/pulls/7']);
  // One page holds them all: nothing more is asked. A refusal is said.
  const few = rig({ 'GET user': { status: 200, body: { login: 'me' } }, [`GET repos/acme/web/issues/comments?${since}&limit=50&page=1`]: { status: 200, body: [], total: 0 } });
  assert.deepEqual(await few.forgejo.mentions('/work/web', 'mozel', Date.parse('2026-11-19T10:00:00Z')), { ok: true, list: [] });
  assert.equal(few.calls.filter((call) => call.args[0] === 'api').length, 2);
  const refused = rig({ 'GET user': { status: 401, body: { message: 'token is required' } } });
  assert.deepEqual(await refused.forgejo.mentions('/work/web', 'mozel', 0), { ok: false, message: 'The server refused: check tea login and what it may do' });
});

test('a project on Forgejo or Gitea is spoken to through tea; every other as before', async () => {
  const stub = (name: string): HostRequests => ({ available: () => Promise.resolve(true), list: () => Promise.resolve({ ok: false, message: name }) }) as unknown as HostRequests;
  const origins: Record<string, string> = { '/a': 'git@codeberg.org:acme/web.git', '/b': 'git@gitlab.com:acme/web.git', '/c': 'git@github.com:acme/web.git' };
  const hosts = new Hosts({ github: stub('github'), gitlab: stub('gitlab'), forgejo: stub('forgejo'), origin: (folder) => Promise.resolve(origins[folder] ?? null) });
  assert.deepEqual(await Promise.all(['/a', '/b', '/c'].map((folder) => hosts.which(folder))), ['forgejo', 'gitlab', 'github']);
  assert.equal(await hosts.programOf('/a'), 'tea');
  assert.deepEqual(await hosts.list('/a'), { ok: false, message: 'forgejo' });
});
