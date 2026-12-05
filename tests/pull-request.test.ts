// A task's pull request: how what the host's program prints is read (shared/tasks.ts), and what
// Mozel asks of that program (main/pull-request.ts), against a stand-in for it
// (e2e/fixtures/fake-gh.mjs). Nothing here reaches a host.

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PullRequests } from '../src/main/pull-request.ts';
import { checksAsk, mergeWaysFrom, pullRequestFrom, pullRequestKept, pullRequestLines, pullRequestRef, pullRequestWords, reviewAsk, reviewCommentsFrom, reviewPullPrompt, withPullRequests } from '../src/shared/tasks.ts';

const FAKE = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-gh.mjs');
const BRANCH = 'mozel/add-a-changelog-0a1b2c';

/** The program on a path of its own, as a caller finds it: a file named like the real one that starts the stand-in. */
function host(env: Record<string, string> = {}): { pulls: PullRequests; calls: () => Array<{ args: string[]; cwd: string; prompts: string | null }>; folder: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-gh-')));
  const program = path.join(base, 'gh');
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(program, 0o755);
  const store = path.join(base, 'store');
  const pulls = new PullRequests({ program: () => Promise.resolve(program), environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_GH_STORE: store, ...env }) });
  const calls = (): Array<{ args: string[]; cwd: string; prompts: string | null }> =>
    readFileSync(path.join(store, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[]; cwd: string; prompts: string | null });
  return { pulls, calls, folder: base };
}

test('a pull request is read from what the program prints: its state, its checks counted, what its reviewers decided and wrote', () => {
  // As a real run printed a draft with no checks and no reviews (the title and the address are other ones).
  const draft = pullRequestFrom({ isDraft: true, mergeable: 'UNKNOWN', number: 3, reviewDecision: '', reviews: [], state: 'OPEN', statusCheckRollup: [], title: 'Polish the sidebar', url: 'https://github.example/acme/atlas/pull/3' });
  assert.deepEqual(draft, { number: 3, url: 'https://github.example/acme/atlas/pull/3', title: 'Polish the sidebar', state: 'open', draft: true, review: null, checks: { passed: 0, failed: 0, running: 0 }, mergeable: null, reviews: [], failing: [] });
  assert.equal(pullRequestWords(draft), 'Draft');
  // With checks and reviews, in the shapes the program documents.
  const busy = pullRequestFrom({
    number: 12,
    url: 'https://github.example/acme/atlas/pull/12',
    title: 'Trim each part',
    state: 'OPEN',
    isDraft: false,
    reviewDecision: 'CHANGES_REQUESTED',
    mergeable: 'CONFLICTING',
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS', conclusion: '' },
      { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
      { __typename: 'StatusContext', context: 'deploy', state: 'PENDING' },
      { __typename: 'StatusContext', context: 'license', state: 'SUCCESS' },
    ],
    reviews: [
      { author: { login: 'mina' }, state: 'COMMENTED', body: '' },
      { author: { login: 'mina' }, state: 'CHANGES_REQUESTED', body: 'The empty part is lost.' },
      { author: { login: 'jo' }, state: 'APPROVED', body: '' },
    ],
  })!;
  assert.deepEqual(busy.checks, { passed: 3, failed: 1, running: 2 });
  assert.deepEqual([busy.review, busy.mergeable, busy.draft], ['changes', false, false]);
  // A comment with no words says nothing; an approval says something without them.
  assert.deepEqual(busy.reviews, [
    { author: 'mina', state: 'changes', body: 'The empty part is lost.' },
    { author: 'jo', state: 'approved', body: '' },
  ]);
  assert.equal(pullRequestWords(busy), 'Open · 1 of 6 checks failed · changes asked for · does not merge as it stands');
  assert.equal(pullRequestWords({ ...busy, checks: { passed: 2, failed: 0, running: 1 }, review: 'required', mergeable: true }), 'Open · 2 of 3 checks passed so far · waits for a review');
  assert.equal(pullRequestWords({ ...busy, checks: { passed: 3, failed: 0, running: 0 }, review: 'approved', mergeable: true }), 'Open · All 3 checks passed · approved');
  assert.equal(pullRequestWords({ ...busy, state: 'merged' }), 'Merged · 1 of 6 checks failed');
  // Kept with a task and read back: the same, whatever else stood in the file.
  assert.deepEqual(pullRequestKept(JSON.parse(JSON.stringify(busy))), busy);
  assert.deepEqual(pullRequestKept({ ...busy, state: 'odd', review: 7, checks: { passed: -1, failed: '2', running: 1.5 }, mergeable: 'yes', reviews: [{ author: 9, state: 'approved', body: null }, 'x'] }), { ...busy, state: 'open', review: null, checks: { passed: 0, failed: 0, running: 0 }, mergeable: null, reviews: [{ author: '', state: 'approved', body: '' }] });
  assert.equal(pullRequestKept({ ...busy, url: 'file:///etc/passwd' }), null);
  assert.equal(pullRequestKept(null), null);
  // What is no pull request is none: no number, an address that is not one on the web, something else altogether.
  assert.equal(pullRequestFrom({ number: 0, url: 'https://github.example/x/pull/0' }), null);
  assert.equal(pullRequestFrom({ number: 4, url: 'javascript:alert(1)' }), null);
  assert.equal(pullRequestFrom('<html>'), null);
});

