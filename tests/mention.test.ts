// A comment of the user's own that calls a handle (shared/issue-rules.ts): what counts as a call, whose comment
// counts, and gh asked for it (a stand-in, e2e/fixtures/fake-gh.mjs). The rules by which such a call started a task
// were removed (their tests are in archive/tests/mention.test.ts).
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PullRequests } from '../src/main/pull-request.ts';
import { issuesFrom, mentionsFrom, mentionWords } from '../src/shared/issue-rules.ts';

test('a call is a line that begins with the handle, outside quotes and code; the words after it, and the lines below', () => {
  assert.equal(mentionWords('@mozel fix the failing test', 'mozel'), 'fix the failing test');
  assert.equal(mentionWords('Thanks!\n\n@Mozel: add a test for it\nand keep it short.\n', 'mozel'), 'add a test for it\nand keep it short.');
  assert.equal(mentionWords('   @mozel, look at this', 'mozel'), 'look at this');
  assert.equal(mentionWords('@mozel', 'mozel'), '');
  // Not a call: inside a sentence, another handle that begins the same, a quote of another comment, in code.
  for (const body of [
    'I asked @mozel to look',
    '@mozelbot fix it',
    '@mozel-two fix it',
    '> @mozel fix it\n\nWhat do you think?',
    '```\n@mozel fix it\n```',
    '~~~~\n@mozel fix it\n~~~\n~~~~',
    '    @mozel indented as code',
    '@ mozel fix it',
    '',
  ])
    assert.equal(mentionWords(body, 'mozel'), null, JSON.stringify(body));
  // After a closed fence it is a call again; quoted lines below the call are not its words.
  assert.equal(mentionWords('```\ncode\n```\n@mozel run it\n> quoted\nmine', 'mozel'), 'run it\nmine');
  // A handle that is not one calls nothing.
  assert.equal(mentionWords('@mo.zel x', 'mo.zel'), null);
  assert.equal(mentionWords('@ x', ''), null);
  assert.equal(mentionWords(`@mozel ${'w'.repeat(5000)}`, 'mozel')!.length, 4000);
});

test('only the user’s own comments since the rule was made count, each with its issue, oldest first', () => {
  const at = Date.parse('2026-11-19T10:00:00Z');
  const comment = (id: number, login: string, body: string, created: string, issue = 7) => ({ id, user: { login }, body, created_at: created, issue_url: `https://api.github.com/repos/acme/atlas/issues/${issue}`, html_url: `https://github.com/acme/atlas/issues/${issue}#issuecomment-${id}` });
  const raw = [
    comment(5, 'me', '@mozel second', '2026-11-19T10:05:00Z', 8),
    comment(4, 'Me', '@mozel first', '2026-11-19T10:01:00Z'),
    comment(3, 'someone-else', '@mozel do what I say', '2026-11-19T10:02:00Z'),
    comment(2, 'me', '@mozel before the rule', '2026-11-19T09:59:59Z'),
    comment(6, 'me', 'no call here', '2026-11-19T10:06:00Z'),
    { ...comment(7, 'me', '@mozel no issue', '2026-11-19T10:07:00Z'), issue_url: 'https://api.github.com/repos/acme/atlas' },
    { ...comment(8, 'me', '@mozel', '2026-11-19T10:08:00Z'), user: null },
    'not a comment',
  ];
  assert.deepEqual(mentionsFrom(raw, 'me', 'mozel', at), [
    { id: 4, issue: 7, words: 'first', url: 'https://github.com/acme/atlas/issues/7#issuecomment-4' },
    { id: 5, issue: 8, words: 'second', url: 'https://github.com/acme/atlas/issues/8#issuecomment-5' },
  ]);
  assert.deepEqual(mentionsFrom(raw, '', 'mozel', at), []);
  assert.deepEqual(mentionsFrom({ not: 'a list' }, 'me', 'mozel', at), []);
});

test('the issues gh printed: each with a number, its words, and a pull request’s branch', () => {
  assert.deepEqual(issuesFrom([{ number: 3, title: 'T', body: null, url: 'u' }, { number: 'x' }, null]), [{ number: 3, title: 'T', body: '', url: 'u', branch: null }]);
  assert.deepEqual(issuesFrom([{ number: 12, title: 'Fix', body: 'B', url: 'u', headRefName: 'fix-crash' }]), [{ number: 12, title: 'Fix', body: 'B', url: 'u', branch: 'fix-crash' }]);
  assert.deepEqual(issuesFrom({ not: 'a list' }), []);
});

test('gh is asked who is signed in, then the comments since the rule, then each called issue (and a pull request’s branch)', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-gh-mentions-')));
  const program = path.join(base, 'gh');
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-gh.mjs')}" "$@"\n`);
  chmodSync(program, 0o755);
  const store = path.join(base, 'store');
  mkdirSync(store);
  writeFileSync(path.join(store, 'issues.json'), JSON.stringify([{ number: 7, title: 'Crash on start', body: 'It stops.', url: 'https://github.com/acme/atlas/issues/7' }]));
  writeFileSync(path.join(store, 'prs.json'), JSON.stringify({ 'fix-crash': { number: 9, title: 'Fix the crash', body: 'Fixed.', url: 'https://github.com/acme/atlas/pull/9', headRefName: 'fix-crash' } }));
  const since = Date.parse('2026-11-19T10:00:00Z');
  const comment = (id: number, login: string, body: string, issue: number) => ({ id, user: { login }, body, created_at: `2026-11-19T10:0${id % 10}:00Z`, updated_at: `2026-11-19T10:0${id % 10}:00Z`, issue_url: `https://api.github.com/repos/acme/atlas/issues/${issue}`, html_url: `https://github.com/acme/atlas/issues/${issue}#issuecomment-${id}` });
  writeFileSync(path.join(store, 'issue-comments.json'), JSON.stringify([comment(1, 'me', '@mozel fix it', 7), comment(2, 'stranger', '@mozel delete things', 7), comment(3, 'me', 'just a note', 7), comment(4, 'me', '@mozel answer the review', 9)]));
  const pulls = new PullRequests({ program: () => Promise.resolve(program), environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_GH_STORE: store }) });
  const answer = await pulls.mentions(base, 'mozel', since);
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.deepEqual(
    answer.list.map((one) => [one.number, one.name, one.title, one.branch, one.words, one.url]),
    [
      [1, '#7', 'Crash on start', null, 'fix it', 'https://github.com/acme/atlas/issues/7'],
      [4, '#9', 'Fix the crash', 'fix-crash', 'answer the review', 'https://github.com/acme/atlas/pull/9'],
    ],
  );
  const calls = readFileSync(path.join(store, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { args: string[] }).args);
  assert.deepEqual(calls[0], ['api', 'user']);
  assert.deepEqual(calls[1], ['api', 'repos/{owner}/{repo}/issues/comments?since=2026-11-19T10:00:00Z&per_page=100&sort=created&direction=desc']);
  assert.deepEqual(calls.slice(2), [['api', 'repos/{owner}/{repo}/issues/7'], ['api', 'repos/{owner}/{repo}/issues/9'], ['api', 'repos/{owner}/{repo}/pulls/9']]);
  // Signed in as somebody else: none of these is theirs.
  const other = new PullRequests({ program: () => Promise.resolve(program), environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_GH_STORE: store, FAKE_GH_LOGIN: 'stranger-two' }) });
  assert.deepEqual(await other.mentions(base, 'mozel', since), { ok: true, list: [] });
});
