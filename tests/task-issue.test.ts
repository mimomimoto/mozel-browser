// The issue a task was started from (src/shared/task-issue.ts): what is trusted of it, and the line that closes it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closingLine, namesClosing, taskIssueFrom, withClosingLine } from '../src/shared/task-issue.ts';

const issue = { name: '#12', title: 'The sidebar forgets its width', url: 'https://github.com/owner/repo/issues/12' };

test('an issue is kept with a name of a known shape, a title of one line and an https page; anything else is not', () => {
  assert.deepEqual(taskIssueFrom(issue), issue);
  assert.deepEqual(taskIssueFrom({ name: 'ENG-7', title: '  Two\n lines\tand  tabs ', url: 'https://linear.app/acme/issue/ENG-7/two-lines' }), { name: 'ENG-7', title: 'Two lines and tabs', url: 'https://linear.app/acme/issue/ENG-7/two-lines' });
  assert.equal(taskIssueFrom({ ...issue, title: 'x'.repeat(400) })!.title.length, 300);
  for (const bad of [
    null,
    'a string',
    [issue],
    { ...issue, name: '12' },
    { ...issue, name: '#' },
    { ...issue, name: '#12 and more' },
    { ...issue, name: 'eng-7' },
    { ...issue, name: '#1234567890' },
    { ...issue, url: 'http://github.com/owner/repo/issues/12' },
    { ...issue, url: 'javascript:alert(1)' },
    { ...issue, url: 'file:///etc/passwd' },
    { ...issue, url: 'https://user:secret@github.com/owner/repo/issues/12' },
    { ...issue, url: 'not an address' },
    { ...issue, url: `https://github.com/${'a'.repeat(2000)}` },
    { ...issue, title: 7 },
    { name: '#12', title: 'No page' },
  ])
    assert.equal(taskIssueFrom(bad), null, JSON.stringify(bad)?.slice(0, 80));
});

test('a pull request’s body closes its issue on merge with one line at its end, unless its words already do', () => {
  assert.equal(closingLine(issue), 'Closes #12');
  assert.equal(withClosingLine('', issue), 'Closes #12');
  assert.equal(withClosingLine('   \n', issue), 'Closes #12');
  assert.equal(withClosingLine('Keeps the width.\n\n', issue), 'Keeps the width.\n\nCloses #12');
  for (const said of ['Fixes #12', 'fixed #12.', 'Resolves: #12', 'This closes #12 at last', 'CLOSING #12', 'resolving #12'])
    assert.equal(withClosingLine(said, issue), said, said);
  // Another issue, a longer number, or a mention without a closing word is not this one closed.
  for (const said of ['Fixes #123', 'Fixes #1', 'See #12', 'Fixes #12-b', 'prefixes #12']) assert.equal(namesClosing(said, issue), false, said);
  const linear = { name: 'ENG-7', title: 'A', url: 'https://linear.app/acme/issue/ENG-7' };
  assert.equal(withClosingLine('Done.', linear), 'Done.\n\nCloses ENG-7');
  assert.equal(namesClosing('fixes eng-7', linear), true);
  assert.equal(namesClosing('Fixes ENG-70', linear), false);
  assert.equal(namesClosing('Fixes XENG-7', linear), false);
});
