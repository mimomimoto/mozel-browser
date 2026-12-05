// A conversation's folder (shared/agent.ts, folderOfThread): what the pages, pictures and files an answer names are read
// from. A host's thread waits with no folder (`cwd: ''`) until its project's root is known; until then nothing is served
// (path.resolve('') would be the app's own working folder, `/` when started from the Finder).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderOfThread } from '../src/shared/agent.ts';

test('a whole path is a folder; an empty or relative one is none', () => {
  assert.equal(folderOfThread({ cwd: '/Users/me/project' }), '/Users/me/project');
  assert.equal(folderOfThread({ cwd: 'C:\\work\\project' }), 'C:\\work\\project');
  assert.equal(folderOfThread({ cwd: '\\\\server\\share' }), '\\\\server\\share');
  assert.equal(folderOfThread({ cwd: '' }), null);
  assert.equal(folderOfThread({ cwd: 'project' }), null);
  assert.equal(folderOfThread({ cwd: './project' }), null);
});
