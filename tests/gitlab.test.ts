// GitLab through its own program (main/gitlab.ts), against a stand-in written from glab's documentation
// (tests/fixtures/fake-glab.mjs); the reading of what it prints (shared/gitlab.ts); and the choice of the host by a
// project's origin (main/hosts.ts). Nothing here reaches a host.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitLabRequests } from '../src/main/gitlab.ts';
import { Hosts, type HostRequests } from '../src/main/hosts.ts';
import { isGitLabRemote, mergeRequestFrom } from '../src/shared/gitlab.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-glab.mjs');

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

test('GitLab’s open issues are read with glab, as it prints them', async () => {
  const { lab, calls, folder, store } = glab();
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'issues.json'), JSON.stringify([
    { iid: 7, title: 'Crash on start', description: 'Steps', web_url: 'https://gitlab.com/acme/atlas/-/issues/7', labels: ['agent'], state: 'opened' },
    { iid: 8, title: 'Other', description: '', web_url: 'https://gitlab.com/acme/atlas/-/issues/8', labels: ['docs'], state: 'opened' },
  ]));
  assert.deepEqual(await lab.issues(folder), {
    ok: true,
    list: [
      { number: 7, title: 'Crash on start', body: 'Steps', url: 'https://gitlab.com/acme/atlas/-/issues/7' },
      { number: 8, title: 'Other', body: '', url: 'https://gitlab.com/acme/atlas/-/issues/8' },
    ],
  });
  assert.deepEqual(calls().at(-1), ['issue', 'list', '--per-page', '30', '-F', 'json']);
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
