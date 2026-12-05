#!/usr/bin/env node
// A stand-in for GitHub's command line program, for the tests of a task's pull request
// (tests/pull-request.test.ts, e2e/tasks.spec.ts). No network, no account: what it "opens" is a
// line in a file.
//
// MADE FROM THE PROGRAM'S DOCUMENTATION AND ONE REAL ANSWER. The outer fields of a pull request
// as JSON (number, url, title, state, isDraft, reviewDecision, mergeable, with empty lists of
// checks and reviews) are as the real program printed them for a draft; what a check and a
// review look like inside, what is said when a branch has no pull request, and what the other
// commands print are from its documentation. A caller that passes against this has been shown
// to send the arguments it documents, no more.
//
// It keeps its pull requests by branch in FAKE_GH_STORE/prs.json and writes every call (its
// arguments, the folder, whether prompts were turned off) to FAKE_GH_STORE/calls.jsonl.
// FAKE_GH_CHECKS, FAKE_GH_REVIEWS (JSON lists) and FAKE_GH_REVIEW (a decision) are given to a
// pull request when it is opened.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const STORE = process.env.FAKE_GH_STORE;
if (!STORE) {
  process.stderr.write('FAKE_GH_STORE is not set\n');
  process.exit(2);
}
mkdirSync(STORE, { recursive: true });
const file = path.join(STORE, 'prs.json');
const prs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const save = () => writeFileSync(file, JSON.stringify(prs, null, 1));
const args = process.argv.slice(2);
appendFileSync(path.join(STORE, 'calls.jsonl'), `${JSON.stringify({ args, cwd: process.cwd(), prompts: process.env.GH_PROMPT_DISABLED ?? null })}\n`);

const flag = (name) => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit === undefined ? null : hit.slice(name.length + 3);
};
const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};
const found = (branch) => prs[branch] ?? fail(`no pull requests found for branch "${branch}"`);

