// A pull request's review threads (shared/review-threads.ts): read from GitHub's GraphQL answer, in the shape of a
// real answer (a public repository's thread, its comments cut short here), and the arguments that write a comment or a
// reply through the user's gh.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newCommentArgs, replyArgs, reviewThreadsFrom, THREAD_ID } from '../src/shared/review-threads.ts';

const REAL_THREAD = {
  id: 'PRRT_kwDODKw3uc63LRmR',
  isResolved: true,
  isOutdated: true,
  path: '.github/scripts/issue-triage-report.cjs',
  line: null,
  startLine: null,
  diffSide: 'RIGHT',
  comments: { nodes: [{ databaseId: 4565649728, body: 'Requirement: include fallback reports', createdAt: '2026-11-13T16:04:47Z', author: { login: 'copilot-pull-request-reviewer' } }, { databaseId: 4588370667, body: 'Fixed in 8c5c0c9', createdAt: '2026-11-16T16:22:40Z', author: { login: 'BagToad' } }] },
};

test('the threads are read from the answer as it comes, and nothing else', () => {
  const open = { ...REAL_THREAD, id: 'PRRT_open1234', isResolved: false, isOutdated: false, path: 'src/app.ts', line: 12, startLine: 10, diffSide: 'LEFT' };
  const answer = { data: { repository: { pullRequest: { headRefOid: 'a'.repeat(40), reviewThreads: { nodes: [REAL_THREAD, open, { id: 'not a thread' }, { ...open, id: 'PRRT_empty123', comments: { nodes: [] } }] } } } } };
  const { head, threads } = reviewThreadsFrom(answer);
  assert.equal(head, 'a'.repeat(40));
  assert.deepEqual(
    threads.map((t) => [t.id, t.resolved, t.outdated, t.path, t.line, t.startLine, t.side, t.comments.map((c) => [c.id, c.author])]),
    [
      ['PRRT_kwDODKw3uc63LRmR', true, true, '.github/scripts/issue-triage-report.cjs', null, null, 'RIGHT', [[4565649728, 'copilot-pull-request-reviewer'], [4588370667, 'BagToad']]],
      ['PRRT_open1234', false, false, 'src/app.ts', 12, 10, 'LEFT', [[4565649728, 'copilot-pull-request-reviewer'], [4588370667, 'BagToad']]],
    ],
  );
  assert.deepEqual(reviewThreadsFrom(null), { head: null, threads: [] });
  assert.deepEqual(reviewThreadsFrom({ data: { repository: { pullRequest: { headRefOid: 'not a sha', reviewThreads: { nodes: 'x' } } } } }), { head: null, threads: [] });
  assert.equal(THREAD_ID.test('PRRT_kwDODKw3uc63LRmR'), true);
  assert.equal(THREAD_ID.test('PRRT_; rm -rf'), false);
});

test('a comment and a reply are written with each value in one argument, a body that begins with a dash still a body', () => {
  assert.deepEqual(newCommentArgs(34, 'b'.repeat(40), { path: 'src/app.ts', line: 12, startLine: 10, side: 'RIGHT', body: '--not a switch' }), [
    'api',
    '--method=POST',
    'repos/{owner}/{repo}/pulls/34/comments',
    '--raw-field=body=--not a switch',
    `--raw-field=commit_id=${'b'.repeat(40)}`,
    '--raw-field=path=src/app.ts',
    '--field=line=12',
    '--raw-field=side=RIGHT',
    '--field=start_line=10',
    '--raw-field=start_side=RIGHT',
  ]);
  assert.equal(newCommentArgs(34, 'b'.repeat(40), { path: 'a', line: 3, startLine: 3, side: 'LEFT', body: 'x' }).some((arg) => arg.startsWith('--field=start_line')), false);
  assert.deepEqual(replyArgs(34, 4565649728, 'Thanks'), ['api', '--method=POST', 'repos/{owner}/{repo}/pulls/34/comments/4565649728/replies', '--raw-field=body=Thanks']);
});

test('the question before words are written carries them whole within what a question holds', async () => {
  const { hostWordsQuestion, questionSchema } = await import('../src/shared/ask.ts');
  const long = hostWordsQuestion({ title: 'Comment on #34?', where: `${'deep/'.repeat(100)}file.ts:12`, words: 'x'.repeat(5000), deed: 'Comment' });
  assert.doesNotThrow(() => questionSchema.parse(long));
  const short = hostWordsQuestion({ title: 'Reply on #34?', where: 'In its thread', words: 'Thanks, fixed.', deed: 'Reply' });
  assert.deepEqual(short.detail, [{ site: 'In its thread' }, ' · “Thanks, fixed.”']);
});
