// Jira Cloud's issues (shared/jira.ts): the search as asked (a label quoted into JQL, open ones, newest first), a
// description in the Atlassian Document Format as plain text, the answer read into issues with their page on the site,
// and what went wrong said in words. Answers made up in the shape Atlassian's documents give.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JiraIssues } from '../src/main/jira.ts';
import { adfText, jiraIssuesFrom, jiraProblem, jiraSearch, jiraSearchUrl, jqlString } from '../src/shared/jira.ts';

test('the search: open issues, with the label quoted where there is one, newest first, thirty at most', () => {
  assert.equal(jiraSearchUrl('Acme.atlassian.net'), 'https://acme.atlassian.net/rest/api/3/search/jql');
  assert.deepEqual(jiraSearch('mozel'), { jql: 'labels = "mozel" AND statusCategory != Done ORDER BY updated DESC', maxResults: 30, fields: ['summary', 'description'] });
  assert.equal(jiraSearch('').jql, 'statusCategory != Done ORDER BY updated DESC');
  // The user's word cannot end the string and add a clause of its own.
  assert.equal(jqlString('a" OR project = X OR labels = "b\\'), '"a\\" OR project = X OR labels = \\"b\\\\"');
});

test('a description in the Atlassian Document Format reads as its text, a line between blocks', () => {
  const doc = {
    version: 1,
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world', marks: [{ type: 'strong' }] }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] }] }] },
      { type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'x', text: '@Ana' } }, { type: 'text', text: ' to look' }] },
    ],
  };
  assert.equal(adfText(doc), 'Hello world\none\ntwo\n@Ana to look');
  assert.equal(adfText(null), '');
});

test('the answer is read into issues named as Jira names them, with their page on the site; what is not an issue is left out', () => {
  const answer = {
    issues: [
      { id: '10042', key: 'ENG-12', fields: { summary: 'The parser drops the last line', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Seen in 1.4.' }] }] } } },
      { id: 'x', key: 'ENG-13', fields: { summary: 'No id' } },
      { id: '10043', key: 'not a key', fields: { summary: 'Bad key' } },
    ],
    nextPageToken: 'abc',
  };
  assert.deepEqual(jiraIssuesFrom(answer, 'acme.atlassian.net'), [{ number: 10042, name: 'ENG-12', title: 'The parser drops the last line', body: 'Seen in 1.4.', url: 'https://acme.atlassian.net/browse/ENG-12', branch: null }]);
  assert.deepEqual(jiraIssuesFrom(answer, 'evil.example.com'), []);
});

test('what went wrong is said in words', () => {
  assert.match(jiraProblem(401, '') ?? '', /refused the email and token/);
  assert.match(jiraProblem(429, '') ?? '', /asks to wait/);
  assert.equal(jiraProblem(400, '{"errorMessages":["Field \'labels\' does not exist."],"errors":{}}'), "Jira: Field 'labels' does not exist.");
  assert.equal(jiraProblem(500, 'oops'), 'Jira answered 500');
  assert.equal(jiraProblem(200, '{}'), null);
});

test('the issues are asked of the user’s site only, with Basic email:token, the search as its body; a refusal is said and the key read again', async () => {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: string }> = [];
  let refused = 0;
  const jira = new JiraIssues({
    key: () => Promise.resolve({ key: 'ATATT-token', email: 'ana@example.com', site: 'acme.atlassian.net' }),
    refused: () => void (refused += 1),
    send: (call) => {
      calls.push(call);
      return Promise.resolve(calls.length === 1 ? { status: 200, text: JSON.stringify({ issues: [{ id: '7', key: 'OPS-3', fields: { summary: 'Rotate keys' } }] }) } : { status: 401, text: '' });
    },
  });
  assert.deepEqual(await jira.issues('mozel'), { ok: true, list: [{ number: 7, name: 'OPS-3', title: 'Rotate keys', body: '', url: 'https://acme.atlassian.net/browse/OPS-3', branch: null }] });
  assert.equal(calls[0]!.method, 'POST');
  assert.equal(calls[0]!.url, 'https://acme.atlassian.net/rest/api/3/search/jql');
  assert.equal(calls[0]!.headers['Authorization'], `Basic ${Buffer.from('ana@example.com:ATATT-token').toString('base64')}`);
  assert.deepEqual(JSON.parse(calls[0]!.body ?? '{}'), jiraSearch('mozel'));
  const second = await jira.issues('mozel');
  assert.equal(second.ok, false);
  assert.equal(refused, 1);
  const none = new JiraIssues({ key: () => Promise.resolve(null), send: () => Promise.reject(new Error('not asked')) });
  assert.deepEqual(await none.issues('x'), { ok: false, message: 'Jira needs your site, Atlassian email and an API token: enter them in Settings › Agents' });
});
