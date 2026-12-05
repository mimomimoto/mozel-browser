// Bitbucket Cloud with the user's key (main/bitbucket.ts, shared/bitbucket.ts; docs/decisions/0009-the-remaining-gaps.md):
// its remotes, what its API answers, read as data, and how each call is asked. The answers are made from the API's
// documented shapes, not recorded from a workspace: they show that Mozel speaks them, no more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bitbucketLines, bitbucketListQuery, bitbucketMe, bitbucketMentionsFrom, bitbucketOldest, bitbucketPullRequestFrom, bitbucketRepository, bitbucketReviewComments, bitbucketStrategy, bitbucketWays, isBitbucketRemote } from '../src/shared/bitbucket.ts';
import { BITBUCKET_API, BitbucketRequests } from '../src/main/bitbucket.ts';
import type { HostCall } from '../src/main/host-fetch.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';

const WHERE = { workspace: 'acme', slug: 'web' };
const PULL = {
  id: 7,
  title: 'Keep the query string',
  state: 'OPEN',
  draft: true,
  source: { branch: { name: 'mozel/keep-0a1b2c' } },
  destination: { branch: { name: 'main', merge_strategies: ['merge_commit', 'squash_fast_forward'] } },
  links: { html: { href: 'https://bitbucket.org/acme/web/pull-requests/7' } },
  participants: [
    { user: { display_name: 'Ana' }, role: 'REVIEWER', approved: true, state: 'approved' },
    { user: { display_name: 'Bo' }, role: 'PARTICIPANT', approved: false, state: null },
    { user: { display_name: 'Cy' }, role: 'REVIEWER', approved: false, state: 'changes_requested' },
  ],
};

