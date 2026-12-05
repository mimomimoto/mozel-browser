// The team's threads beside a conversation (shared/commit-threads.ts): newest at the top, where each thread left its
// parent and came back, how many commits each holds, the columns they are drawn in, and where two would meet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { threadsFrom, type ThreadBranchIn } from '../src/shared/commit-threads.ts';

const MIN = 60_000;
const NOW = 1_000 * MIN;
const at = (minutesAgo: number): number => NOW - minutesAgo * MIN;
const commit = (sha: string, minutesAgo: number, subject: string, parents: string[] = ['p'], turnId: string | null = 't'): ThreadBranchIn['commits'][number] => ({ sha, parents, at: at(minutesAgo), subject, turnId });
const branch = (taskId: string, parentTaskId: string | null, createdMinutesAgo: number, commits: ThreadBranchIn['commits'], extra: Partial<ThreadBranchIn> = {}): ThreadBranchIn => ({
  taskId,
  title: taskId,
  threadId: `th-${taskId}`,
  parentTaskId,
  branch: `mozel/${taskId}`,
  base: parentTaskId ? `mozel/${parentTaskId}` : 'main',
  createdAt: at(createdMinutesAgo),
  commits,
  local: [],
  committing: false,
  conflicts: [],
  ...extra,
});

/** A sample team: a lead, a child merged back (split), a child still at work (tests) with a grandchild merged into it (big). */
function team(): ThreadBranchIn[] {
  return [
    branch('lead', null, 62, [commit('l3', 6, 'Keep the last line in parser.ts'), commit('you', 20, 'Note the limits in README.md', ['ms'], null), commit('ms', 33, 'Merge branch split', ['l1', 's2']), commit('l1', 55, 'Parse the header in parser.ts')], { committing: true, local: ['parser.ts'] }),
    branch('split', 'lead', 52, [commit('s2', 38, 'Share readLines'), commit('s1', 44, 'Split readLines out')]),
    branch('tests', 'lead', 30, [commit('t3', 4, 'Run both readers'), commit('mb', 11, 'Merge branch big', ['t2', 'g2']), commit('t2', 14, 'A file of one line'), commit('t1', 24, 'Cover a file without a newline')], { local: ['parser.test.ts', 'parser.ts'] }),
    branch('big', 'tests', 22, [commit('g2', 13, 'Read in pieces'), commit('g1', 16, 'A file of 50 MB')]),
  ];
}

test('newest at the top: what is under way first, the lead’s own above its children’s, each thread’s start at its foot', () => {
  const threads = threadsFrom({ branches: team(), ahead: 6, behind: 1 }, NOW);
  assert.deepEqual(
    threads.rows.map((row) => row.key),
    [
      'committing:lead', 'local:lead', 'local:tests',
      'commit:t3', 'commit:l3', 'commit:mb', 'commit:g2', 'commit:t2', 'commit:g1', 'commit:you', 'fork:big', 'commit:t1', 'fork:tests', 'commit:ms', 'commit:s2', 'commit:s1', 'fork:split', 'commit:l1', 'fork:lead',
    ],
  );
  assert.deepEqual([threads.ahead, threads.behind, threads.total], [6, 1, 12]);
});

test('a merge commit names the child it took in; a commit made in no turn is by hand', () => {
  const threads = threadsFrom({ branches: team(), ahead: 6, behind: 1 }, NOW);
  const row = (sha: string) => {
    const found = threads.rows.find((one) => one.kind === 'commit' && one.sha === sha);
    if (found?.kind !== 'commit') throw new Error(`no commit ${sha}`);
    return found;
  };
  assert.deepEqual([row('ms').merged, row('mb').merged, row('l3').merged], ['split', 'big', null]);
  assert.deepEqual([row('you').byHand, row('l3').byHand], [true, false]);
});

