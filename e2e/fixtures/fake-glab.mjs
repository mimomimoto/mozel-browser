#!/usr/bin/env node
// A stand-in for GitLab's program (`glab`), for the tests. It keeps its merge requests by source branch in
// FAKE_GLAB_STORE/mrs.json and reads issues from FAKE_GLAB_STORE/issues.json, and writes every call (its arguments,
// the folder) to FAKE_GLAB_STORE/calls.jsonl. What it prints with `-F json` carries the fields of GitLab's API that
// glab prints (iid, title, description, state, draft, source_branch, target_branch, web_url, labels,
// detailed_merge_status, head_pipeline): written from glab's and GitLab's documentation, not recorded from a real glab.
// `glab api` answers who is signed in (FAKE_GLAB_LOGIN, else me), the project's events (FAKE_GLAB_STORE/events.json,
// the newest first) and one issue or merge request by its iid; the endpoint is taken as written (the real glab fills
// `:fullpath` itself).

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const STORE = process.env.FAKE_GLAB_STORE;
if (!STORE) {
  process.stderr.write('FAKE_GLAB_STORE is not set\n');
  process.exit(2);
}
mkdirSync(STORE, { recursive: true });
appendFileSync(path.join(STORE, 'calls.jsonl'), `${JSON.stringify({ args, cwd: process.cwd() })}\n`);
const file = path.join(STORE, 'mrs.json');
const mrs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const save = () => writeFileSync(file, JSON.stringify(mrs));
const fail = (words) => {
  process.stderr.write(`${words}\n`);
  process.exit(1);
};
const flag = (name) => {
  const joined = args.find((arg) => arg.startsWith(`--${name}=`));
  if (joined) return joined.slice(name.length + 3);
  const at = args.indexOf(`--${name}`);
  return at === -1 ? null : (args[at + 1] ?? null);
};
const found = (key) => Object.values(mrs).find((mr) => mr.source_branch === key || String(mr.iid) === key) ?? fail(`no open merge request available for "${key}"`);

if (args[0] === 'issue' && args[1] === 'list') {
  const label = flag('label');
  const issuesFile = path.join(STORE, 'issues.json');
  const all = existsSync(issuesFile) ? JSON.parse(readFileSync(issuesFile, 'utf8')) : [];
  process.stdout.write(`${JSON.stringify(all.filter((issue) => (issue.state ?? 'opened') === 'opened' && (label === null || (issue.labels ?? []).includes(label))))}\n`);
  process.exit(0);
}
if (args[0] === 'api') {
  const endpoint = args[1] ?? '';
  const [where, query = ''] = endpoint.split('?');
  const json = (value) => {
    process.stdout.write(`${JSON.stringify(value)}\n`);
    process.exit(0);
  };
  const read = (name) => (existsSync(path.join(STORE, name)) ? JSON.parse(readFileSync(path.join(STORE, name), 'utf8')) : []);
  if (where === 'user') json({ id: 1, username: process.env.FAKE_GLAB_LOGIN ?? 'me' });
  if (where === 'projects/:fullpath/events') {
    const asked = new URLSearchParams(query);
    if (asked.get('action') !== 'commented' || asked.get('target_type') !== 'note') fail('400 Bad Request');
    json(read('events.json').sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)));
  }
  const issue = /^projects\/:fullpath\/issues\/(\d+)$/.exec(where);
  if (issue) json(read('issues.json').find((one) => String(one.iid) === issue[1]) ?? fail('404 Not Found'));
  const mr = /^projects\/:fullpath\/merge_requests\/(\d+)$/.exec(where);
  if (mr) json(Object.values(mrs).find((one) => String(one.iid) === mr[1]) ?? fail('404 Not Found'));
  fail('404 Not Found');
}
if (args[0] !== 'mr') fail(`unknown command "${args[0] ?? ''}" for "glab"`);
switch (args[1]) {
  case 'create': {
    const source = flag('source-branch');
    if (!source) fail('source branch is required');
    if (mrs[source]) fail('Another open merge request already exists for this source branch');
    const iid = Object.keys(mrs).length + 1;
    mrs[source] = {
      iid,
      title: flag('title') ?? '',
      description: flag('description') ?? '',
      state: 'opened',
      draft: args.includes('--draft'),
      source_branch: source,
      target_branch: flag('target-branch'),
      web_url: `https://gitlab.example/acme/atlas/-/merge_requests/${iid}`,
      labels: [],
      detailed_merge_status: 'mergeable',
      head_pipeline: { status: process.env.FAKE_GLAB_PIPELINE ?? 'success', web_url: `https://gitlab.example/acme/atlas/-/pipelines/${iid}` },
    };
    save();
    process.stdout.write(`${mrs[source].web_url}\n`);
    break;
  }
  case 'view':
    process.stdout.write(`${JSON.stringify(found(args[2]))}\n`);
    break;
  case 'list': {
    // --all: every one, the newest first; otherwise the open ones, with the label when one is named (as a rule asks).
    const label = flag('label');
    const all = Object.values(mrs)
      .filter((mr) => args.includes('--all') || (mr.state === 'opened' && (label === null || (mr.labels ?? []).includes(label))))
      .sort((a, b) => b.iid - a.iid);
    process.stdout.write(`${JSON.stringify(all)}\n`);
    break;
  }
  case 'update': {
    const mr = found(args[2]);
    const target = flag('target-branch');
    if (target) mr.target_branch = target;
    if (args.includes('--ready')) mr.draft = false;
    save();
    process.stdout.write(`${mr.web_url}\n`);
    break;
  }
  case 'merge': {
    const mr = found(args[2]);
    mr.state = 'merged';
    mr.squashed = args.includes('--squash');
    save();
    process.stdout.write(`Merged ${mr.web_url}\n`);
    break;
  }
  default:
    fail(`unknown command "${args[1] ?? ''}" for "glab mr"`);
}