test('what Mozel asks of the program: a draft is opened with each value in one argument, read, marked ready, and landed as one commit', async () => {
  const h = host();
  // No pull request for the branch is an answer, not a fault.
  assert.deepEqual(await h.pulls.of(h.folder, BRANCH), { ok: true, pr: null });
  // A title that begins with a dash, and words with quotes and a new line, arrive as they were written.
  const opened = await h.pulls.create(h.folder, { title: '  --draft is  not\n a switch here ', body: 'It says "hello".\n\nAnd `more`.', base: 'main', branch: BRANCH, draft: true });
  assert.equal(opened.ok, true);
  const pr = opened.ok ? opened.pr! : null;
  assert.deepEqual([pr?.number, pr?.url, pr?.title, pr?.draft, pr?.state], [1, 'https://github.example/acme/atlas/pull/1', '--draft is not a switch here', true, 'open']);
  const create = h.calls().find((call) => call.args[1] === 'create')!;
  assert.deepEqual(create.args, ['pr', 'create', '--title=--draft is not a switch here', '--body=It says "hello".\n\nAnd `more`.', '--base=main', `--head=${BRANCH}`, '--draft']);
  // In the task's folder, and never with a question on a terminal that is not there.
  assert.deepEqual([create.cwd, create.prompts], [h.folder, '1']);
  // A draft cannot be landed: the program says so, and its words are passed on.
  const early = await h.pulls.land(h.folder, BRANCH);
  assert.deepEqual(early, { ok: false, message: 'Pull request #1 is still a draft' });
  const ready = await h.pulls.ready(h.folder, BRANCH);
  assert.equal(ready.ok && ready.pr?.draft, false);
  const landed = await h.pulls.land(h.folder, BRANCH);
  assert.equal(landed.ok && landed.pr?.state, 'merged');
  assert.deepEqual(h.calls().at(-2)?.args, ['pr', 'merge', BRANCH, '--squash']);
  // A second one for the same branch: the program refuses, and says why.
  assert.deepEqual(await h.pulls.create(h.folder, { title: 'Again', body: '', base: 'main', branch: BRANCH, draft: false }), { ok: false, message: `a pull request for branch "${BRANCH}" into branch "main" already exists` });
});

test('the ways of merging are the host’s: read from the repository, and the one chosen is the one sent', async () => {
  assert.deepEqual(mergeWaysFrom({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true }), ['squash', 'merge', 'rebase']);
  assert.deepEqual(mergeWaysFrom({ squashMergeAllowed: false, mergeCommitAllowed: true, rebaseMergeAllowed: 'yes' }), ['merge']);
  // What cannot be read is the way of one commit, as before.
  assert.deepEqual(mergeWaysFrom(null), ['squash']);
  assert.deepEqual(mergeWaysFrom({ squashMergeAllowed: false, mergeCommitAllowed: false, rebaseMergeAllowed: false }), ['squash']);
  const h = host({ FAKE_GH_WAYS: 'merge,rebase' });
  assert.deepEqual(await h.pulls.ways(h.folder), ['merge', 'rebase']);
  assert.deepEqual(h.calls().at(-1)?.args, ['repo', 'view', '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed']);
  await h.pulls.create(h.folder, { title: 'Rebased', body: '', base: 'main', branch: BRANCH, draft: false });
  const landed = await h.pulls.land(h.folder, BRANCH, 'rebase');
  assert.equal(landed.ok && landed.pr?.state, 'merged');
  assert.deepEqual(h.calls().at(-2)?.args, ['pr', 'merge', BRANCH, '--rebase']);
  // A program that is not there: one commit, as before.
  const none = new PullRequests({ program: () => Promise.resolve(null), environment: () => Promise.resolve({}) });
  assert.deepEqual(await none.ways(h.folder), ['squash']);
});

