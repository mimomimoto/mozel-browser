// T3 Code's git and pull request shapes as the review reads them (shared/t3-pull.ts; its contracts 0.1.11, read only).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checksOf, foldStanding, mergeWaysOf, pullOfDetail, pullOfLink, pullRefOfLink, remoteWords, stackedWords, standingOf, threadsOfActivity } from '../src/shared/t3-pull.ts';
import { pullRequestWords } from '../src/shared/tasks.ts';

const local = { isRepo: true, sourceControlProvider: { kind: 'github', host: 'github.com' }, hasPrimaryRemote: true, isDefaultRef: false, refName: 'mozel-git-a', hasWorkingTreeChanges: true, workingTree: { files: [{ path: 'notes.txt', insertions: 1, deletions: 0 }], insertions: 1, deletions: 0 }, branchChanges: { baseRef: 'main', insertions: 3, deletions: 0 } };
const remote = { hasUpstream: true, aheadCount: 2, behindCount: 1, aheadOfDefaultCount: 2, pr: { number: 7, title: 'Notes', url: 'https://github.com/o/r/pull/7', baseRef: 'main', headRef: 'mozel-git-a', state: 'open', isDraft: false } };

test('T3’s status: the local half and the remote half read as one standing; the stream folds snapshot, local and remote', () => {
  const standing = standingOf(local, remote);
  assert.equal(standing.refName, 'mozel-git-a');
  assert.equal(standing.baseRef, 'main');
  assert.deepEqual([standing.ahead, standing.behind, standing.aheadOfDefault], [2, 1, 2]);
  assert.deepEqual(standing.changed, [{ path: 'notes.txt', insertions: 1, deletions: 0 }]);
  assert.equal(standing.provider, 'github');
  assert.deepEqual(standing.pull, { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Notes', state: 'open', draft: false, base: 'main', head: 'mozel-git-a' });
  // Without the remote half (T3 has not read the remote yet): nothing is claimed of it.
  assert.equal(standingOf(local, null).hasUpstream, false);
  assert.equal(standingOf(local, null).pull, null);
  const folded = foldStanding(foldStanding(null, { _tag: 'snapshot', local, remote: null }), { _tag: 'remoteUpdated', remote });
  assert.equal(standingOf(folded.local, folded.remote).ahead, 2);
  const again = foldStanding(folded, { _tag: 'localUpdated', local: { ...local, hasWorkingTreeChanges: false, workingTree: { files: [], insertions: 0, deletions: 0 } } });
  assert.equal(standingOf(again.local, again.remote).changed.length, 0);
  assert.equal(standingOf(again.local, again.remote).ahead, 2);
  assert.equal(remoteWords(standingOf(local, remote), 'origin/mozel-git-a'), 'origin/mozel-git-a: ahead 2, behind 1');
  assert.equal(remoteWords(standingOf(local, { ...remote, hasUpstream: false }), null), 'not pushed yet');
  assert.equal(remoteWords(standingOf({ ...local, hasPrimaryRemote: false }, null), null), '');
});

test('a thread’s pull request from its shell row (T3’s link and snapshot), and the key its calls take', () => {
  const link = { host: 'github.com', repository: 'o/r', number: 7, url: 'https://github.com/o/r/pull/7', source: 'created', linkedAt: '2026-11-23T00:00:00.000Z', snapshot: { state: 'open', title: 'Notes', headBranch: 'mozel-git-a', baseBranch: 'main', isDraft: true, updatedAt: null, syncedAt: '2026-11-23T00:00:00.000Z', reviewDecision: 'changes-requested', checksState: 'failing', mergeability: 'conflicting' }, stack: null };
  const pr = pullOfLink(link)!;
  assert.deepEqual([pr.number, pr.url, pr.title, pr.state, pr.draft, pr.review, pr.mergeable, pr.checksState, pr.base], [7, 'https://github.com/o/r/pull/7', 'Notes', 'open', true, 'changes', false, 'failing', 'main']);
  assert.equal(pullRequestWords(pr), 'Draft · checks failing · changes asked for · does not merge as it stands');
  assert.deepEqual(pullRefOfLink(link, 'p1'), { projectId: 'p1', host: 'github.com', repository: 'o/r', number: 7 });
  assert.equal(pullOfLink({ url: 'https://x' }), null);
  assert.equal(pullOfLink(null), null);
  // A snapshot without checks says nothing of them; one without a snapshot is the number alone.
  assert.equal(pullRequestWords(pullOfLink({ ...link, snapshot: { ...link.snapshot, checksState: null, reviewDecision: null, mergeability: 'mergeable', isDraft: false } })!), 'Open');
  assert.equal(pullOfLink({ ...link, snapshot: null })!.title, '#7');
});

test('the pull request as T3’s detail, checks and activity say it: the checks counted, the reviews read', () => {
  const detail = { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Notes', state: 'open', isDraft: false, mergeability: 'mergeable', reviewDecision: 'approved', baseBranch: 'main', mergeCapabilities: { merge: true, squash: true, rebase: false } };
  const checks = { state: 'open', checks: [{ name: 'ci', status: 'success' }, { name: 'lint', status: 'failure', url: 'https://ci/2' }, { name: 'deploy', status: 'pending' }, { name: 'skipped-one', status: 'skipped' }, { name: 'not a check', status: 'pending', placeholder: true }] };
  const activity = { comments: [{ kind: 'review', author: { login: 'ann' }, body: 'Looks good', reviewState: 'approved' }, { kind: 'issue-comment', author: { login: 'bob' }, body: 'hi' }, { kind: 'review', author: { login: 'cy' }, body: '', reviewState: 'commented' }] };
  const pr = pullOfDetail(detail, checks, activity)!;
  assert.deepEqual(pr.checks, { passed: 2, failed: 1, running: 1 });
  assert.deepEqual(pr.failing, [{ name: 'lint', url: 'https://ci/2' }]);
  assert.deepEqual(pr.reviews, [{ author: 'ann', state: 'approved', body: 'Looks good' }, { author: 'cy', state: 'commented', body: '' }]);
  assert.equal(pr.review, 'approved');
  assert.equal(pullRequestWords(pr), 'Open · 1 of 4 checks failed · approved');
  assert.deepEqual(mergeWaysOf(detail), ['squash', 'merge']);
  assert.deepEqual(mergeWaysOf({}), ['merge']);
  assert.deepEqual(checksOf(undefined), { counts: { passed: 0, failed: 0, running: 0 }, failing: [] });
  // Without a review decision the reviews decide; without either, nothing is claimed.
  assert.equal(pullOfDetail({ ...detail, reviewDecision: undefined }, checks, { comments: [{ kind: 'review', author: { login: 'd' }, body: 'no', reviewState: 'changes-requested' }] })!.review, 'changes');
  assert.equal(pullOfDetail({ ...detail, reviewDecision: undefined }, checks, null)!.review, null);
});

test('the review threads of T3’s activity: each comment given a number the review can answer through, left as LEFT', () => {
  const activity = {
    reviewThreads: [
      { id: 'PRRT_a', path: 'notes.txt', line: 3, side: 'right', isResolved: false, isOutdated: false, comments: [{ id: 'PRRC_1', author: { login: 'ann' }, body: 'why?', createdAt: '2026-11-23T01:00:00Z' }, { id: 'PRRC_2', author: { login: 'me' }, body: 'because', createdAt: '2026-11-23T01:01:00Z' }] },
      { id: 'PRRT_b', path: 'old.txt', line: null, side: 'left', isResolved: true, isOutdated: true, comments: [{ id: 'PRRC_3', author: null, body: 'gone', createdAt: '2026-11-23T01:02:00Z' }] },
    ],
    overviewThreads: [{ id: 'PRRT_c', path: null, line: null, side: 'right', isResolved: false, isOutdated: false, comments: [] }],
  };
  const read = threadsOfActivity(activity, 10);
  assert.deepEqual(read.threads.map((one) => [one.id, one.path, one.line, one.side, one.resolved, one.outdated, one.comments.map((c) => [c.id, c.author, c.body])]), [
    ['PRRT_a', 'notes.txt', 3, 'RIGHT', false, false, [[10, 'ann', 'why?'], [11, 'me', 'because']]],
    ['PRRT_b', 'old.txt', null, 'LEFT', true, true, [[12, 'someone', 'gone']]],
    ['PRRT_c', '', null, 'RIGHT', false, false, []],
  ]);
  assert.deepEqual(read.commentIds.get(10), { threadId: 'PRRT_a', commentId: 'PRRC_1' });
  assert.deepEqual(read.commentIds.get(12), { threadId: 'PRRT_b', commentId: 'PRRC_3' });
});

test('what T3 answered a stacked action with, in a sentence', () => {
  assert.deepEqual(stackedWords({ action: 'commit', commit: { status: 'created', commitSha: 'abc', subject: 'Add notes' }, push: { status: 'skipped_not_requested' }, pr: { status: 'skipped_not_requested' } }), { ok: true, message: 'Committed: Add notes', prUrl: null, prNumber: null });
  assert.equal(stackedWords({ action: 'commit', commit: { status: 'skipped_no_changes' }, push: { status: 'skipped_not_requested' }, pr: { status: 'skipped_not_requested' } }).message, 'Nothing to commit');
  assert.equal(stackedWords({ action: 'push', commit: { status: 'skipped_not_requested' }, push: { status: 'pushed', upstreamBranch: 'origin/x' }, pr: { status: 'skipped_not_requested' } }).message, 'Pushed to origin/x');
  const pr = stackedWords({ action: 'create_pr', commit: { status: 'skipped_not_requested' }, push: { status: 'skipped_up_to_date' }, pr: { status: 'created', number: 3, url: 'https://github.com/o/r/pull/3' } });
  assert.deepEqual([pr.message, pr.prNumber, pr.prUrl], ['Already pushed · Pull request #3 opened', 3, 'https://github.com/o/r/pull/3']);
  assert.equal(stackedWords({ toast: { title: 'Done' } }).message, 'Done');
});
