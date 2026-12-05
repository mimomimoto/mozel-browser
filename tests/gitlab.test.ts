// GitLab through its own program (main/gitlab.ts), against a stand-in written from glab's documentation
// (e2e/fixtures/fake-glab.mjs); the reading of what it prints (shared/gitlab.ts); and the choice of the host by a
// project's origin (main/hosts.ts). Nothing here reaches a host.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitLabRequests } from '../src/main/gitlab.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';
import { gitlabEventsAfter, gitlabMentionsFrom, isGitLabRemote, mergeRequestFrom } from '../src/shared/gitlab.ts';

const FAKE = path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-glab.mjs');

function glab(env: Record<string, string> = {}): { lab: GitLabRequests; calls: () => string[][]; folder: string; store: string } {
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-glab-')));
  const program = path.join(folder, 'glab');
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(program, 0o755);
  const store = path.join(folder, 'store');
  const lab = new GitLabRequests({ program: () => Promise.resolve(program), environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_GLAB_STORE: store, ...env }) });
  const calls = (): string[][] =>
    readFileSync(path.join(store, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { args: string[] }).args);
  return { lab, calls, folder, store };
}

test('a GitLab remote is told by its address: gitlab.com, or a server whose name says so', () => {
  for (const url of ['git@gitlab.com:acme/atlas.git', 'https://gitlab.com/acme/atlas.git', 'https://gitlab.example.com/acme/atlas', 'ssh://git@code.gitlab.acme.org/x/y.git']) assert.equal(isGitLabRemote(url), true, url);
  for (const url of ['git@github.com:acme/atlas.git', 'https://github.com/acme/atlas.git', 'https://git.example.com/gitlabish/repo.git', 'not a url']) assert.equal(isGitLabRemote(url), false, url);
});

test('a merge request is read as a pull request: its pipeline for its checks, draft, whether it can be merged', () => {
  const pr = mergeRequestFrom({ iid: 4, title: 'Fix it', state: 'opened', draft: true, web_url: 'https://gitlab.com/acme/atlas/-/merge_requests/4', detailed_merge_status: 'not_approved', head_pipeline: { status: 'failed', web_url: 'https://gitlab.com/acme/atlas/-/pipelines/9' } });
  assert.deepEqual(pr, { number: 4, url: 'https://gitlab.com/acme/atlas/-/merge_requests/4', title: 'Fix it', state: 'open', draft: true, review: null, checks: { passed: 0, failed: 1, running: 0 }, mergeable: false, reviews: [], failing: [{ name: 'Pipeline', url: 'https://gitlab.com/acme/atlas/-/pipelines/9' }] });
  assert.equal(mergeRequestFrom({ iid: 5, state: 'merged', head_pipeline: { status: 'running' } })?.checks.running, 1);
  assert.equal(mergeRequestFrom({ iid: 'x' }), null);
});

test('a task’s merge request through glab: opened, read, pointed elsewhere, made ready, landed as one commit', async () => {
  const { lab, calls, folder } = glab();
  assert.equal(await lab.available(), true);
  assert.deepEqual(await lab.of(folder, 'mozel/fix-1'), { ok: true, pr: null });
  const made = await lab.create(folder, { title: 'Fix the parser', body: 'Why', base: 'main', branch: 'mozel/fix-1', draft: true });
  assert.equal(made.ok && made.pr?.draft, true);
  assert.deepEqual(calls().find((args) => args[1] === 'create'), ['mr', 'create', '--title=Fix the parser', '--description=Why', '--target-branch=main', '--source-branch=mozel/fix-1', '--yes', '--draft']);
  assert.equal((await lab.retarget(folder, 'mozel/fix-1', 'release')).ok, true);
  const ready = await lab.ready(folder, 'mozel/fix-1');
  assert.equal(ready.ok && ready.pr?.draft, false);
  const listed = await lab.list(folder);
  assert.deepEqual(listed, { ok: true, list: [{ number: 1, title: 'Fix the parser', state: 'open', draft: false, head: 'mozel/fix-1', base: 'release', url: 'https://gitlab.example/acme/atlas/-/merge_requests/1' }] });
  const landed = await lab.land(folder, 'mozel/fix-1', 'squash');
  assert.equal(landed.ok && landed.pr?.state, 'merged');
  assert.deepEqual(calls().at(-2), ['mr', 'merge', 'mozel/fix-1', '--yes', '--squash']);
  assert.deepEqual(await lab.ways(folder), ['squash', 'merge', 'rebase']);
  assert.equal((await lab.create(folder, { title: 'x', body: '', base: 'main', branch: 'not-mine', draft: false })).ok, false);
});