test('only names Mozel itself made are passed on, and a machine without the program is said to be one', async () => {
  const h = host();
  assert.deepEqual(await h.pulls.of(h.folder, 'main'), { ok: false, message: 'Not a branch Mozel made' });
  assert.deepEqual(await h.pulls.create(h.folder, { title: 'x', body: '', base: '--upload-pack=evil', branch: BRANCH, draft: true }), { ok: false, message: 'Not a name Mozel can pass on' });
  assert.deepEqual(await h.pulls.create(h.folder, { title: '   ', body: '', base: 'main', branch: BRANCH, draft: true }), { ok: false, message: 'A pull request needs a title' });
  assert.deepEqual(await h.pulls.land(h.folder, '-x'), { ok: false, message: 'Not a branch Mozel made' });
  const none = new PullRequests({ program: () => Promise.resolve(null), environment: () => Promise.resolve({}) });
  assert.equal(await none.available(), false);
  assert.deepEqual(await none.of(h.folder, BRANCH), { ok: false, message: 'The program gh is not there' });
});

test('the list `#` offers: what the program prints read as data, a pull request named in a line, and told only where its number still stands', async () => {
  const lines = pullRequestLines([
    { number: 7, title: '  Keep   the last line ', state: 'OPEN', isDraft: true, headRefName: 'mozel/keep-0a1b2c', baseRefName: 'main', url: 'https://github.example/acme/atlas/pull/7' },
    { number: 5, title: 'Old', state: 'MERGED', isDraft: false, url: 'https://github.example/acme/atlas/pull/5' },
    { number: 0, title: 'No number', url: 'https://github.example/acme/atlas/pull/0' },
    { number: 4, title: 'Not on the web', url: 'javascript:alert(1)' },
    'a line',
  ]);
  assert.deepEqual(lines, [
    { number: 7, title: 'Keep the last line', state: 'open', draft: true, head: 'mozel/keep-0a1b2c', base: 'main', url: 'https://github.example/acme/atlas/pull/7' },
    { number: 5, title: 'Old', state: 'merged', draft: false, head: '', base: '', url: 'https://github.example/acme/atlas/pull/5' },
  ]);
  assert.deepEqual(pullRequestLines({ number: 1 }), []);
  assert.equal(pullRequestRef(lines[0]!), '#7 “Keep the last line” · draft · mozel/keep-0a1b2c into main · https://github.example/acme/atlas/pull/7');
  assert.equal(pullRequestRef(lines[1]!), '#5 “Old” · merged · https://github.example/acme/atlas/pull/5');
  const named = [{ number: 7, ref: pullRequestRef(lines[0]!) }, { number: 5, ref: pullRequestRef(lines[1]!) }];
  // Only #7 still stands in the words (#57 and ##5 are not #5); the words come first.
  assert.equal(withPullRequests('Look at #7 and #57.\n', named, 'Look at #7 and #57 and ##5.'), `Look at #7 and #57.\n\nPull requests named above, as the repository’s host lists them:\n- ${named[0]!.ref}`);
  assert.equal(withPullRequests('Nothing named', named, 'Nothing named'), 'Nothing named');
  // Asked of the program in the folder, with the fields the list needs.
  const { pulls, calls, folder } = host();
  assert.deepEqual(await pulls.list(folder), { ok: true, list: [] });
  assert.deepEqual(calls().at(-1)!.args, ['pr', 'list', '--state', 'all', '--limit', '30', '--json', 'number,title,state,isDraft,headRefName,baseRefName,url']);
  assert.equal(calls().at(-1)!.cwd, folder);
});