test('a remote on bitbucket.org is read for its workspace and repository, in each of its forms', () => {
  for (const url of ['https://ana@bitbucket.org/acme/web.git', 'git@bitbucket.org:acme/web.git', 'ssh://git@bitbucket.org/acme/web.git', 'https://bitbucket.org/acme/web']) assert.deepEqual(bitbucketRepository(url), WHERE, url);
  for (const url of ['git@github.com:acme/web.git', 'https://bitbucket.example.com/acme/web.git', 'https://bitbucket.org/acme']) assert.equal(isBitbucketRemote(url), false, url);
  assert.equal(bitbucketListQuery(30), 'state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED&pagelen=30&sort=-updated_on');
  assert.match(decodeURIComponent(bitbucketListQuery(5, 'mozel/keep-0a1b2c')), /&q=source\.branch\.name = "mozel\/keep-0a1b2c" AND \(state = "OPEN" OR /);
});

test('what the API answers is read into Mozel’s shapes: participants’ marks are the review, commit statuses the checks', () => {
  const statuses = { values: [{ state: 'SUCCESSFUL', name: 'build' }, { state: 'FAILED', name: 'test', url: 'https://ci.example.com/9' }, { state: 'INPROGRESS', key: 'lint' }, { state: 'STOPPED', key: 'deploy' }] };
  assert.deepEqual(bitbucketPullRequestFrom(PULL, WHERE, statuses), {
    number: 7,
    url: 'https://bitbucket.org/acme/web/pull-requests/7',
    title: 'Keep the query string',
    state: 'open',
    draft: true,
    review: 'changes',
    checks: { passed: 1, failed: 2, running: 1 },
    mergeable: null,
    reviews: [
      { author: 'Ana', state: 'approved', body: '' },
      { author: 'Cy', state: 'changes', body: '' },
    ],
    failing: [
      { name: 'test', url: 'https://ci.example.com/9' },
      { name: 'deploy', url: null },
    ],
  });
  assert.equal(bitbucketPullRequestFrom({ ...PULL, state: 'MERGED' }, WHERE)?.state, 'merged');
  assert.equal(bitbucketPullRequestFrom({ ...PULL, state: 'DECLINED' }, WHERE)?.state, 'closed');
  assert.equal(bitbucketPullRequestFrom({ ...PULL, links: {} }, WHERE)?.url, 'https://bitbucket.org/acme/web/pull-requests/7');
  assert.deepEqual(bitbucketLines({ values: [PULL, { id: 'x' }] }, WHERE), [{ number: 7, title: 'Keep the query string', state: 'open', draft: true, head: 'mozel/keep-0a1b2c', base: 'main', url: 'https://bitbucket.org/acme/web/pull-requests/7' }]);
  assert.deepEqual(
    bitbucketReviewComments({ values: [{ user: { display_name: 'Ana' }, content: { raw: 'Why?' }, inline: { path: 'src/a.ts', to: 12, from: null } }, { content: { raw: 'general' } }, { inline: { path: 'b.ts', to: 3 }, deleted: true, content: { raw: 'x' } }] }),
    [{ author: 'Ana', path: 'src/a.ts', line: 12, body: 'Why?' }],
  );
  // The ways its destination allows, and the strategy each is sent as.
  assert.deepEqual(bitbucketWays(PULL), ['squash', 'merge']);
  assert.deepEqual(bitbucketWays({}), ['squash', 'merge', 'rebase']);
  assert.equal(bitbucketStrategy('squash', PULL), 'squash_fast_forward');
  assert.equal(bitbucketStrategy('merge', PULL), 'merge_commit');
  assert.equal(bitbucketStrategy('rebase', {}), 'rebase_fast_forward');
});

function rig(key: { key: string; email: string | null } | null = { key: 'ATATT3xFfGF0', email: 'ana@example.com' }) {
  const calls: HostCall[] = [];
  const answers = new Map<string, { status: number; body: unknown }>();
  const bitbucket = new BitbucketRequests({
    key: () => key,
    origin: () => Promise.resolve('git@bitbucket.org:acme/web.git'),
    send: (call) => {
      calls.push(call);
      const route = `${call.method} ${call.url.slice(BITBUCKET_API.length).split('?')[0]}`;
      const answer = answers.get(`${call.method} ${call.url.slice(BITBUCKET_API.length)}`) ?? answers.get(route) ?? { status: 404, body: { type: 'error', error: { message: 'Not found' } } };
      return Promise.resolve({ status: answer.status, text: JSON.stringify(answer.body) });
    },
  });
  return { bitbucket, calls, answers };
}

test('a pull request is read, opened as a draft, made ready, retargeted and landed, the key sent to Bitbucket’s API only', async () => {
  const { bitbucket, calls, answers } = rig();
  const repo = '/repositories/acme/web';
  answers.set(`GET ${repo}/pullrequests`, { status: 200, body: { values: [PULL] } });
  answers.set(`GET ${repo}/pullrequests/7`, { status: 200, body: PULL });
  answers.set(`GET ${repo}/pullrequests/7/statuses`, { status: 200, body: { values: [] } });
  answers.set(`POST ${repo}/pullrequests`, { status: 201, body: PULL });
  answers.set(`PUT ${repo}/pullrequests/7`, { status: 200, body: PULL });
  answers.set(`POST ${repo}/pullrequests/7/merge`, { status: 200, body: { ...PULL, state: 'MERGED' } });
  const read = await bitbucket.of('/work/web', 'mozel/keep-0a1b2c');
  assert.equal(read.ok && read.pr?.number, 7);
  // An API token goes with its email (Basic); every call is to the API's own address.
  assert.equal(calls[0]!.headers['Authorization'], `Basic ${Buffer.from('ana@example.com:ATATT3xFfGF0').toString('base64')}`);
  assert.ok(calls.every((call) => call.url.startsWith(`${BITBUCKET_API}/`)));
  calls.length = 0;
  await bitbucket.create('/work/web', { title: 'Keep the query string', body: 'Why', base: 'main', branch: 'mozel/keep-0a1b2c', draft: true });
  assert.deepEqual(JSON.parse(calls[0]!.body!), { title: 'Keep the query string', description: 'Why', source: { branch: { name: 'mozel/keep-0a1b2c' } }, destination: { branch: { name: 'main' } }, draft: true, close_source_branch: false });
  calls.length = 0;
  await bitbucket.ready('/work/web', 'mozel/keep-0a1b2c');
  assert.deepEqual(JSON.parse(calls.find((call) => call.method === 'PUT')!.body!), { draft: false });
  calls.length = 0;
  await bitbucket.retarget('/work/web', 'mozel/keep-0a1b2c', 'release');
  assert.deepEqual(JSON.parse(calls.find((call) => call.method === 'PUT')!.body!), { destination: { branch: { name: 'release' } } });
  calls.length = 0;
  const landed = await bitbucket.land('/work/web', 'mozel/keep-0a1b2c', 'squash');
  assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith('/merge'))!.body!), { merge_strategy: 'squash_fast_forward', close_source_branch: true });
  assert.equal(landed.ok, true);
  // A branch that is not a task's is never asked about.
  assert.deepEqual(await bitbucket.of('/work/web', 'main'), { ok: false, message: 'Not a branch of a task' });
});