// The ways of merging the repository allows, as `repo view --json` names them (FAKE_GH_WAYS: a list of
// squash, merge, rebase; all three when it is not set).
// Open issues with a label, from FAKE_GH_STORE/issues.json (a list of { number, title, body, url, labels, state }).
if (args[0] === 'issue' && args[1] === 'list') {
  const at = args.indexOf('--label');
  const label = at === -1 ? null : args[at + 1];
  const issuesFile = path.join(STORE, 'issues.json');
  const all = existsSync(issuesFile) ? JSON.parse(readFileSync(issuesFile, 'utf8')) : [];
  const open = all.filter((issue) => (issue.state ?? 'open') === 'open' && (label === null || (issue.labels ?? []).includes(label)));
  process.stdout.write(`${JSON.stringify(open.map(({ number, title, body, url }) => ({ number, title, body, url })))}\n`);
  process.exit(0);
}
// A new repository (`repo create <name> --private|--public --source <dir> --remote origin --push`): a bare repository in
// FAKE_GH_STORE/remotes, made the source's origin and pushed to, as the real program does on the host.
if (args[0] === 'repo' && args[1] === 'create') {
  const name = args[2] ?? '';
  const source = args[args.indexOf('--source') + 1];
  if (!/^[\w.-]+$/.test(name) || !source || !args.includes('--push') || args[args.indexOf('--remote') + 1] !== 'origin' || !(args.includes('--private') || args.includes('--public'))) fail('unexpected arguments');
  if (process.env.FAKE_GH_SIGNED_OUT === '1') fail('To get started with GitHub CLI, please run:  gh auth login', 4);
  const bare = path.join(STORE, 'remotes', `${name}.git`);
  mkdirSync(path.dirname(bare), { recursive: true });
  execFileSync('git', ['init', '--quiet', '--bare', bare]);
  execFileSync('git', ['-C', source, 'remote', 'add', 'origin', bare]);
  execFileSync('git', ['-C', source, 'push', '--quiet', '-u', 'origin', 'HEAD']);
  process.stdout.write(`https://github.com/stand-in/${name}\n`);
  process.exit(0);
}
if (args[0] === 'repo' && args[1] === 'view') {
  const ways = process.env.FAKE_GH_WAYS ? process.env.FAKE_GH_WAYS.split(',') : ['squash', 'merge', 'rebase'];
  const all = { squashMergeAllowed: ways.includes('squash'), mergeCommitAllowed: ways.includes('merge'), rebaseMergeAllowed: ways.includes('rebase') };
  const asked = (args[args.indexOf('--json') + 1] ?? '').split(',');
  process.stdout.write(`${JSON.stringify(Object.fromEntries(asked.filter((key) => key in all).map((key) => [key, all[key]])))}\n`);
  process.exit(0);
}
// Who is signed in (FAKE_GH_LOGIN; "me" when it is not set).
if (args[0] === 'api' && args[1] === 'user') {
  process.stdout.write(`${JSON.stringify({ login: process.env.FAKE_GH_LOGIN || 'me' })}\n`);
  process.exit(0);
}
// The comments on the repository's issues and pull requests (FAKE_GH_STORE/issue-comments.json, a list as the API gives
// it), those changed since the time asked.
if (args[0] === 'api' && /^repos\/\{owner\}\/\{repo\}\/issues\/comments(\?|$)/.test(args[1] ?? '')) {
  const kept = path.join(STORE, 'issue-comments.json');
  const since = Date.parse(new URL(args[1], 'https://api.invalid/').searchParams.get('since') ?? '');
  const all = existsSync(kept) ? JSON.parse(readFileSync(kept, 'utf8')) : [];
  process.stdout.write(`${JSON.stringify(all.filter((c) => !Number.isFinite(since) || Date.parse(c.updated_at ?? c.created_at) >= since))}\n`);
  process.exit(0);
}
// One issue or pull request by number, as the API gives it: from issues.json, or a pull request of prs.json.
const byNumber = /^repos\/\{owner\}\/\{repo\}\/(issues|pulls)\/(\d+)$/.exec(args[0] === 'api' ? (args[1] ?? '') : '');
if (byNumber) {
  const number = Number(byNumber[2]);
  const issuesFile = path.join(STORE, 'issues.json');
  const issue = (existsSync(issuesFile) ? JSON.parse(readFileSync(issuesFile, 'utf8')) : []).find((one) => one.number === number);
  const [branch, pull] = Object.entries(prs).find(([, one]) => one.number === number) ?? [];
  if (byNumber[1] === 'pulls') {
    if (!pull) fail('gh: Not Found (HTTP 404)');
    process.stdout.write(`${JSON.stringify({ number, title: pull.title, body: pull.body ?? '', html_url: pull.url, head: { ref: pull.headRefName ?? branch } })}\n`);
  } else if (issue) process.stdout.write(`${JSON.stringify({ number, title: issue.title, body: issue.body ?? '', html_url: issue.url })}\n`);
  else if (pull) process.stdout.write(`${JSON.stringify({ number, title: pull.title, body: pull.body ?? '', html_url: pull.url, pull_request: { url: pull.url } })}\n`);
  else fail('gh: Not Found (HTTP 404)');
  process.exit(0);
}
// A pull request's review threads (FAKE_GH_STORE/threads.json: GraphQL's nodes, shaped as a real answer has them),
// read through `api graphql`, resolved or opened again by its mutations, and written by `api --method=POST` on a pull
// request's comments (a new thread) or on a comment's replies (one more comment in its thread).
const threadsFile = path.join(STORE, 'threads.json');
const threads = () => (existsSync(threadsFile) ? JSON.parse(readFileSync(threadsFile, 'utf8')) : []);
const saveThreads = (list) => writeFileSync(threadsFile, JSON.stringify(list, null, 1));
// A value given as `-F key=value`, `-f key=value`, `--field=key=value` or `--raw-field=key=value`.
const field = (key) => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const pair = arg === '-F' || arg === '-f' ? args[i + 1] : /^--(raw-)?field=/.test(arg) ? arg.replace(/^--(raw-)?field=/, '') : null;
    if (pair && pair.startsWith(`${key}=`)) return pair.slice(key.length + 1);
  }
  return null;
};
if (args[0] === 'api' && args[1] === 'graphql') {
  const query = field('query') ?? '';
  if (/resolveReviewThread|unresolveReviewThread/.test(query)) {
    const list = threads();
    const thread = list.find((one) => one.id === field('id'));
    if (!thread) fail('gh: Could not resolve to a node with the global id');
    thread.isResolved = !/unresolveReviewThread/.test(query);
    saveThreads(list);
    process.stdout.write(`${JSON.stringify({ data: { [thread.isResolved ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: thread.id, isResolved: thread.isResolved } } } })}\n`);
    process.exit(0);
  }
  if (/reviewThreads/.test(query)) {
    process.stdout.write(`${JSON.stringify({ data: { repository: { pullRequest: { headRefOid: 'c0ffee'.padEnd(40, '0'), reviewThreads: { nodes: threads() } } } } })}\n`);
    process.exit(0);
  }
  fail('gh: a query this stand-in does not know');
}
if (args[0] === 'api' && args[1] === '--method=POST') {
  const target = args[2] ?? '';
  const list = threads();
  const next = list.reduce((most, one) => Math.max(most, ...one.comments.nodes.map((c) => c.databaseId)), 1000) + 1;
  const comment = { databaseId: next, body: field('body') ?? '', createdAt: '2026-11-19T12:00:00Z', author: { login: 'you' } };
  const reply = /^repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/comments\/(\d+)\/replies$/.exec(target);
  if (reply) {
    const thread = list.find((one) => one.comments.nodes.some((c) => String(c.databaseId) === reply[1]));
    if (!thread) fail('gh: Not Found (HTTP 404)');
    thread.comments.nodes.push(comment);
  } else if (/^repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/comments$/.test(target)) {
    if (!field('commit_id') || !field('path') || !field('line')) fail('gh: Validation Failed (HTTP 422)');
    list.push({ id: `PRRT_stand${next}`, isResolved: false, isOutdated: false, path: field('path'), line: Number(field('line')), startLine: field('start_line') ? Number(field('start_line')) : null, diffSide: field('side') ?? 'RIGHT', comments: { nodes: [comment] } });
  } else fail('gh: Not Found (HTTP 404)');
  saveThreads(list);
  process.stdout.write(`${JSON.stringify({ id: next })}\n`);
  process.exit(0);
}
// The comments of a pull request's reviews on lines (FAKE_GH_STORE/comments.json, a list; none when it is not there).
if (args[0] === 'api' && /^repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/comments$/.test(args[1] ?? '')) {
  const kept = path.join(STORE, 'comments.json');
  process.stdout.write(`${existsSync(kept) ? readFileSync(kept, 'utf8').trim() : '[]'}\n`);
  process.exit(0);
}
if (args[0] !== 'pr') fail(`unknown command "${args[0]}" for "gh"`);
switch (args[1]) {
  case 'create': {
    const head = flag('head');
    if (!head) fail('could not determine the head branch');
    if (prs[head]) fail(`a pull request for branch "${head}" into branch "${prs[head].base}" already exists`);
    const number = Object.keys(prs).length + 1;
    prs[head] = {
      number,
      url: `https://github.example/acme/atlas/pull/${number}`,
      title: flag('title') ?? '',
      body: flag('body') ?? '',
      base: flag('base'),
      state: 'OPEN',
      isDraft: args.includes('--draft'),
      reviewDecision: process.env.FAKE_GH_REVIEW ?? '',
      mergeable: 'MERGEABLE',
      statusCheckRollup: JSON.parse(process.env.FAKE_GH_CHECKS ?? '[]'),
      reviews: JSON.parse(process.env.FAKE_GH_REVIEWS ?? '[]'),
    };
    save();
    process.stdout.write(`${prs[head].url}\n`);
    break;
  }
  case 'list': {
    // Every pull request it keeps, the newest first, with the fields asked for (as `gh pr list --json` prints them).
    const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
    // With --label, only the open ones that have it (a rule's look).
    const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : null;
    // With --state open, the open ones; with --search review-requested:@me, those whose review is asked of who is
    // signed in (FAKE_GH_LOGIN, "me"), as their reviewRequests name them.
    const open = args.includes('--state') && args[args.indexOf('--state') + 1] === 'open';
    const search = args.includes('--search') ? args[args.indexOf('--search') + 1] : null;
    const me = process.env.FAKE_GH_LOGIN || 'me';
    const all = Object.values(prs)
      .filter((pr) => label === null || ((pr.labels ?? []).includes(label) && (pr.state ?? 'OPEN') === 'OPEN'))
      .filter((pr) => !open || (pr.state ?? 'OPEN') === 'OPEN')
      .filter((pr) => search !== 'review-requested:@me' || (pr.reviewRequests ?? []).includes(me))
      .sort((a, b) => b.number - a.number);
    process.stdout.write(`${JSON.stringify(all.map((pr) => Object.fromEntries(fields.map((field) => [field, pr[field]]))))}\n`);
    break;
  }
  case 'edit': {
    // Only the base is changed here (a stacked task's, once the one below has landed).
    const pr = found(args[2]);
    const base = flag('base');
    if (base) pr.base = base;
    save();
    process.stdout.write(`${pr.url}\n`);
    break;
  }
  case 'view': {
    const pr = found(args[2]);
    const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
    process.stdout.write(`${JSON.stringify(Object.fromEntries(fields.map((field) => [field, pr[field]])))}\n`);
    break;
  }
  case 'ready': {
    const pr = found(args[2]);
    pr.isDraft = false;
    save();
    process.stdout.write(`Pull request #${pr.number} is marked as "ready for review"\n`);
    break;
  }
  case 'merge': {
    const pr = found(args[2]);
    if (pr.isDraft) fail(`Pull request #${pr.number} is still a draft`);
    const way = ['--squash', '--merge', '--rebase'].find((option) => args.includes(option));
    if (!way) fail('--merge, --rebase, or --squash required when not running interactively');
    pr.state = 'MERGED';
    save();
    process.stdout.write(`${way === '--squash' ? 'Squashed and merged' : way === '--rebase' ? 'Rebased and merged' : 'Merged'} pull request #${pr.number}\n`);
    break;
  }
  default:
    fail(`unknown command "${args[1]}" for "gh pr"`);
}