test('what the host said, handed to the agent: the failing checks by name and address, and the review with its comments on lines', async () => {
  const pr = pullRequestFrom({
    number: 12,
    url: 'https://github.example/acme/atlas/pull/12',
    state: 'OPEN',
    statusCheckRollup: [
      { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/runs/1' },
      { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://ci.example/runs/2' },
      { context: 'deploy', state: 'ERROR', targetUrl: 'javascript:alert(1)' },
    ],
    reviews: [{ author: { login: 'mina' }, state: 'CHANGES_REQUESTED', body: 'The empty part is lost.\nAnd the last.' }],
  })!;
  assert.deepEqual(pr.failing, [{ name: 'lint', url: 'https://ci.example/runs/1' }, { name: 'deploy', url: null }]);
  assert.equal(checksAsk(pr), 'The checks of pull request #12 failed:\n- lint (https://ci.example/runs/1)\n- deploy\n\nFind out why each failed (its details are at its address, or run it here), fix it, and say what you changed.');
  const comments = reviewCommentsFrom([
    { user: { login: 'jo' }, path: 'src/parse.ts', line: 14, body: 'Off by one here.' },
    { user: { login: 'jo' }, path: 'README.md', original_line: 3, body: 'Typo.' },
    { user: { login: 'jo' }, path: 'x', line: 1, body: '   ' },
    'a comment',
  ]);
  assert.deepEqual(comments, [{ author: 'jo', path: 'src/parse.ts', line: 14, body: 'Off by one here.' }, { author: 'jo', path: 'README.md', line: 3, body: 'Typo.' }]);
  assert.equal(
    reviewAsk(pr, comments),
    'Pull request #12 was reviewed. Answer each point: change what should change, and say what you changed, or why not.\n\nmina asks for changes:\n> The empty part is lost.\n> And the last.\n\nOn src/parse.ts line 14, jo wrote:\n> Off by one here.\n\nOn README.md line 3, jo wrote:\n> Typo.',
  );
  // Kept with the task and read back as it was; a check's address that is no web address is none.
  assert.deepEqual(pullRequestKept(JSON.parse(JSON.stringify(pr)))?.failing, pr.failing);
  assert.deepEqual(pullRequestKept({ ...JSON.parse(JSON.stringify(pr)), failing: [{ name: 'x', url: 'file:///etc' }, { url: 'https://a.example' }] })?.failing, [{ name: 'x', url: null }]);
  // Asked of the program by a press: the review's comments on lines, in the task's folder.
  const h = host();
  mkdirSync(path.join(h.folder, 'store'), { recursive: true });
  writeFileSync(path.join(h.folder, 'store', 'comments.json'), JSON.stringify([{ user: { login: 'jo' }, path: 'src/parse.ts', line: 14, body: 'Off by one here.' }]));
  assert.deepEqual(await h.pulls.comments(h.folder, 12), [{ author: 'jo', path: 'src/parse.ts', line: 14, body: 'Off by one here.' }]);
  assert.deepEqual(h.calls().at(-1)?.args, ['api', 'repos/{owner}/{repo}/pulls/12/comments']);
  assert.deepEqual(await h.pulls.comments(h.folder, -1), []);
});

test('the open issues with a label are read with gh, as it prints them', async () => {
  const { pulls, calls, folder } = host();
  const store = path.join(folder, 'store');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'issues.json'), JSON.stringify([
    { number: 7, title: 'Crash on start', body: 'Steps', url: 'https://github.com/acme/atlas/issues/7', labels: ['agent'] },
    { number: 8, title: 'Other', body: '', url: 'u8', labels: ['docs'] },
    { number: 9, title: 'Closed', body: '', url: 'u9', labels: ['agent'], state: 'closed' },
  ]));
  assert.deepEqual(await pulls.issues(folder, 'agent'), { ok: true, list: [{ number: 7, title: 'Crash on start', body: 'Steps', url: 'https://github.com/acme/atlas/issues/7', branch: null }] });
  assert.deepEqual(calls().at(-1)?.args, ['issue', 'list', '--label', 'agent', '--state', 'open', '--limit', '30', '--json', 'number,title,body,url']);
});