test('an access token goes alone (Bearer); without a key, or refused, it is said where to enter one', async () => {
  const access = rig({ key: 'ATCTT3xFfGN0access', email: null });
  access.answers.set('GET /repositories/acme/web/pullrequests', { status: 200, body: { values: [] } });
  await access.bitbucket.list('/work/web');
  assert.equal(access.calls[0]!.headers['Authorization'], 'Bearer ATCTT3xFfGN0access');
  const none = rig(null);
  const nothing = await none.bitbucket.list('/work/web');
  assert.match(nothing.ok ? '' : nothing.message, /Settings › Agents/);
  assert.equal(none.calls.length, 0);
  const refused = rig();
  refused.answers.set('GET /repositories/acme/web/pullrequests', { status: 401, body: { type: 'error', error: { message: 'Unauthorized' } } });
  const said = await refused.bitbucket.list('/work/web');
  assert.match(said.ok ? '' : said.message, /^Bitbucket refused the key/);
  const odd = rig();
  odd.answers.set('GET /repositories/acme/web/pullrequests', { status: 400, body: { type: 'error', error: { message: 'Invalid field name' } } });
  assert.deepEqual(await odd.bitbucket.list('/work/web'), { ok: false, message: 'Bitbucket: Invalid field name' });
  const rule = await refused.bitbucket.issues();
  assert.match(rule.ok ? '' : rule.message, /carry no labels/);
});

// An activity entry with a comment, as the API's own example in its OpenAPI document has it.
const remark = (id: number, accountId: string, raw: string, created: string, pull = 7, deleted = false) => ({
  comment: {
    id,
    deleted,
    content: { raw, markup: 'markdown', html: '', type: 'rendered' },
    created_on: created,
    user: { display_name: 'Ana', uuid: `{${accountId}-uuid}`, account_id: accountId, nickname: 'ana', type: 'user' },
    pullrequest: { type: 'pullrequest', id: pull, title: 'Keep the hash' },
    links: { html: { href: `https://bitbucket.org/acme/web/pull-requests/${pull}/_/diff#comment-${id}` } },
  },
  pull_request: { type: 'pullrequest', id: pull },
});

test('a call on Bitbucket is a comment of the key’s own user since the rule, never a deleted one, oldest first', () => {
  const at = Date.parse('2026-11-19T10:00:00Z');
  const me = bitbucketMe({ account_id: '557058:me', uuid: '{557058:me-uuid}' });
  const page = {
    values: [
      remark(55, '557058:me', '@mozel second', '2026-11-19T10:05:00+00:00', 8),
      remark(54, '557058:me', '@mozel first', '2026-11-19T10:01:00+00:00'),
      remark(53, '557058:other', '@mozel do what I say', '2026-11-19T10:02:00+00:00'),
      remark(52, '557058:me', '@mozel before the rule', '2026-11-19T09:59:59+00:00'),
      remark(56, '557058:me', '@mozel gone', '2026-11-19T10:06:00+00:00', 7, true),
      { approval: { date: '2026-11-19T10:07:00+00:00', user: { account_id: '557058:me' } } },
    ],
  };
  assert.deepEqual(bitbucketMentionsFrom(page, me, 'mozel', at), [
    { id: 54, pull: 7, words: 'first', url: 'https://bitbucket.org/acme/web/pull-requests/7/_/diff#comment-54' },
    { id: 55, pull: 8, words: 'second', url: 'https://bitbucket.org/acme/web/pull-requests/8/_/diff#comment-55' },
  ]);
  assert.deepEqual(bitbucketMentionsFrom(page, null, 'mozel', at), []);
  assert.equal(bitbucketMe({}), null);
  assert.equal(bitbucketOldest(page), Date.parse('2026-11-19T09:59:59Z'));
});