test('each thread: its depth, its column, how many commits it holds with what it took in, and when it came back', () => {
  const lanes = threadsFrom({ branches: team(), ahead: 6, behind: 1 }, NOW).lanes;
  const of = (id: string) => lanes.find((lane) => lane.taskId === id)!;
  assert.deepEqual([of('lead').depth, of('split').depth, of('tests').depth, of('big').depth], [0, 1, 1, 2]);
  // split ended (33 min ago) before tests began (30 min ago): tests uses the column again.
  assert.deepEqual([of('lead').column, of('split').column, of('tests').column, of('big').column], [0, 1, 1, 2]);
  assert.deepEqual([of('lead').count, of('split').count, of('tests').count, of('big').count], [6, 2, 6, 2]);
  assert.deepEqual([of('split').mergedAt, of('big').mergedAt, of('tests').mergedAt], [at(33), at(11), null]);
  assert.deepEqual([of('split').mergedBy, of('big').mergedBy], ['ms', 'mb']);
});

test('two children of one lead open at the same time take two columns', () => {
  const branches = [branch('lead', null, 60, [commit('l1', 50, 'one')]), branch('a', 'lead', 40, [commit('a1', 30, 'a')]), branch('b', 'lead', 35, [commit('b1', 20, 'b')])];
  const lanes = threadsFrom({ branches, ahead: 1, behind: 0 }, NOW).lanes;
  assert.deepEqual(lanes.map((lane) => [lane.taskId, lane.column]), [['lead', 0], ['a', 1], ['b', 2]]);
});

test('where two would meet: files both have not committed, and a conflict merge-tree found; none once merged', () => {
  const branches = team();
  branches[2]!.conflicts = ['parser.ts'];
  branches[1]!.conflicts = ['ignored.ts'];
  branches[1]!.local = ['parser.ts'];
  const lanes = threadsFrom({ branches, ahead: 6, behind: 1 }, NOW).lanes;
  const tests = lanes.find((lane) => lane.taskId === 'tests')!;
  assert.deepEqual([tests.overlap, tests.conflicts], [['parser.ts'], ['parser.ts']]);
  // split is merged: nothing is said of it any more, and its open files are not a row.
  const split = lanes.find((lane) => lane.taskId === 'split')!;
  assert.deepEqual([split.overlap, split.conflicts], [[], []]);
  assert.equal(threadsFrom({ branches, ahead: 6, behind: 1 }, NOW).rows.some((row) => row.key === 'local:split'), false);
});

test('rows of one second keep each thread’s order: its commits above its start, a merge above what it took in', () => {
  // Everything in one second, as a fast run makes it: the lead commits, starts a child, the child commits twice, the lead merges it.
  const second = at(10);
  const same = (sha: string, subject: string, parents: string[] = ['p']): ThreadBranchIn['commits'][number] => ({ sha, parents, at: second, subject, turnId: 't' });
  const branches = [
    branch('lead', null, 12, [same('m', 'Merge branch kid', ['l1', 'k2']), same('l1', 'Lead one')]),
    branch('kid', 'lead', 10, [same('k2', 'Kid two'), same('k1', 'Kid one')], { createdAt: second + 300 }),
  ];
  const keys = threadsFrom({ branches, ahead: 2, behind: 0 }, NOW).rows.map((row) => row.key);
  assert.deepEqual(keys, ['commit:m', 'commit:k2', 'commit:k1', 'fork:kid', 'commit:l1', 'fork:lead']);
});

test('a team of none is nothing', () => {
  assert.deepEqual(threadsFrom({ branches: [], ahead: 0, behind: 0 }, NOW), { lanes: [], rows: [], ahead: 0, behind: 0, total: 0, upstream: null });
});

test('a conversation in the project’s own checkout: its branch is the lane, standing against the remote copy it names', () => {
  const own = { taskId: 'L', title: 'Fix it here', threadId: 't', parentTaskId: null, branch: 'main', base: null, createdAt: NOW - 60_000, commits: [{ sha: 'a'.repeat(40), parents: ['b'.repeat(40)], at: NOW - 1000, subject: 'Fix it', turnId: null }], local: ['notes.md'], committing: false, conflicts: [] };
  const data = threadsFrom({ branches: [own], ahead: 1, behind: 0, upstream: 'origin/main' }, NOW);
  assert.equal(data.upstream, 'origin/main');
  assert.deepEqual([data.ahead, data.behind, data.total], [1, 0, 1]);
  assert.deepEqual(data.lanes.map((lane) => [lane.branch, lane.base]), [['main', null]]);
  assert.ok(data.rows.some((row) => row.kind === 'local'));
});