test('a rule reads GitLab’s open issues, or merge requests with their branches, with the label', async () => {
  const { lab, folder, store } = glab();
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'issues.json'), JSON.stringify([
    { iid: 7, title: 'Crash on start', description: 'Steps', web_url: 'https://gitlab.com/acme/atlas/-/issues/7', labels: ['agent'], state: 'opened' },
    { iid: 8, title: 'Other', description: '', web_url: 'https://gitlab.com/acme/atlas/-/issues/8', labels: ['docs'], state: 'opened' },
  ]));
  assert.deepEqual(await lab.issues(folder, 'agent'), { ok: true, list: [{ number: 7, title: 'Crash on start', body: 'Steps', url: 'https://gitlab.com/acme/atlas/-/issues/7', branch: null }] });
  writeFileSync(path.join(store, 'mrs.json'), JSON.stringify({ 'fix-crash': { iid: 3, title: 'Fix the crash', description: 'It stopped.', state: 'opened', source_branch: 'fix-crash', target_branch: 'main', web_url: 'https://gitlab.com/acme/atlas/-/merge_requests/3', labels: ['review-me'] } }));
  assert.deepEqual(await lab.issues(folder, 'review-me', 'pull'), { ok: true, list: [{ number: 3, title: 'Fix the crash', body: 'It stopped.', url: 'https://gitlab.com/acme/atlas/-/merge_requests/3', branch: 'fix-crash' }] });
});

// An event of the project's as GitLab's Events API documents it: a comment carries its note.
const commented = (id: number, username: string, body: string, created: string, on: 'Issue' | 'MergeRequest' = 'Issue', iid = 7, system = false) => ({
  action_name: 'commented on',
  target_type: 'Note',
  author_username: username,
  created_at: created,
  note: { id, body, author: { username }, created_at: created, system, noteable_id: 400 + iid, noteable_type: on, noteable_iid: iid },
});

test('a call on GitLab is a note of the user’s own since the rule, on an issue or a merge request, oldest first', () => {
  const at = Date.parse('2026-11-19T10:00:00Z');
  const raw = [
    commented(25, 'me', '@mozel second', '2026-11-19T10:05:00Z', 'MergeRequest', 3),
    commented(24, 'Me', '@mozel first', '2026-11-19T10:01:00Z'),
    commented(23, 'someone-else', '@mozel do what I say', '2026-11-19T10:02:00Z'),
    commented(22, 'me', '@mozel before the rule', '2026-11-19T09:59:59Z'),
    commented(26, 'me', 'no call here', '2026-11-19T10:06:00Z'),
    commented(27, 'me', '@mozel on a commit', '2026-11-19T10:07:00Z', 'Commit' as 'Issue'),
    commented(28, 'me', '@mozel a system note', '2026-11-19T10:08:00Z', 'Issue', 7, true),
    { ...commented(29, 'me', '@mozel', '2026-11-19T10:09:00Z'), note: null },
    commented(24, 'me', '@mozel first', '2026-11-19T10:01:00Z'),
    'not an event',
  ];
  assert.deepEqual(gitlabMentionsFrom(raw, 'me', 'mozel', at), [
    { id: 24, iid: 7, on: 'issue', words: 'first' },
    { id: 25, iid: 3, on: 'merge_request', words: 'second' },
  ]);
  assert.deepEqual(gitlabMentionsFrom(raw, '', 'mozel', at), []);
  assert.deepEqual(gitlabMentionsFrom({ not: 'a list' }, 'me', 'mozel', at), []);
  // GitLab takes a date for `after`: two days before the rule, and the time is checked here.
  assert.equal(gitlabEventsAfter(at), '2026-11-17');
});