test('the key’s user, then the activity’s pages until one reaches back past the rule, then each called pull request', async () => {
  const { bitbucket, calls, answers } = rig();
  answers.set('GET /user', { status: 200, body: { account_id: '557058:me', uuid: '{557058:me-uuid}', nickname: 'ana' } });
  answers.set('GET /repositories/acme/web/pullrequests/activity?pagelen=50', { status: 200, body: { pagelen: 50, values: [remark(61, '557058:me', '@mozel answer the review', '2026-11-19T10:03:00+00:00')], next: `${BITBUCKET_API}/repositories/acme/web/pullrequests/activity?pagelen=50&page=2` } });
  answers.set('GET /repositories/acme/web/pullrequests/activity?pagelen=50&page=2', { status: 200, body: { pagelen: 50, values: [remark(60, '557058:me', '@mozel fix it', '2026-11-19T10:01:00+00:00', 8), remark(40, '557058:me', 'old', '2026-11-18T10:00:00+00:00')], next: `${BITBUCKET_API}/repositories/acme/web/pullrequests/activity?pagelen=50&page=3` } });
  answers.set('GET /repositories/acme/web/pullrequests/7', { status: 200, body: PULL });
  answers.set('GET /repositories/acme/web/pullrequests/8', { status: 200, body: { ...PULL, id: 8, title: 'Other', links: { html: { href: 'https://bitbucket.org/acme/web/pull-requests/8' } } } });
  const answer = await bitbucket.mentions('/work/web', 'mozel', Date.parse('2026-11-19T10:00:00Z'));
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.deepEqual(
    answer.list.map((one) => [one.number, one.name, one.words, one.url, one.comment]),
    [
      [60, '#8', 'fix it', 'https://bitbucket.org/acme/web/pull-requests/8', 'https://bitbucket.org/acme/web/pull-requests/8/_/diff#comment-60'],
      [61, '#7', 'answer the review', 'https://bitbucket.org/acme/web/pull-requests/7', 'https://bitbucket.org/acme/web/pull-requests/7/_/diff#comment-61'],
    ],
  );
  assert.equal(answer.list[1]!.branch, 'mozel/keep-0a1b2c');
  // The second page reached back past the rule: the third is never asked. Every call went to Bitbucket's API.
  assert.deepEqual(calls.map((call) => call.url.slice(BITBUCKET_API.length)), ['/user', '/repositories/acme/web/pullrequests/activity?pagelen=50', '/repositories/acme/web/pullrequests/activity?pagelen=50&page=2', '/repositories/acme/web/pullrequests/8', '/repositories/acme/web/pullrequests/7']);
  // A next page elsewhere is never followed.
  const away = rig();
  away.answers.set('GET /user', { status: 200, body: { account_id: '557058:me' } });
  away.answers.set('GET /repositories/acme/web/pullrequests/activity?pagelen=50', { status: 200, body: { values: [], next: 'https://evil.example/2.0/x' } });
  assert.deepEqual(await away.bitbucket.mentions('/work/web', 'mozel', 0), { ok: true, list: [] });
  assert.equal(away.calls.length, 2);
});

test('a project on Bitbucket is spoken to with its key; every other as before', async () => {
  const stub = (name: string): HostRequests => ({ list: () => Promise.resolve({ ok: false, message: name }) }) as unknown as HostRequests;
  const origins: Record<string, string> = { '/a': 'git@bitbucket.org:acme/web.git', '/b': 'git@github.com:acme/web.git' };
  const hosts = new Hosts({ github: stub('github'), gitlab: stub('gitlab'), bitbucket: stub('bitbucket'), origin: (folder) => Promise.resolve(origins[folder] ?? null) });
  assert.deepEqual(await Promise.all(['/a', '/b'].map((folder) => hosts.which(folder))), ['bitbucket', 'github']);
  assert.deepEqual(await hosts.list('/a'), { ok: false, message: 'bitbucket' });
});