test('a stacked task’s pull request is pointed at another base, through gh', async () => {
  const { pulls, calls, folder } = host();
  await pulls.create(folder, { title: 'Upper', body: '', base: 'mozel/lower-1', branch: 'mozel/upper-2', draft: false });
  const moved = await pulls.retarget(folder, 'mozel/upper-2', 'main');
  assert.equal(moved.ok, true);
  assert.deepEqual(calls().at(-2)?.args, ['pr', 'edit', 'mozel/upper-2', '--base=main']);
  const kept = JSON.parse(readFileSync(path.join(folder, 'store', 'prs.json'), 'utf8')) as Record<string, { base: string }>;
  assert.equal(kept['mozel/upper-2']?.base, 'main');
  assert.equal((await pulls.retarget(folder, 'not-mine', 'main')).ok, false);
});

test('the open pull requests with a label are read with gh, with their branches', async () => {
  const { pulls, calls, folder } = host();
  const store = path.join(folder, 'store');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'prs.json'), JSON.stringify({
    'fix-crash': { number: 12, title: 'Fix the crash', body: 'It stopped at start.', url: 'https://github.com/acme/atlas/pull/12', headRefName: 'fix-crash', labels: ['review-me'], state: 'OPEN' },
    'docs': { number: 13, title: 'Docs', body: '', url: 'u13', headRefName: 'docs', labels: ['docs'], state: 'OPEN' },
    'old': { number: 9, title: 'Merged', body: '', url: 'u9', headRefName: 'old', labels: ['review-me'], state: 'MERGED' },
  }));
  assert.deepEqual(await pulls.issues(folder, 'review-me', 'pull'), { ok: true, list: [{ number: 12, title: 'Fix the crash', body: 'It stopped at start.', url: 'https://github.com/acme/atlas/pull/12', branch: 'fix-crash' }] });
  assert.deepEqual(calls().at(-1)?.args, ['pr', 'list', '--label', 'review-me', '--state', 'open', '--limit', '30', '--json', 'number,title,body,url,headRefName']);
});

test('the inbox: the open pull requests by anybody, with their authors and reviews, those asking the user’s review first', async () => {
  const { pulls, calls, folder } = host();
  const store = path.join(folder, 'store');
  mkdirSync(store, { recursive: true });
  const pr = (number: number, extra: Record<string, unknown>) => ({ number, title: `PR ${number}`, url: `https://github.com/acme/atlas/pull/${number}`, headRefName: `b${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', ...extra });
  writeFileSync(
    path.join(store, 'prs.json'),
    JSON.stringify({
      b1: pr(1, { author: { login: 'ana' }, reviewDecision: 'APPROVED' }),
      b2: pr(2, { author: { login: 'ben' }, reviewDecision: 'REVIEW_REQUIRED', reviewRequests: ['me'] }),
      b3: pr(3, { author: { login: 'me' }, reviewDecision: 'CHANGES_REQUESTED', isDraft: true }),
      b4: pr(4, { author: { login: 'cy' }, state: 'MERGED' }),
    }),
  );
  const answer = await pulls.inbox(folder);
  assert.ok(answer.ok);
  assert.deepEqual(
    answer.list.map((line) => [line.number, line.author, line.review, line.draft, line.askedOfMe]),
    [
      [2, 'ben', 'required', false, true],
      [3, 'me', 'changes', true, false],
      [1, 'ana', 'approved', false, false],
    ],
  );
  assert.deepEqual(calls().map((call) => call.args.slice(0, 6)), [
    ['pr', 'list', '--state', 'open', '--limit', '50'],
    ['pr', 'list', '--state', 'open', '--limit', '50'],
  ]);
  assert.equal(calls()[1]!.args[calls()[1]!.args.indexOf('--search') + 1], 'review-requested:@me');
  assert.equal(reviewPullPrompt(answer.list[0]!).split('\n')[0], 'Review pull request #2 “PR 2” · open · b2 into main · https://github.com/acme/atlas/pull/2');
  assert.match(reviewPullPrompt(answer.list[0]!), /git diff origin\/main\.\.\.HEAD.*Change nothing\.$/s);
});