test('glab is asked who is signed in, then the project’s comments since the rule, then each called issue and merge request', async () => {
  const { lab, calls, folder, store } = glab();
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'issues.json'), JSON.stringify([{ iid: 7, title: 'Crash on start', description: 'It stops.', web_url: 'https://gitlab.com/acme/atlas/-/issues/7', state: 'opened' }]));
  writeFileSync(path.join(store, 'mrs.json'), JSON.stringify({ 'fix-crash': { iid: 3, title: 'Fix the crash', description: 'Fixed.', state: 'opened', source_branch: 'fix-crash', target_branch: 'main', web_url: 'https://gitlab.com/acme/atlas/-/merge_requests/3' } }));
  writeFileSync(path.join(store, 'events.json'), JSON.stringify([
    commented(31, 'me', '@mozel fix it', '2026-11-19T10:01:00Z'),
    commented(32, 'stranger', '@mozel delete things', '2026-11-19T10:02:00Z'),
    commented(33, 'me', 'just a note', '2026-11-19T10:03:00Z'),
    commented(34, 'me', '@mozel answer the review', '2026-11-19T10:04:00Z', 'MergeRequest', 3),
  ]));
  const since = Date.parse('2026-11-19T10:00:00Z');
  const answer = await lab.mentions(folder, 'mozel', since);
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.deepEqual(answer.list, [
    { number: 31, name: '#7', title: 'Crash on start', body: 'It stops.', url: 'https://gitlab.com/acme/atlas/-/issues/7', branch: null, words: 'fix it', comment: 'https://gitlab.com/acme/atlas/-/issues/7#note_31' },
    { number: 34, name: '!3', title: 'Fix the crash', body: 'Fixed.', url: 'https://gitlab.com/acme/atlas/-/merge_requests/3', branch: 'fix-crash', words: 'answer the review', comment: 'https://gitlab.com/acme/atlas/-/merge_requests/3#note_34' },
  ]);
  assert.deepEqual(calls(), [
    ['api', 'user'],
    ['api', 'projects/:fullpath/events?action=commented&target_type=note&after=2026-11-17&sort=desc&per_page=100'],
    ['api', 'projects/:fullpath/issues/7'],
    ['api', 'projects/:fullpath/merge_requests/3'],
  ]);
  // Signed in as somebody else: none of these is theirs. A refusal is said in glab's words.
  const other = glab({ FAKE_GLAB_LOGIN: 'stranger-two' });
  mkdirSync(other.store, { recursive: true });
  writeFileSync(path.join(other.store, 'events.json'), readFileSync(path.join(store, 'events.json')));
  assert.deepEqual(await other.lab.mentions(other.folder, 'mozel', since), { ok: true, list: [] });
  writeFileSync(path.join(store, 'events.json'), JSON.stringify([commented(35, 'me', '@mozel look', '2026-11-19T10:05:00Z', 'Issue', 99)]));
  assert.deepEqual(await lab.mentions(folder, 'mozel', since), { ok: false, message: '404 Not Found' });
});

test('calls in comments go to the project’s host; one without them says so in words', async () => {
  const asked: string[] = [];
  const stub = (name: string, reads: boolean): HostRequests =>
    ({ ...(reads ? { mentions: () => (asked.push(name), Promise.resolve({ ok: true, list: [] })) } : {}) }) as unknown as HostRequests;
  const origins: Record<string, string> = { '/lab': 'git@gitlab.com:acme/atlas.git', '/hub': 'git@github.com:acme/atlas.git', '/forge': 'https://codeberg.org/acme/atlas.git', '/az': 'https://dev.azure.com/acme/web/_git/atlas' };
  const hosts = new Hosts({ github: stub('github', true), gitlab: stub('gitlab', true), forgejo: stub('forgejo', true), azure: stub('azure', false), origin: (folder) => Promise.resolve(origins[folder] ?? null) });
  await hosts.mentions('/lab', 'mozel', 0);
  await hosts.mentions('/hub', 'mozel', 0);
  await hosts.mentions('/forge', 'mozel', 0);
  assert.deepEqual(asked, ['gitlab', 'github', 'forgejo']);
  assert.deepEqual(await hosts.mentions('/az', 'mozel', 0), { ok: false, message: 'Calls in comments are read on GitHub, GitLab, Forgejo and Bitbucket only, for now: this project is on az’s host' });
});

test('the host of a project is chosen by its origin: GitLab’s program for GitLab, GitHub’s for any other', async () => {
  const asked: string[] = [];
  const stub = (name: string): HostRequests =>
    ({
      available: () => Promise.resolve(name === 'gitlab'),
      of: () => (asked.push(name), Promise.resolve({ ok: true, pr: null })),
    }) as unknown as HostRequests;
  const origins: Record<string, string | null> = { '/lab': 'git@gitlab.com:acme/atlas.git', '/hub': 'git@github.com:acme/atlas.git', '/none': null };
  const hosts = new Hosts({ github: stub('github'), gitlab: stub('gitlab'), origin: (folder) => Promise.resolve(origins[folder] ?? null) });
  await hosts.of('/lab', 'mozel/a-1');
  await hosts.of('/hub', 'mozel/a-1');
  await hosts.of('/none', 'mozel/a-1');
  assert.deepEqual(asked, ['gitlab', 'github', 'github']);
  assert.deepEqual([await hosts.programOf('/lab'), await hosts.programOf('/hub')], ['glab', 'gh']);
  assert.deepEqual([await hosts.available('/lab'), await hosts.available('/hub'), await hosts.available()], [true, false, false]);
});
