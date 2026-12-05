// What a project asks of its tasks' worktrees (shared/worktree-spec.ts): the folders a worktree
// checks out, read from `.mozel/worktree.json`, and what is refused (a way out of the project, an option for git).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SPARSE_MAX, worktreeSpecFrom } from '../src/shared/worktree-spec.ts';

test('the folders a worktree checks out are read from the project’s file; anything else says why', () => {
  assert.deepEqual(worktreeSpecFrom('{"sparse": ["src/app", "docs/", " src/app ", "画面/部品"]}'), { sparse: ['src/app', 'docs', '画面/部品'] });
  assert.deepEqual(worktreeSpecFrom('{}'), { sparse: [] });
  assert.deepEqual(worktreeSpecFrom('{"sparse": []}'), { sparse: [] });
  assert.equal(worktreeSpecFrom('not json'), '.mozel/worktree.json is not JSON');
  assert.equal(worktreeSpecFrom('[]'), '.mozel/worktree.json is not an object');
  assert.equal(worktreeSpecFrom('{"sparse": "src"}'), '“sparse” in .mozel/worktree.json is a list of folders');
  for (const bad of ['../outside', 'src/../..', '/etc', '-c', 'a//b', '.', 'src/./app', 'a\\b'])
    assert.match(JSON.stringify(worktreeSpecFrom(JSON.stringify({ sparse: [bad] }))), /is not a folder of the project/, bad);
  assert.equal(worktreeSpecFrom(JSON.stringify({ sparse: Array.from({ length: SPARSE_MAX + 1 }, (_, i) => `d${i}`) })), `“sparse” names ${SPARSE_MAX} folders at most`);
});
