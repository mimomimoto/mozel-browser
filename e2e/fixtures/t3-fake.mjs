// A stand-in for T3 Code's server (T3 Code 0.1.11) in Mozel's tests, built from recorded traffic of the real one
// (tests/fixtures/t3/frames-*.jsonl: three real runs on Claude Haiku, every frame both ways) and never from memory.
//
// It speaks what Mozel uses of the real server: the descriptor (`/.well-known/t3/environment`), the token exchange
// (`/oauth/token`, a pairing link's one-time token for a DPoP- or bearer-bound access token, and its renewal), the
// socket's ticket, the socket itself (`/ws?orchestrationProtocol=2&wsTicket=…`, Effect RPC as JSON text frames:
// Request, Chunk + Ack, Exit, Ping/Pong, Interrupt), `subscribeServerConfig`, `orchestration.subscribeShell`,
// `orchestration.subscribeThread` (a snapshot made from the entities so far, or the events after a sequence),
// `orchestration.dispatchCommand`, `orchestration.launchThread`, `orchestration.getTurnItem` and the thread history
// pages over HTTP. Runs are the recorded ones played again: their events, with fresh ids for each new run (every UUID
// and provider id of the recording is replaced by one of its own, in every encoding it appears in), the user's words
// put where the recording had its own; and, where a test asks (`nextAnswer`), its own answer put where the recorded
// prose run (frames-long.jsonl, a plain answer streamed in pieces) had the agent's.
//
// What happens is kept for the test (`commands`: every command and launch received), and the test drives "another
// client of T3's" through `control` (a message sent elsewhere, an approval that waits, a quit, a dropped socket).

import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const here = path.join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 't3');

function recording(name) {
  const frames = readFileSync(path.join(here, `frames-${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line);
      return { dir: row.dir, at: row.at ?? row.ms ?? 0, frame: JSON.parse(row.data) };
    });
  const requests = new Map(frames.filter((one) => one.dir === 'out' && one.frame._tag === 'Request').map((one) => [one.frame.id, one.frame]));
  const of = (tag) => [...requests.values()].find((one) => one.tag === tag);
  const shellId = of('orchestration.subscribeShell')?.id;
  const thread = of('orchestration.subscribeThread');
  const timeline = [];
  for (const one of frames) {
    if (one.dir !== 'in' || one.frame._tag !== 'Chunk') continue;
    const stream = one.frame.requestId === shellId ? 'shell' : one.frame.requestId === thread?.id ? 'thread' : null;
    if (stream) for (const value of one.frame.values) timeline.push({ at: one.at, stream, value });
  }
  return { timeline, threadId: thread?.payload.threadId ?? null, launch: of('orchestration.launchThread')?.payload ?? null };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const NATIVE = /\b(toolu|msg)_[A-Za-z0-9]+/g;
/** A thread's fields that only a client's command or its launch sets (never a run): a played recording leaves them as they are. */
const OWN_FIELDS = ['title', 'settledOverride', 'settledAt', 'archivedAt', 'pinnedAt', 'pinOrderKey', 'snoozedUntil', 'snoozedAt', 'autoSettleDisabledAt', 'lastVisitedAt', 'worktreePath', 'branch', 'tags', 'issues', 'linkedPullRequest', 'lineage', 'forkedFrom', 'creationSource'];
const ORDINAL = /ordinal((?::)|(?:%(?:25)*3A))(\d+)(?![0-9])/g;

/**
 * The recorded values of a run made into another run: its UUIDs (but the thread's and the project's, which `keep` maps)
 * and the provider's ids replaced by fresh ones, its ordinal by `ordinal`, its times moved to now. With `answer`, the
 * agent's words too: each recorded piece of the answer (T3 streams it as a growing text, `streaming: true` until the
 * last) becomes the same share of `answer`, and the whole of it where the recording had the whole; `answerLen` is the
 * recorded answer's length.
 */
function freshen(values, { keep, ordinal, shift, words, answer, answerLen, attachments, context }) {
  const fresh = new Map();
  let text = JSON.stringify(values);
  text = text.replace(UUID, (id) => {
    if (keep.has(id)) return keep.get(id);
    if (!fresh.has(id)) fresh.set(id, randomUUID());
    return fresh.get(id);
  });
  text = text.replace(NATIVE, (id) => {
    if (!fresh.has(id)) fresh.set(id, `${id.split('_')[0]}_${randomBytes(9).toString('hex')}`);
    return fresh.get(id);
  });
  if (ordinal !== null) text = text.replace(ORDINAL, (_all, sep) => `ordinal${sep}${ordinal}`);
  const out = JSON.parse(text);
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string' && /At$/.test(key) && !Number.isNaN(Date.parse(value)) && shift) node[key] = new Date(Date.parse(value) + shift).toISOString();
      else if (key === 'ordinal' && typeof value === 'number' && ordinal !== null) node[key] = value >= 1_000_000 ? ordinal * 1_000_000 + (value % 1_000_000) : typeof node.id === 'string' && node.id.startsWith('run:') ? ordinal : value;
      else walk(value);
    }
    // The user's own words, where the recording had its own.
    if (words !== undefined && (node.role === 'user' || node.type === 'user_message') && typeof node.text === 'string') node.text = words;
    // What came with the message: T3's message record and its user_message item carry the attachments the dispatch named
    // (contracts' OrchestrationV2AppMessage.attachments, ChatAttachment), the bytes staying with the server.
    if (attachments !== undefined && (node.role === 'user' || node.type === 'user_message') && Array.isArray(node.attachments)) node.attachments = structuredClone(attachments);
    // The context the dispatch named stays on T3's message record (contracts' OrchestrationV2AppMessage.context).
    if (context !== undefined && node.role === 'user' && typeof node.text === 'string') node.context = structuredClone(context);
    // The test's answer, where the recording had the agent's: whole once the recording's was, else the same share of it.
    if (answer !== undefined && (node.role === 'assistant' || node.type === 'assistant_message') && typeof node.text === 'string') {
      const whole = node.streaming === false || node.status === 'completed' || node.text.length >= answerLen;
      node.text = whole ? answer : answer.slice(0, Math.round((node.text.length / answerLen) * answer.length));
    }
  };
  walk(out);
  return out;
}

/** Which collection of a thread's projection an event's entity belongs to. */
const COLLECTION = {
  'run.created': 'runs',
  'run.updated': 'runs',
  'run-attempt.created': 'attempts',
  'run-attempt.updated': 'attempts',
  'node.updated': 'nodes',
  'message.updated': 'messages',
  'turn-item.updated': 'turnItems',
  'runtime-request.updated': 'runtimeRequests',
  'provider-turn.updated': 'providerTurns',
  'provider-thread.updated': 'providerThreads',
  'provider-session.attached': 'providerSessions',
  'provider-session.updated': 'providerSessions',
  'checkpoint.captured': 'checkpoints',
};

export async function startFakeT3(options = {}) {
  const home = options.home;
  const commands = [];
  // The answers to cards only the user answers (`secrets.answerRequest`, `peerLinks.answerRequest`,
  // `agentFeedback.answerRequest`), each as it came, in memory only: a test reads them to count what was sent.
  const cardAnswers = [];
  /** Texts whose frames are counted as they arrive (`watch`). */
  const watched = [];
  /** Attachments kept by id, with their bytes (T3 keeps them on its disk). */
  const stored = new Map();
  const tokens = new Map(); // access token -> { kind }
  const pairing = new Set(); // one-time tokens
  const tickets = new Set();
  const sockets = new Set();
  let protocol = options.protocol ?? 2;
  let grant = options.grant ?? null;
  let delayMs = options.delayMs ?? 15;
  /** A slow launch (`launchesTake`): how long T3 takes to make the thread, then to answer the launch, then to begin its run. */
  let launchTimes = { make: 0, reply: 0, run: 0 };
  /** The next launch is refused in these words (`launchFails`), else null. */
  let launchRefusal = null;
  const config = JSON.parse(readFileSync(path.join(here, 'server-config.json'), 'utf8'));
  const environment = { ...config.config.environment, orchestrationProtocolVersion: protocol };

  // ----- the recordings, as threads ----------------------------------------------------------------
  const one = recording('run-one');
  const two = recording('run-two');
  const three = recording('run3');
  const question = recording('question');
  // A launched thread whose one run is a plain answer in prose (a thought, then the answer streamed in five pieces): the
  // run a test's own answer is played as (`nextAnswer`), the way the user's words are put where the recording had its own.
  const prose = recording('long');
  const proseAnswerLen = Math.max(0, ...prose.timeline.filter((step) => step.stream === 'thread' && step.value.kind === 'event' && step.value.event.type === 'message.updated' && step.value.event.payload.role === 'assistant').map((step) => step.value.event.payload.text.length));
  /** The answer the next run plays (`nextAnswer`), else null: the recorded command run or approval as the words say. */
  let nextAnswerText = null;
  const takeAnswer = () => {
    const answer = nextAnswerText;
    nextAnswerText = null;
    return answer;
  };
  const projects = new Map();
  const shells = new Map(); // threadId -> { location, thread }
  for (const rec of [one, two, three])
    for (const step of rec.timeline) {
      if (step.stream !== 'shell') continue;
      const v = step.value;
      if (v.kind === 'snapshot') for (const p of v.snapshot.projects) projects.set(p.id, p);
      if (v.kind === 'project.updated') projects.set(v.project.id, v.project);
      if (v.kind === 'thread.updated') shells.set(v.thread.id, { location: v.location, thread: v.thread });
    }
  const project = [...projects.values()][0];
  // A provider's commands and skills, machine-wide and for the project's folder (T3's `workspaceSnapshots`), where a test
  // gives them: the composer's `/` and `$` lists are read from these.
  if (options.catalog) {
    const claude = config.config.providers.find((one) => one.instanceId === 'claudeAgent');
    const { commands = [], skills = [], folderCommands = commands, folderSkills = skills, projectRoot = project.workspaceRoot } = options.catalog;
    const command = (one) => (typeof one === 'string' ? { name: one, description: `About ${one}` } : one);
    const skill = (one) => (typeof one === 'string' ? { name: one, description: `The ${one} skill`, path: `/skills/${one}/SKILL.md`, scope: 'project', enabled: true } : one);
    claude.slashCommands = commands.map(command);
    claude.skills = skills.map(skill);
    claude.workspaceSnapshots = [{ cwd: projectRoot, checkedAt: new Date().toISOString(), slashCommands: folderCommands.map(command), skills: folderSkills.map(skill) }];
  }
  // The plan's limits of a provider (contracts' ServerProviderUsageLimits on its `usageLimits`), where a test gives them.
  if (options.usageLimits) {
    const claude = config.config.providers.find((one) => one.instanceId === 'claudeAgent');
    claude.usageLimits = { checkedAt: new Date().toISOString(), windows: options.usageLimits };
  }
  let shellSequence = 200;
  const shellLog = []; // { sequence, value }
  // T3's "No project" (`projects.ensureScratch`, apps/server/src/project/ManagedProjectFolders.ts: title "No project", a
  // grey message-square-dashed icon, its root under T3's home), made on the first ask; each of its threads gets a folder of
  // its own under that root (ThreadLaunchService: `existing_worktree` with `folderForThread`).
  const scratchRoot = path.join(home ?? '/tmp/t3-fixture', 'scratch');
  let scratchId = null;
  // T3's scheduled tasks (contracts' ScheduledTask), its issues and pull requests (what a test gives; empty lists otherwise).
  const scheduled = new Map();
  const scheduledSubs = new Set();
  const issues = options.issues ?? [];
  const pulls = options.pulls ?? [];
  // ----- git, as T3's server does it on a checkout (contracts' git.ts, vcs.ts; read only) -------------------------------
  // The stand-in runs real git in the checkout a test made: T3's `subscribeVcsStatus` is computed from it, and
  // `git.runStackedAction` commits, pushes and "opens" a pull request on a host of the stand-in's own (an in-memory record,
  // merged by moving the bare remote's base ref). Nothing of the user's is touched: a test names every folder.
  const git = (cwd, args) => {
    const run = spawnSync('git', ['-c', 'user.name=T3 stand-in', '-c', 'user.email=t3@stand-in.invalid', ...args], { cwd, encoding: 'utf8' });
    return { code: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
  };
  const prs = new Map(); // number -> the pull request as the host of the stand-in has it
  let nextPr = 1;
  const vcsSubs = new Map(); // cwd -> Set<sub>
  const defaultBranchOf = (cwd) => {
    const head = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, '');
    for (const name of ['main', 'master']) if (git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).code === 0) return name;
    return null;
  };
  const prForBranch = (branch) => [...prs.values()].filter((pr) => pr.headBranch === branch).sort((x, y) => y.number - x.number)[0] ?? null;
  const vcsLocal = (cwd) => {
    if (git(cwd, ['rev-parse', '--is-inside-work-tree']).code !== 0) return { isRepo: false, hasPrimaryRemote: false, isDefaultRef: false, refName: null, hasWorkingTreeChanges: false, workingTree: { files: [], insertions: 0, deletions: 0 } };
    const ref = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
    const refName = ref && ref !== 'HEAD' ? ref : null;
    const status = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout.split('\0').filter(Boolean);
    const stat = new Map(git(cwd, ['diff', '--numstat', 'HEAD']).stdout.split('\n').filter(Boolean).map((line) => line.split('\t')).map(([ins, del, file]) => [file, { insertions: Number(ins) || 0, deletions: Number(del) || 0 }]));
    const files = status.map((entry) => entry.slice(3)).map((file) => ({ path: file, ...(stat.get(file) ?? { insertions: 0, deletions: 0 }) }));
    const base = defaultBranchOf(cwd);
    const sizes = base && refName && base !== refName ? git(cwd, ['diff', '--shortstat', `${base}...HEAD`]).stdout : '';
    const insertions = Number(/(\d+) insertion/.exec(sizes)?.[1] ?? 0);
    const deletions = Number(/(\d+) deletion/.exec(sizes)?.[1] ?? 0);
    return {
      isRepo: true,
      ...(options.sourceControl === false ? {} : { sourceControlProvider: { kind: 'github', host: 'github.com' } }),
      hasPrimaryRemote: git(cwd, ['remote']).stdout.trim() !== '',
      isDefaultRef: refName !== null && refName === base,
      refName,
      hasWorkingTreeChanges: files.length > 0,
      workingTree: { rootPath: git(cwd, ['rev-parse', '--show-toplevel']).stdout.trim(), files, insertions: files.reduce((sum, file) => sum + file.insertions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0) },
      branchChanges: { baseRef: base && base !== refName ? base : null, insertions, deletions },
    };
  };
  const vcsRemote = (cwd) => {
    if (git(cwd, ['rev-parse', '--is-inside-work-tree']).code !== 0) return null;
    const upstream = git(cwd, ['rev-parse', '--abbrev-ref', '@{upstream}']);
    const hasUpstream = upstream.code === 0;
    const counts = hasUpstream ? git(cwd, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']).stdout.trim().split(/\s+/) : ['0', '0'];
    const base = defaultBranchOf(cwd);
    const ref = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
    const aheadOfDefault = base && ref !== base ? Number(git(cwd, ['rev-list', '--count', `${base}..HEAD`]).stdout.trim()) || 0 : 0;
    const pr = ref ? prForBranch(ref) : null;
    return { hasUpstream, aheadCount: Number(counts[0]) || 0, behindCount: Number(counts[1]) || 0, aheadOfDefaultCount: aheadOfDefault, pr: pr ? { number: pr.number, title: pr.title, url: pr.url, baseRef: pr.baseBranch, headRef: pr.headBranch, state: pr.state, isDraft: pr.isDraft, updatedAt: pr.updatedAt } : null };
  };
  /** T3's status stream told of a change of a checkout (its server watches the repository; here, after each action). */
  const pushVcs = (cwd) => {
    const subs = vcsSubs.get(cwd);
    if (!subs || subs.size === 0) return;
    const local = vcsLocal(cwd);
    const remote = vcsRemote(cwd);
    for (const sub of subs) chunk(sub, [{ _tag: 'localUpdated', local }, { _tag: 'remoteUpdated', remote }]);
  };
  const snapshotOfPr = (pr) => ({ state: pr.state, title: pr.title, headBranch: pr.headBranch, baseBranch: pr.baseBranch, isDraft: pr.isDraft, updatedAt: pr.updatedAt, syncedAt: new Date().toISOString(), closedAt: pr.closedAt ?? null, mergedAt: pr.mergedAt ?? null, author: pr.author, additions: 0, deletions: 0, changedFiles: 0, reviewDecision: pr.reviewDecision, checksState: pr.checksState, mergeability: pr.mergeability });
  /** The shell rows of the threads a pull request is linked to take its snapshot, as T3's own watch refreshes them. */
  const syncPrLinks = (pr) => {
    for (const [threadId, known] of shells) {
      const link = known.thread.linkedPullRequest;
      if (!link || link.number !== pr.number || link.repository !== pr.repository) continue;
      touchShell(threadId, { linkedPullRequest: { ...link, snapshot: snapshotOfPr(pr) } });
    }
    if (pr.cwd) pushVcs(pr.cwd);
  };
  const prDetail = (pr) => ({ provider: 'github', capabilities: { review: { approve: true, requestChanges: true, comment: true }, edit: { title: true, body: true } }, viewerPermissions: { canMerge: true, canReview: true }, projectId: pr.projectId, projectTitle: project.title, workspaceRoot: project.workspaceRoot, repository: pr.repository, number: pr.number, title: pr.title, body: pr.body, url: pr.url, author: pr.author, state: pr.state, isDraft: pr.isDraft, mergeability: pr.mergeability, additions: 0, deletions: 0, changedFiles: 0, headBranch: pr.headBranch, headSha: pr.headSha, baseBranch: pr.baseBranch, createdAt: pr.createdAt, updatedAt: pr.updatedAt, mergedAt: pr.mergedAt ?? null, closedAt: pr.closedAt ?? null, reviewers: [], labels: [], checks: pr.checks, mergeCapabilities: { merge: true, squash: true, rebase: false }, reviewDecision: pr.reviewDecision, checksState: pr.checksState });
  const prOf = (payload) => prs.get(payload.number) ?? null;
  const linkPr = (threadId, pr) => {
    if (!shells.has(threadId)) return;
    touchShell(threadId, { linkedPullRequest: { host: 'github.com', repository: pr.repository, number: pr.number, url: pr.url, repositoryWebUrl: `https://github.com/${pr.repository}`, source: 'created', linkedAt: new Date().toISOString(), snapshot: snapshotOfPr(pr), stack: null } });
  };
  /** T3's `git.runStackedAction` on the checkout: commit (the message and the files given), push, a pull request on the stand-in's host. */
  const runStackedAction = (payload) => {
    const cwd = payload.cwd;
    const now = new Date().toISOString();
    const wantsCommit = payload.action === 'commit' || payload.action === 'commit_push' || payload.action === 'commit_push_pr';
    const wantsPr = payload.action === 'create_pr' || payload.action === 'commit_push_pr';
    const result = { action: payload.action, branch: { status: 'skipped_not_requested' }, commit: { status: 'skipped_not_requested' }, push: { status: 'skipped_not_requested' }, pr: { status: 'skipped_not_requested' }, toast: { title: 'Done', cta: { kind: 'none' } } };
    if (wantsCommit) {
      const dirty = git(cwd, ['status', '--porcelain']).stdout.trim() !== '';
      if (!dirty) result.commit = { status: 'skipped_no_changes' };
      else {
        if (Array.isArray(payload.filePaths) && payload.filePaths.length > 0) git(cwd, ['add', '--', ...payload.filePaths]);
        else git(cwd, ['add', '-A']);
        const message = payload.commitMessage ?? 'Changes from T3 Code (generated by the stand-in)';
        const committed = git(cwd, ['commit', '-q', '-m', message]);
        if (committed.code !== 0) throw new Error(`git commit failed: ${committed.stderr.trim()}`);
        result.commit = { status: 'created', commitSha: git(cwd, ['rev-parse', 'HEAD']).stdout.trim(), subject: message.split('\n')[0] };
      }
    }
    const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
    const hadUpstream = git(cwd, ['rev-parse', '--abbrev-ref', '@{upstream}']).code === 0;
    const wantsPush = payload.action === 'push' || payload.action === 'commit_push' || payload.action === 'commit_push_pr' || (wantsPr && (!hadUpstream || (vcsRemote(cwd)?.aheadCount ?? 0) > 0));
    if (wantsPush) {
      const ahead = hadUpstream ? (vcsRemote(cwd)?.aheadCount ?? 0) : 1;
      if (ahead === 0) result.push = { status: 'skipped_up_to_date', branch, upstreamBranch: `origin/${branch}` };
      else {
        const pushed = git(cwd, ['push', '-q', '-u', 'origin', 'HEAD']);
        if (pushed.code !== 0) throw new Error(`git push failed: ${pushed.stderr.trim()}`);
        result.push = { status: 'pushed', branch, upstreamBranch: `origin/${branch}`, setUpstream: !hadUpstream };
      }
    }
    if (wantsPr) {
      const existing = prForBranch(branch);
      if (existing && existing.state === 'open') result.pr = { status: 'opened_existing', url: existing.url, number: existing.number, baseBranch: existing.baseBranch, headBranch: branch, title: existing.title };
      else {
        const number = nextPr++;
        const subject = git(cwd, ['log', '-1', '--format=%s']).stdout.trim() || 'Changes';
        const pr = { number, cwd, projectId: payload.projectId ?? project.id, repository: options.repository ?? 'mozel-test/stand-in', title: `${subject} (title written by T3 Code's stand-in)`, body: 'Written by the stand-in.', url: `https://github.com/${options.repository ?? 'mozel-test/stand-in'}/pull/${number}`, author: { login: 'stand-in', name: null, avatarUrl: null }, state: 'open', isDraft: false, mergeability: 'mergeable', headBranch: branch, headSha: git(cwd, ['rev-parse', 'HEAD']).stdout.trim(), baseBranch: defaultBranchOf(cwd) ?? 'main', createdAt: now, updatedAt: now, mergedAt: null, closedAt: null, reviewDecision: null, checksState: 'pending', checks: [{ name: 'ci', status: 'pending', description: null, url: `https://github.com/${options.repository ?? 'mozel-test/stand-in'}/actions/runs/${number}` }], reviews: [], threads: [] };
        prs.set(number, pr);
        result.pr = { status: 'created', url: pr.url, number, baseBranch: pr.baseBranch, headBranch: branch, title: pr.title };
        if (payload.threadId) linkPr(payload.threadId, pr);
      }
    }
    pushVcs(cwd);
    return result;
  };
  /** One of T3's `pullRequests.runAction`s on the stand-in's host: a merge moves the bare remote's base ref to the head. */
  const runPrAction = (pr, payload) => {
    const now = new Date().toISOString();
    if (payload.action === 'merge') {
      const remote = pr.cwd ? git(pr.cwd, ['remote', 'get-url', 'origin']).stdout.trim() : '';
      if (remote) {
        const sha = git(pr.cwd, ['rev-parse', `refs/remotes/origin/${pr.headBranch}`]).stdout.trim() || pr.headSha;
        const moved = spawnSync('git', ['--git-dir', remote, 'update-ref', `refs/heads/${pr.baseBranch}`, sha], { encoding: 'utf8' });
        if (moved.status !== 0) throw new Error(`the host could not merge: ${moved.stderr}`);
        git(pr.cwd, ['fetch', '-q', 'origin']);
      }
      Object.assign(pr, { state: 'merged', mergedAt: now, updatedAt: now, mergeMethod: payload.mergeMethod ?? 'merge' });
    } else if (payload.action === 'ready') Object.assign(pr, { isDraft: false, updatedAt: now });
    else if (payload.action === 'draft') Object.assign(pr, { isDraft: true, updatedAt: now });
    else if (payload.action === 'close') Object.assign(pr, { state: 'closed', closedAt: now, updatedAt: now });
    else if (payload.action === 'reopen') Object.assign(pr, { state: 'open', closedAt: null, updatedAt: now });
    syncPrLinks(pr);
    return { provider: 'github', projectId: pr.projectId, repository: pr.repository, number: pr.number, title: pr.title, url: pr.url, state: pr.state, isDraft: pr.isDraft, headBranch: pr.headBranch, baseBranch: pr.baseBranch, updatedAt: pr.updatedAt, mergedAt: pr.mergedAt ?? null, closedAt: pr.closedAt ?? null, reviewDecision: pr.reviewDecision, checksState: pr.checksState, mergeability: pr.mergeability };
  };
  const folderWords = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').split('-').filter(Boolean).slice(0, 4).join('-');
  const threads = new Map(); // threadId -> { sequence, log: [{sequence, event}], projection, subscribers:Set, pending: null|{rest, at}, runs:number }
  const emptyProjection = (thread) => ({ thread, runs: [], attempts: [], nodes: [], subagents: [], providerSessions: [], providerThreads: [], providerTurns: [], runtimeRequests: [], messages: [], plans: [], turnItems: [], checkpoints: [] });
  const upsert = (projection, event) => {
    if (event.type === 'thread.metadata-updated' || event.type === 'thread.provider-switched') projection.thread = event.payload;
    const key = COLLECTION[event.type];
    if (!key) return;
    const list = projection[key] ?? (projection[key] = []);
    const at = list.findIndex((one) => one.id === event.payload.id);
    if (at === -1) list.push(event.payload);
    else list[at] = event.payload;
  };
  const threadOf = (rec) => {
    const values = rec.timeline.filter((step) => step.stream === 'thread').map((step) => step.value);
    const snap = values.find((v) => v.kind === 'snapshot');
    return { snapshot: snap, events: values.filter((v) => v.kind === 'event') };
  };
  const made = (threadId, snapshot, events) => {
    const t = { sequence: snapshot?.snapshotSequence ?? 0, log: [], projection: structuredClone(snapshot?.projection ?? emptyProjection(shells.get(threadId)?.thread)), subscribers: new Set(), pending: null, runs: 0 };
    for (const v of events) {
      t.sequence = Math.max(t.sequence, v.sequence);
      t.log.push({ sequence: v.sequence, event: v.event });
      upsert(t.projection, v.event);
    }
    t.runs = t.projection.runs.length;
    threads.set(threadId, t);
    return t;
  };
  // Thread A ("spike one", two runs: a count, then a command), thread B ("spike approval", a file written after an approval).
  const a = threadOf(one);
  const aTwo = threadOf(two);
  made(one.threadId, a.snapshot, [...a.events, ...aTwo.events]);
  const b = threadOf(three);
  made(three.threadId, b.snapshot, b.events);
  // A thread's shell row as the recordings had one: what an imported thread's row is made from.
  const shellTemplate = structuredClone(shells.get(one.threadId)?.thread ?? {});
  if (options.empty) {
    threads.clear();
    shells.clear();
  }
  // Claude Code's and Codex's sessions on "this Mac" as T3's own scanner would find them (a test gives them:
  // `{ source: 'claudeAgent' | 'codex', sessionId, cwd, root?, title, mtimeMs, messages: [{ role, text, createdAt }] }`),
  // and the sessions taken in so far (T3's runtime rows' `importedTranscripts`), by thread id.
  const agentSessions = options.agentSessions ?? [];
  const importedSessions = new Set();

  // ----- pushing ------------------------------------------------------------------------------------
  const send = (socket, frame) => socket.write(wsFrame(JSON.stringify(frame)));
  const chunk = (sub, values) => {
    if (!sub.socket.destroyed) send(sub.socket, { _tag: 'Chunk', requestId: sub.id, values });
  };
  const shellSubs = new Set();
  const configSubs = new Set();
  const pushProviders = () => {
    for (const sub of configSubs) if (!sub.socket.destroyed) chunk(sub, [{ version: 1, type: 'providerStatuses', payload: { providers: config.config.providers } }]);
  };
  const pushShell = (value) => {
    shellSequence += 1;
    const item = { ...value, sequence: shellSequence };
    shellLog.push({ sequence: shellSequence, value: item });
    for (const sub of shellSubs) chunk(sub, [item]);
  };
  /** The sub-agents made by `subagentElsewhere`, by lead and title. */
  const subagents = new Map();
  const touchShell = (threadId, patch) => {
    const known = shells.get(threadId);
    if (!known) return;
    const location = patch.archivedAt ? 'archive' : patch.archivedAt === null ? 'active' : known.location;
    const thread = { ...known.thread, ...patch, updatedAt: new Date().toISOString() };
    shells.set(threadId, { location, thread });
    // As T3's server streams it (ShellStream.ts, `shellStreamItemFromThreadShell`): an archived thread is only removed
    // from the active list (the archive list is in the snapshot alone); one brought back is updated in the active list.
    if (location === 'archive') pushShell({ kind: 'thread.removed', location: 'active', threadId });
    else pushShell({ kind: 'thread.updated', location, thread });
  };
  const pushEvent = (threadId, event) => {
    const t = threads.get(threadId);
    if (!t) return;
    t.sequence += 1;
    t.log.push({ sequence: t.sequence, event });
    upsert(t.projection, event);
    for (const sub of t.subscribers) chunk(sub, [{ kind: 'event', sequence: t.sequence, event }]);
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** T3's Mark unread: the last visit moved to a millisecond before the last run's end (null without one), and said on the thread's stream. */
  const markUnread = (threadId) => {
    const known = shells.get(threadId)?.thread;
    if (!known) return;
    const ended = known.latestRunCompletedAt ? Date.parse(known.latestRunCompletedAt) : NaN;
    const lastVisitedAt = Number.isFinite(ended) ? new Date(ended - 1).toISOString() : null;
    touchShell(threadId, { lastVisitedAt });
    pushEvent(threadId, { type: 'thread.marked-unread', payload: { threadId, lastVisitedAt } });
  };
  /** T3's Delete: gone from both lists and from the server. */
  const deleteThread = (threadId) => {
    const known = shells.get(threadId);
    shells.delete(threadId);
    threads.delete(threadId);
    if (known) pushShell({ kind: 'thread.removed', location: known.location, threadId });
  };
  /** T3's fork: a new thread in the same project with what the source holds up to its source point (all of it for `latest_stable`). */
  const forkThread = (payload) => {
    const source = threads.get(payload.sourceThreadId);
    const sourceShell = shells.get(payload.sourceThreadId)?.thread;
    if (!source || !sourceShell) return;
    const now = new Date().toISOString();
    // As the real T3 0.1.11 does (tests/fixtures/t3/fork-snapshot.json): the branch's own projection is empty, and
    // `forkedFrom` names the parent and the run (the latest for `latest_stable`); T3's own client shows the parent's
    // history up to it.
    const latest = [...source.projection.runs].sort((x, y) => x.ordinal - y.ordinal).at(-1);
    const runId = payload.sourcePoint?.type === 'run' ? payload.sourcePoint.runId : latest?.id ?? null;
    const thread = { ...sourceShell, id: payload.targetThreadId, title: payload.title ?? `${sourceShell.title} (fork)`, forkedFrom: runId ? { type: 'run', threadId: payload.sourceThreadId, runId } : null, lineage: { parentThreadId: payload.sourceThreadId, relationshipToParent: 'fork', rootThreadId: sourceShell.lineage?.rootThreadId ?? payload.sourceThreadId }, createdAt: now, updatedAt: now, archivedAt: null, settledOverride: null, settledAt: null, pinnedAt: null, pinOrderKey: null, snoozedUntil: null, lastVisitedAt: null, activityRunStatus: null, status: 'idle', pendingRuntimeRequest: null, latestRunCompletedAt: null, latestVisibleMessage: null };
    const projection = emptyProjection({ ...thread });
    shells.set(payload.targetThreadId, { location: 'active', thread });
    threads.set(payload.targetThreadId, { sequence: 1, log: [], projection, subscribers: new Set(), pending: null, runs: 0 });
    pushShell({ kind: 'thread.updated', location: 'active', thread });
  };

  /** Plays recorded steps (thread events and shell items, in their order) onto a thread, `delayMs` apart. */
  const play = async (threadId, steps) => {
    for (const step of steps) {
      if (step.stream === 'thread' && step.value.kind === 'event') pushEvent(threadId, step.value.event);
      else if (step.stream === 'shell' && step.value.kind === 'thread.updated') {
        // What a client's command set on the thread (its title, settled, archived) is kept, as T3 keeps it across a
        // run's updates: otherwise a recorded line that came after a close would put a settled thread back to active.
        const known = shells.get(threadId);
        const kept = Object.fromEntries(OWN_FIELDS.filter((key) => known?.thread[key] !== undefined).map((key) => [key, known.thread[key]]));
        const location = known?.location === 'archive' ? 'archive' : step.value.location;
        // A recording made in another project does not move the thread: its project is its own.
        // A thread moved to another provider stays there: the recording's rows are of the provider it was made on.
        const moved = threads.get(threadId)?.switched ?? {};
        // A provider's sub-agent has no words of the user's, whatever the recording's thread had (T3's own field).
        const helper = known?.thread.creationSource === 'provider' && known.thread.lineage?.relationshipToParent === 'subagent' ? { latestUserAuthoredMessageAt: null } : {};
        shells.set(threadId, { location, thread: { ...step.value.thread, ...kept, ...moved, ...helper, projectId: known?.thread.projectId ?? step.value.thread.projectId } });
        pushShell({ kind: 'thread.updated', location, thread: shells.get(threadId).thread });
      }
      await wait(delayMs);
    }
  };

  /** A recorded run made into the next run of `threadId`, with `words` as the user's. */
  const runOf = (rec, recThreadId, threadId, words, from = 0, to = Infinity, answer = undefined, attachments = undefined, context = undefined) => {
    const t = threads.get(threadId);
    // A launched run's user message came with the launch's snapshot, not as events: it is told first, as a message sent
    // into a thread is (run-two's own recording shows message.updated and the user_message item at the run's start).
    const snap = rec.timeline.find((step) => step.stream === 'thread' && step.value.kind === 'snapshot')?.value;
    // The run itself too (a launched thread's first run stands in the snapshot as an entity): Mozel shows a request only for a run it knows.
    const said = from === 0 && snap ? [...snap.projection.runs.map((payload) => ({ type: 'run.updated', payload: { ...payload, status: 'running', completedAt: null } })), ...snap.projection.messages.filter((m) => m.role === 'user').map((payload) => ({ type: 'message.updated', payload })), ...snap.projection.turnItems.filter((item) => item.type === 'user_message').map((payload) => ({ type: 'turn-item.updated', payload }))] : [];
    const first = rec.timeline.find((step) => step.stream === 'thread' && step.value.kind === 'event');
    const told = said.map((event) => ({ at: first?.at ?? 0, stream: 'thread', value: { kind: 'event', sequence: (first?.value.sequence ?? 1) - 0.5, event } }));
    const steps = [...told, ...rec.timeline].filter((step) => (step.stream === 'thread' ? step.value.kind === 'event' && step.value.sequence > from && step.value.sequence <= to : step.value.kind === 'thread.updated' && step.value.thread.id === recThreadId));
    const shift = Date.now() - (steps[0]?.at ?? Date.now());
    const keep = new Map([[recThreadId, threadId], [project.id, project.id]]);
    return { steps: freshen(steps, { keep, ordinal: t ? t.runs + 1 : 1, shift, words, ...(answer !== undefined ? { answer, answerLen: proseAnswerLen } : {}), ...(attachments !== undefined ? { attachments } : {}), ...(context !== undefined ? { context } : {}) }), ordinal: t ? t.runs + 1 : 1 };
  };

  /** The recorded question made into one or two questions, as a test asks (its `questions`, T3's `responseMode`). */
  const askedAs = (steps, shape) => {
    if (!shape) return steps;
    const two = [
      { id: 'Which colour?', header: 'Colour', question: 'Which colour?', options: [{ label: 'Red', description: 'Red' }, { label: 'Blue', description: 'Blue' }], multiSelect: false },
      { id: 'Which fruits?', header: 'Fruit', question: 'Which fruits?', options: [{ label: 'Apple', description: 'Apple' }, { label: 'Pear', description: 'Pear' }, { label: 'Plum', description: 'Plum' }], multiSelect: true },
    ];
    return steps.map((step) => {
      const event = step.stream === 'thread' ? step.value.event : null;
      if (event?.type !== 'turn-item.updated' || event.payload.type !== 'user_input_request') return step;
      const payload = { ...event.payload, ...(shape.two ? { questions: two } : {}), ...(shape.choiceOnly ? { questions: (shape.two ? two : event.payload.questions).map((q) => ({ ...q, allowCustomAnswer: false })) } : {}), ...(shape.dismissible ? { responseMode: 'message' } : {}), ...(shape.questions ? { questions: shape.questions } : {}) };
      return { ...step, value: { ...step.value, event: { ...event, payload } } };
    });
  };

  /**
   * A message sent while a run waits (T3's `queue_after_active`): a queued run with its message, as T3's projection
   * holds one; started in order once the waiting request is answered, or by `queued-run.start`.
   */
  const queueRun = (threadId, words) => {
    const t = threads.get(threadId);
    if (!t) return null;
    t.runs += 1;
    t.queued ??= [];
    const ordinal = t.runs;
    const runId = `run:thread:${threadId}:ordinal:${ordinal}`;
    const now = new Date().toISOString();
    const messageId = randomUUID();
    const run = { id: runId, threadId, ordinal, status: 'queued', queuePosition: t.queued.length + 1, userMessageId: messageId, createdAt: now, updatedAt: now, startedAt: null, completedAt: null, createdBy: 'user', creationSource: 'web', modelSelection: t.projection.thread?.modelSelection ?? null };
    const message = { id: messageId, threadId, runId, nodeId: `node:run:${encodeURIComponent(runId)}`, role: 'user', text: words, attachments: [], streaming: false, createdBy: 'user', creationSource: 'web', createdAt: now, updatedAt: now };
    t.queued.push({ runId, messageId, words });
    pushEvent(threadId, { type: 'run.updated', payload: run });
    pushEvent(threadId, { type: 'message.updated', payload: message });
    return runId;
  };
  const queuedRun = (t, runId) => t.projection.runs.find((one) => one.id === runId && one.status === 'queued');
  /** The next queued run begins as a recorded command run with its own words. */
  const startQueued = async (threadId) => {
    const t = threads.get(threadId);
    const next = t?.queued?.shift();
    if (!t || !next) return;
    const run = queuedRun(t, next.runId);
    if (run) pushEvent(threadId, { type: 'run.updated', payload: { ...run, status: 'completed', completedAt: new Date().toISOString() } });
    await startRun(threadId, next.words, 'command');
  };

  /**
   * The approval run3 asks, as another kind of call where the words say so: `[web]` a web search (T3's Claude adapter asks
   * WebSearch and WebFetch as a "command" whose call is a `web_search` item), `[ask a command]` a shell command.
   */
  const askedAsOf = (words) => (/\[web\]/.test(words ?? '') ? 'web' : /\[ask a command\]/.test(words ?? '') ? 'command' : null);
  const reshapeAsked = (steps, as) => {
    if (as === null) return steps;
    let json = JSON.stringify(steps).replaceAll('"requestKind":"file-change"', '"requestKind":"command"').replaceAll('"kind":"file-change"', '"kind":"command"');
    if (as === 'web') json = json.replaceAll('"type":"file_change"', '"type":"web_search"');
    return JSON.parse(json);
  };
  /** Which recorded run `words` start: the one a test asked for (`nextAnswer`), else an approval for words that name a file (or ask as another call), else the command. */
  const templateFor = (words, answer) => (answer !== null ? 'prose' : /file/i.test(words ?? '') || askedAsOf(words) !== null ? 'approval' : 'command');
  const startRun = async (threadId, words, template, shape, answer = null, attachments = undefined, context = undefined) => {
    const t = threads.get(threadId);
    if (!t) return;
    const which = template ?? 'command';
    if (which === 'prose') {
      // The recorded prose answer, with the test's words as the answer (the recording's shape, piece by piece).
      const { steps } = runOf(prose, prose.threadId, threadId, words, 0, Infinity, answer ?? '', attachments, context);
      t.runs += 1;
      await play(threadId, steps);
      return;
    }
    if (which === 'question') {
      // The recorded question run up to the request that waits (its item and its request both in): the rest waits for an answer or a dismiss.
      const { steps } = runOf(question, question.threadId, threadId, words, 0, Infinity, undefined, attachments, context);
      t.runs += 1;
      const shaped = askedAs(steps, shape);
      const at = Math.max(
        shaped.findIndex((step) => step.stream === 'thread' && step.value.event?.type === 'turn-item.updated' && step.value.event.payload.type === 'user_input_request'),
        shaped.findIndex((step) => step.stream === 'thread' && step.value.event?.type === 'runtime-request.updated' && step.value.event.payload.kind === 'user_input' && step.value.event.payload.status === 'pending'),
      );
      t.pending = { after: shaped.slice(at + 1) };
      await play(threadId, shaped.slice(0, at + 1));
      return;
    }
    if (which === 'approval') {
      // run3, up to the request that waits (its approval item, in the order things were recorded): the rest, the shell's
      // lines among it, waits for an answer.
      const { steps: recorded } = runOf(three, three.threadId, threadId, words, 0, Infinity, undefined, attachments, context);
      // (`approvalShape`: fields of T3's contracts the recording did not hold, put on its approval item and its request:
      // options with a warning, `fullAccessOverride`, a request whose provider is gone.)
      const shaped = shape?.approval || shape?.request ? recorded.map((step) => { const event = step.value?.event; if (step.stream !== 'thread' || !event) return step; if (shape.approval && event.type === 'turn-item.updated' && event.payload.type === 'approval_request') return { ...step, value: { ...step.value, event: { ...event, payload: { ...event.payload, ...shape.approval } } } }; if (shape.request && event.type === 'runtime-request.updated' && event.payload.status === 'pending') return { ...step, value: { ...step.value, event: { ...event, payload: { ...event.payload, ...shape.request } } } }; return step; }) : recorded;
      const steps = reshapeAsked(shaped, askedAsOf(words));
      t.runs += 1;
      const at = steps.findIndex((step) => step.stream === 'thread' && step.value.event?.type === 'turn-item.updated' && step.value.event.payload.type === 'approval_request');
      const before = steps.slice(0, at + 1);
      const after = steps.slice(at + 1);
      const waiting = { after };
      t.pending = waiting;
      await play(threadId, before);
      // A call asked as another kind (`[web]`, `[ask a command]`): the shell's row says it waits, as T3's does
      // (`pendingRuntimeRequest`), until it is answered. (run3's own recording has no such row: other tests keep it so.)
      const asked = askedAsOf(words) !== null ? before.map((step) => step.value?.event).find((event) => event?.type === 'runtime-request.updated' && event.payload.status === 'pending')?.payload : null;
      // (Not where it was answered already, while the run played.)
      if (asked && t.pending === waiting) {
        waiting.shellRow = true;
        touchShell(threadId, { pendingRuntimeRequest: { id: asked.id, kind: asked.kind, blocking: true, createdAt: asked.createdAt ?? new Date().toISOString() } });
      }
      return;
    }
    // run-two's second run (a command, then its answer): the run Mozel's message starts. Asked for, the message was
    // another agent's (T3's `createdBy: agent`) or steered a turn (`inputIntent: steer`), as T3's records say it.
    const { steps } = runOf(two, two.threadId, threadId, words, 40, Infinity, undefined, attachments, context);
    t.runs += 1;
    const shaped = shape?.by || shape?.steer ? steps.map((step) => {
      const event = step.stream === 'thread' ? step.value.event : null;
      if (event?.type === 'message.updated' && event.payload.role === 'user' && shape.by) return { ...step, value: { ...step.value, event: { ...event, payload: { ...event.payload, createdBy: shape.by, creationSource: shape.source ?? 'web' } } } };
      if (event?.type === 'turn-item.updated' && event.payload.type === 'user_message' && shape.steer) return { ...step, value: { ...step.value, event: { ...event, payload: { ...event.payload, inputIntent: 'steer' } } } };
      return step;
    }) : steps;
    await play(threadId, shaped);
  };

  // ----- the socket's requests -------------------------------------------------------------------------
  const respond = (socket, id, value) => send(socket, { _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } });
  const refuse = (socket, id, message) => send(socket, { _tag: 'Exit', requestId: id, exit: { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2DispatchCommandError', message } } } });
  const historyPageSize = options.historyPage ?? 10;

  /** The projection as it stands, or its last `turns` user turns (a bounded window) with a cursor for the rest. */
  const snapshotOf = (t, bounded) => {
    const projection = structuredClone(t.projection);
    if (!bounded) return { snapshotSequence: t.sequence, projection };
    const runs = [...projection.runs].sort((x, y) => x.ordinal - y.ordinal);
    if (runs.length <= historyPageSize) return { snapshotSequence: t.sequence, projection, historyCursor: null, hasMoreHistory: false, latestLocalTurnOrdinal: runs.at(-1)?.ordinal ?? null };
    const kept = new Set(runs.slice(-historyPageSize).map((run) => run.id));
    const older = runs.slice(0, -historyPageSize).map((run) => run.id);
    projection.runs = projection.runs.filter((run) => kept.has(run.id));
    projection.turnItems = projection.turnItems.filter((item) => !item.runId || kept.has(item.runId));
    projection.messages = projection.messages.filter((message) => !message.runId || kept.has(message.runId));
    return { snapshotSequence: t.sequence, projection, historyCursor: Buffer.from(JSON.stringify({ older })).toString('base64url'), hasMoreHistory: true, latestLocalTurnOrdinal: runs.at(-1)?.ordinal ?? null };
  };

  const request = async (socket, frame, subs) => {
    const { id, tag, payload } = frame;
    if (tag === 'subscribeServerConfig') {
      const sub = { id, socket };
      subs.set(id, sub);
      configSubs.add(sub);
      // As T3's server sends it (contracts' ServerConfigStreamEvent): a snapshot first, then `providerStatuses` with the
      // whole list in `payload` whenever a provider changes (its status, its models, its usage limits).
      return chunk(sub, [{ version: 1, type: 'snapshot', config: config.config }]);
    }
    if (tag === 'server.getConfig') return respond(socket, id, config.config);
    if (tag === 'orchestration.subscribeShell') {
      const sub = { id, socket };
      subs.set(id, sub);
      shellSubs.add(sub);
      const after = payload?.afterSequence ?? 0;
      // As the real server does (a recording of T3 0.1.11): the projects' metadata alone (empty thread lists) after the
      // snapshot of a fresh subscription, in the same chunk, and first of a resumed one.
      const metadata = { kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: shellSequence, projects: [...projects.values()], threads: [], archivedThreads: [] }, resolvedRepositoryIdentityRoots: [project.workspaceRoot] };
      if (after > 0 && after <= shellSequence && (shellLog.length === 0 || shellLog[0].sequence <= after + 1)) chunk(sub, [metadata, ...shellLog.filter((one) => one.sequence > after).map((one) => one.value)]);
      else
        chunk(sub, [
          {
            kind: 'snapshot',
            snapshot: { schemaVersion: 2, snapshotSequence: shellSequence, projects: [...projects.values()], threads: [...shells.values()].filter((one) => one.location === 'active').map((one) => one.thread), archivedThreads: [...shells.values()].filter((one) => one.location === 'archive').map((one) => one.thread) },
          },
          metadata,
        ]);
      return chunk(sub, [{ kind: 'synchronized' }]);
    }
    if (tag === 'orchestration.subscribeThread') {
      const t = threads.get(payload.threadId);
      if (!t) return refuse(socket, id, 'Thread not found');
      const sub = { id, socket, threadId: payload.threadId };
      subs.set(id, sub);
      t.subscribers.add(sub);
      const after = payload.afterSequence ?? 0;
      const lost = options.forgetsLog === true;
      if (after > 0 && !lost && after <= t.sequence) chunk(sub, t.log.filter((one) => one.sequence > after).map((one) => ({ kind: 'event', sequence: one.sequence, event: one.event })));
      else chunk(sub, [{ kind: 'snapshot', ...snapshotOf(t, payload.acceptBoundedSnapshot === true) }]);
      return;
    }
    if (tag === 'orchestration.getThreadProjection') {
      const t = threads.get(payload.threadId);
      if (!t) return refuse(socket, id, 'Thread not found');
      return respond(socket, id, { ...structuredClone(t.projection), thread: shells.get(payload.threadId)?.thread ?? t.projection.thread });
    }
    if (tag === 'orchestration.getTurnItem') {
      const t = threads.get(payload.threadId);
      const item = t?.projection.turnItems.find((one) => one.id === payload.itemId);
      if (!item) return refuse(socket, id, 'Item not found');
      return respond(socket, id, { item: { ...item, ...(options.outputs?.[item.input] !== undefined ? { output: options.outputs[item.input], outputOmitted: false } : {}) } });
    }
    // A card only the user answers (contracts: secretRequest.ts, peerLink.ts, agentFeedback.ts; rpc.ts's
    // `secrets.answerRequest`, `peerLinks.answerRequest`, `agentFeedback.answerRequest`): checked as T3's schemas check
    // it, answered with nothing (`void`), and the card's item then records how it ended, as the server's
    // `*.record` commands do (status `completed` or `cancelled`, the card's own status beside it).
    if (tag === 'secrets.answerRequest' || tag === 'peerLinks.answerRequest' || tag === 'agentFeedback.answerRequest') {
      cardAnswers.push({ tag, payload: structuredClone(payload) });
      const kind = tag === 'secrets.answerRequest' ? 'Secret' : tag === 'peerLinks.answerRequest' ? 'PeerLink' : 'AgentFeedback';
      const errorTag = kind === 'Secret' ? 'SecretRequestError' : kind === 'PeerLink' ? 'PeerLinkRequestError' : 'AgentFeedbackRequestError';
      const failWith = (error) => send(socket, { _tag: 'Exit', requestId: id, exit: { _tag: 'Failure', cause: { _tag: 'Fail', error } } });
      if (kind === 'PeerLink' && !(grant ?? '').split(' ').includes('access:write')) return failWith({ _tag: 'EnvironmentAuthorizationError', message: 'This session lacks access:write' });
      const t = threads.get(payload.threadId);
      const item = t?.projection.turnItems.find((one) => one.id === payload.turnItemId);
      const type = kind === 'Secret' ? 'secret_request' : kind === 'PeerLink' ? 'link_request' : 'feedback_request';
      const statusKey = kind === 'Secret' ? 'secretStatus' : kind === 'PeerLink' ? 'linkStatus' : 'feedbackStatus';
      if (!item || item.type !== type) return failWith({ _tag: errorTag, reason: 'not_found' });
      if (item[statusKey] !== 'pending') return failWith({ _tag: errorTag, reason: 'already_answered' });
      const answer = payload.answer;
      let ended = null;
      if (kind === 'Secret') {
        const fields = item.fields;
        const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' && value === value.trim();
        if (answer?.type === 'decline') ended = 'declined';
        else if (answer?.type === 'save' && fields === undefined && nonEmpty(answer.secret) && answer.values === undefined) ended = 'saved';
        else if (answer?.type === 'save' && fields !== undefined && answer.secret === undefined && answer.values && Object.keys(answer.values).length === fields.length && fields.every((field) => nonEmpty(answer.values[field.name]))) ended = 'saved';
        else if (answer?.type === 'save') return failWith({ _tag: errorTag, reason: 'fields_mismatch' });
      } else if (kind === 'PeerLink') {
        if (answer?.type === 'decline') ended = 'declined';
      } else if (answer === 'send' || answer === 'decline') ended = answer === 'send' ? 'sent' : 'declined';
      if (ended === null) return refuse(socket, id, `${tag}: the payload does not match its schema`);
      respond(socket, id, undefined);
      const settle = () => {
        const now = new Date().toISOString();
        const done = { ...item, status: ended === 'saved' || ended === 'sent' ? 'completed' : 'cancelled', completedAt: now, updatedAt: now, [statusKey]: ended };
        pushEvent(payload.threadId, { type: 'turn-item.updated', payload: done });
      };
      if (options.cardSettleMs) setTimeout(settle, options.cardSettleMs);
      else settle();
      return;
    }
    if (tag === 'assets.createUrl') {
      // T3's AssetCreateUrlResult: `/api/assets/<payload>.<signature>/<file name>`, readable without a credential.
      const resource = payload.resource ?? {};
      commands.push({ type: 'createAssetUrl', resource });
      const kept = resource._tag === 'attachment' ? stored.get(resource.attachmentId) : undefined;
      if (!kept) return refuse(socket, id, 'Attachment not found');
      return respond(socket, id, { relativeUrl: `/api/assets/${Buffer.from(resource.attachmentId).toString('base64url')}.sig/${encodeURIComponent(kept.name)}`, expiresAt: Date.now() + 60_000 });
    }
    if (tag === 'assets.persistChatAttachments') {
      // Kept as T3 keeps them (contracts' PersistChatAttachmentsResult): the same, with an id and without the bytes.
      // A SnapShot's `source` (contracts' ChatImageAttachment.source) stays on the attachment, as T3 keeps it for its chip.
      const attachments = (payload.attachments ?? []).map((one) => ({ type: one.type, id: randomUUID(), name: one.name, mimeType: one.mimeType, sizeBytes: one.sizeBytes, ...(one.source ? { source: one.source } : {}) }));
      // The bytes stay with the server, served at a signed address (`assets.createUrl`) as T3 serves them.
      attachments.forEach((one, index) => { const dataUrl = payload.attachments[index]?.dataUrl; if (typeof dataUrl === 'string') stored.set(one.id, { mimeType: one.mimeType, name: one.name, bytes: Buffer.from(dataUrl.replace(/^data:[^,]*,/, ''), 'base64') }); });
      commands.push({ type: 'persistChatAttachments', threadId: payload.threadId, messageId: payload.messageId, attachments: (payload.attachments ?? []).map((one) => ({ name: one.name, mimeType: one.mimeType, sizeBytes: one.sizeBytes, dataUrl: typeof one.dataUrl === 'string' ? one.dataUrl.slice(0, 40) : null, ...(one.source ? { source: one.source } : {}) })) });
      return respond(socket, id, { attachments });
    }
    if (tag === 'orchestration.launchThread') {
      commands.push({ type: 'launchThread', ...payload });
      const times = launchTimes;
      if (times.make > 0) await wait(times.make);
      if (launchRefusal !== null) {
        const words = launchRefusal;
        launchRefusal = null;
        return refuse(socket, id, words);
      }
      const threadId = payload.threadId ?? randomUUID();
      const template = shells.get(one.threadId)?.thread;
      const scratch = payload.projectId === scratchId;
      const worktreePath = scratch ? path.join(scratchRoot, [new Date().toISOString().slice(0, 10), folderWords(payload.initialMessage?.text ?? payload.title), threadId.replace(/[^a-z0-9]/g, '').slice(-8)].filter(Boolean).join('-')) : payload.workspaceStrategy?.type === 'existing_worktree' ? payload.workspaceStrategy.worktreePath : payload.workspaceStrategy?.type === 'worktree' ? path.join(path.dirname(projects.get(payload.projectId)?.workspaceRoot ?? '/tmp/t3-fixture/proj'), 'worktrees', `t3-${threadId.slice(0, 8)}`) : null;
      const branch = payload.workspaceStrategy?.type === 'worktree' ? (payload.workspaceStrategy.branch ?? `t3/${threadId.slice(0, 8)}`) : (template?.branch ?? null);
      const thread = { ...template, id: threadId, projectId: payload.projectId, title: payload.title, modelSelection: payload.modelSelection, runtimeMode: payload.runtimeMode, interactionMode: payload.interactionMode, worktreePath, branch, tags: [], issues: [], lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null }, forkedFrom: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, activityRunStatus: null, status: 'idle', pendingRuntimeRequest: null, latestVisibleMessage: null, latestRunCompletedAt: null, pinnedAt: null, pinOrderKey: null, snoozedUntil: null };
      shells.set(threadId, { location: 'active', thread });
      threads.set(threadId, { sequence: 0, log: [], projection: emptyProjection({ ...thread }), subscribers: new Set(), pending: null, runs: 0 });
      pushShell({ kind: 'thread.updated', location: 'active', thread });
      if (times.reply > 0) await wait(times.reply);
      respond(socket, id, { threadId });
      // A launch without a first message makes an idle thread (a page's own conversation begins that way).
      if (payload.initialMessage) {
        const answer = takeAnswer();
        const text = payload.initialMessage.text ?? '';
        if (times.run > 0) await wait(times.run);
        void startRun(threadId, text, answer !== null ? 'prose' : (payload.runtimeMode === 'approval-required' && /file/i.test(text)) || askedAsOf(text) !== null ? 'approval' : 'command', undefined, answer, payload.initialMessage.attachments ?? [], payload.initialMessage.context);
      }
      return;
    }
    if (tag === 'orchestration.dispatchCommand') {
      commands.push(payload);
      const t = threads.get(payload.threadId ?? payload.sourceThreadId);
      if (!t) return refuse(socket, id, 'Thread not found');
      // What T3's contracts require of these (orchestrationV2.ts): refused as the real server refuses them.
      if ((payload.type === 'thread.unsettle' || payload.type === 'thread.unsnooze') && payload.reason !== 'user') return refuse(socket, id, `${payload.type} needs reason: user`);
      if (payload.type === 'thread.snooze' && typeof payload.snoozedUntil !== 'string') return refuse(socket, id, 'thread.snooze needs snoozedUntil');
      if (payload.type === 'thread.fork' && (!payload.targetThreadId || !payload.sourcePoint || !payload.createdBy || !payload.creationSource)) return refuse(socket, id, 'thread.fork needs targetThreadId, sourcePoint, createdBy, creationSource');
      respond(socket, id, { sequence: t.sequence + 1 });
      if (payload.type === 'message.dispatch') {
        // A message that names another provider instance moves the thread there first, as T3's server does
        // (Orchestrator.ts: a selection whose instance changed is planned by ProviderSwitchService and told as
        // `thread.provider-switched`, the thread's record with its new provider and selection).
        const before = shells.get(payload.threadId)?.thread;
        const instanceOf = (thread) => thread?.providerInstanceId ?? thread?.modelSelection?.instanceId;
        if (payload.modelSelection && before && payload.modelSelection.instanceId !== instanceOf(before)) {
          const switched = { providerInstanceId: payload.modelSelection.instanceId, modelSelection: payload.modelSelection };
          t.switched = switched;
          pushEvent(payload.threadId, { type: 'thread.provider-switched', payload: { ...t.projection.thread, ...switched, updatedAt: new Date().toISOString() } });
          touchShell(payload.threadId, switched);
        }
        // Behind a run that waits for an answer, a message waits too (steered or queued: the stand-in has no run to steer into).
        if ((payload.dispatchMode?.type === 'queue_after_active' || payload.dispatchMode?.type === 'steer_active') && t.pending) queueRun(payload.threadId, payload.text);
        else {
          const answer = takeAnswer();
          void startRun(payload.threadId, payload.text, templateFor(payload.text, answer), undefined, answer, payload.attachments ?? [], payload.context);
        }
      } else if ((payload.type === 'runtime-request.respond' || payload.type === 'thread.user-input.dismiss') && t.pending) {
        const rest = t.pending.after;
        if (t.pending.shellRow) touchShell(payload.threadId, { pendingRuntimeRequest: null });
        t.pending = null;
        void play(payload.threadId, rest).then(() => startQueued(payload.threadId));
      } else if (payload.type === 'queued-run.edit') {
        const held = t.queued?.find((one) => one.runId === payload.runId);
        const message = t.projection.messages.find((one) => one.id === held?.messageId);
        if (held && message) {
          held.words = payload.text;
          pushEvent(payload.threadId, { type: 'message.updated', payload: { ...message, text: payload.text, updatedAt: new Date().toISOString() } });
        }
      } else if (payload.type === 'queued-run.cancel' || payload.type === 'queued-message.promote-to-steer') {
        // Taken out, or steered into the run at work (the stand-in has no run to steer into: the queued run leaves the queue).
        const runId = payload.runId ?? payload.queuedRunId;
        t.queued = (t.queued ?? []).filter((one) => one.runId !== runId);
        const run = queuedRun(t, runId);
        if (run) pushEvent(payload.threadId, { type: 'run.updated', payload: { ...run, status: 'cancelled', completedAt: new Date().toISOString() } });
      } else if (payload.type === 'queued-run.start') {
        const at = (t.queued ?? []).findIndex((one) => one.runId === payload.runId);
        if (at > 0) t.queued.unshift(...t.queued.splice(at, 1));
        void startQueued(payload.threadId);
      } else if (payload.type === 'thread.metadata.update' && payload.title) {
        touchShell(payload.threadId, { title: payload.title });
        pushEvent(payload.threadId, { type: 'thread.metadata-updated', payload: { ...t.projection.thread, title: payload.title } });
      } else if (payload.type === 'thread.settle') touchShell(payload.threadId, { settledOverride: 'settled', settledAt: new Date().toISOString() });
      else if (payload.type === 'thread.unsettle') touchShell(payload.threadId, { settledOverride: 'active', settledAt: null });
      else if (payload.type === 'thread.archive') touchShell(payload.threadId, { archivedAt: new Date().toISOString() });
      else if (payload.type === 'thread.unarchive') touchShell(payload.threadId, { archivedAt: null });
      else if (payload.type === 'thread.visit') touchShell(payload.threadId, { lastVisitedAt: payload.visitedAt });
      // T3's reducer for its row commands (apps/server/src/orchestration-v2/Orchestrator.ts, read only).
      else if (payload.type === 'thread.snooze') touchShell(payload.threadId, { snoozedUntil: payload.snoozedUntil, snoozedAt: new Date().toISOString() });
      else if (payload.type === 'thread.unsnooze') touchShell(payload.threadId, { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: new Date().toISOString() });
      else if (payload.type === 'thread.pin') {
        // A pin unsettles and wakes the thread, as T3's own does.
        const known = shells.get(payload.threadId)?.thread ?? {};
        touchShell(payload.threadId, { pinnedAt: known.pinnedAt ?? new Date().toISOString(), ...(known.pinnedAt || payload.orderKey === undefined ? {} : { pinOrderKey: payload.orderKey }), ...(known.settledOverride === 'settled' ? { settledOverride: 'active', settledAt: null, unsettledAt: new Date().toISOString() } : {}), snoozedUntil: null, snoozedAt: null });
      } else if (payload.type === 'thread.unpin') touchShell(payload.threadId, { pinnedAt: null, pinOrderKey: null });
      else if (payload.type === 'thread.auto-settle.set') touchShell(payload.threadId, { autoSettleDisabledAt: payload.enabled ? null : new Date().toISOString() });
      else if (payload.type === 'thread.mark-unread') markUnread(payload.threadId);
      else if (payload.type === 'thread.delete') deleteThread(payload.threadId);
      else if (payload.type === 'thread.fork') forkThread(payload);
      else if (payload.type === 'thread.tag.set') {
        // T3's tags (contracts' threadTags.ts): a set of strings on the shell row.
        const had = shells.get(payload.threadId)?.thread.tags ?? [];
        touchShell(payload.threadId, { tags: payload.tagged ? [...new Set([...had, payload.tag])] : had.filter((tag) => tag !== payload.tag) });
      } else if (payload.type === 'thread.issue.link') {
        const had = shells.get(payload.threadId)?.thread.issues ?? [];
        const { type: _type, commandId: _c, threadId: _t, ...link } = payload;
        touchShell(payload.threadId, { issues: [...had.filter((one) => one.key !== payload.key || one.host !== payload.host), { ...link, linkedAt: new Date().toISOString() }] });
      } else if (payload.type === 'thread.pull-request.link') {
        touchShell(payload.threadId, { linkedPullRequest: { host: payload.host, repository: payload.repository, number: payload.number, url: payload.url, state: 'open', source: payload.source } });
      } else if (payload.type === 'checkpoint.rollback' || payload.type === 'thread.merge_back') {
        // Recorded for the test (`commands`); the real server's reducer is its own.
      }
      else if (payload.type === 'thread.runtime-mode.set' || payload.type === 'thread.interaction-mode.set' || payload.type === 'thread.model-selection.set') {
        const patch = payload.type === 'thread.runtime-mode.set' ? { runtimeMode: payload.runtimeMode } : payload.type === 'thread.interaction-mode.set' ? { interactionMode: payload.interactionMode } : { modelSelection: payload.modelSelection };
        touchShell(payload.threadId, patch);
        pushEvent(payload.threadId, { type: 'thread.metadata-updated', payload: { ...t.projection.thread, ...patch } });
      } else if (payload.type === 'run.interrupt' || payload.type === 'thread.stop') {
        // The run at work ends as interrupted: the recorded run's own record, its status changed.
        const run = [...t.projection.runs].reverse().find((one) => !['completed', 'interrupted', 'failed', 'cancelled'].includes(one.status));
        if (run) pushEvent(payload.threadId, { type: 'run.updated', payload: { ...run, status: 'interrupted', completedAt: new Date().toISOString() } });
      }
      return;
    }
    if (tag === 'projects.ensureScratch') {
      if (options.noScratch) return refuse(socket, id, 'Scratch projects are unavailable when the data directory is inside a Git repository');
      if (!scratchId) {
        scratchId = randomUUID();
        const now = new Date().toISOString();
        const made = { ...project, id: scratchId, title: 'No project', workspaceRoot: scratchRoot, projectIcon: { kind: 'lucide', name: 'message-square-dashed', color: 'gray' }, faviconPath: null, defaultModelSelection: null, createdAt: now, updatedAt: now };
        projects.set(scratchId, made);
        pushShell({ kind: 'project.updated', project: made });
      }
      commands.push({ type: 'ensureScratch', projectId: scratchId });
      return respond(socket, id, { projectId: scratchId });
    }
    if (tag === 'projects.mutate' && payload.type === 'project.create') {
      // T3's project create (contracts' ProjectMutation, ProjectCreatePayload; apps/server/src/project/ProjectService.ts):
      // a client-chosen id; a folder another project has is refused; the project comes back and the shell hears of it.
      commands.push({ ...payload });
      const taken = [...projects.values()].find((one) => one.workspaceRoot === payload.workspaceRoot);
      if (taken) return refuse(socket, id, `Workspace ${payload.workspaceRoot} already belongs to project ${taken.id}.`);
      const now = new Date().toISOString();
      const made = { ...project, id: payload.projectId, title: payload.title, workspaceRoot: payload.workspaceRoot, projectIcon: null, faviconPath: null, defaultModelSelection: payload.defaultModelSelection ?? null, scripts: [], archivedAt: null, pinnedAt: null, createdAt: now, updatedAt: now };
      projects.set(made.id, made);
      pushShell({ kind: 'project.updated', project: made });
      return respond(socket, id, made);
    }
    if (tag === 'agentSessions.scan') {
      // contracts' AgentSessionScanResult: one candidate a project folder (a worktree's sessions counted toward its main
      // checkout: the test's `root`), with the project T3 has there, its sources, count and last activity.
      commands.push({ type: 'agentSessions.scan' });
      const byPath = new Map();
      for (const one of agentSessions) {
        const at = one.root ?? one.cwd;
        const had = byPath.get(at) ?? { path: at, title: path.basename(at), sources: [], threadCount: 0, lastActiveAt: null };
        if (!had.sources.includes(one.source)) had.sources.push(one.source);
        had.threadCount += 1;
        const last = new Date(one.mtimeMs).toISOString();
        if (had.lastActiveAt === null || last > had.lastActiveAt) had.lastActiveAt = last;
        byPath.set(at, had);
      }
      const candidates = [...byPath.values()].map((one) => {
        const known = [...projects.values()].find((p) => p.workspaceRoot === one.path);
        return { ...one, ...(known ? { projectId: known.id } : {}), alreadyImported: known !== undefined, git: null };
      });
      return respond(socket, id, { candidates, scannedAt: new Date().toISOString() });
    }
    if (tag === 'agentSessions.import') {
      // T3's AgentSessionImporter.importRecentAgentThreads (read only): the project's sessions of the last 30 days (by
      // their file's last write), each a thread `import:<instance>:<session id>`, settled, its history as run-less
      // messages and items; one taken in before is left as it is. contracts' AgentSessionImportResult comes back.
      commands.push({ type: 'agentSessions.import', ...payload });
      const target = projects.get(payload.projectId);
      if (!target) return send(socket, { _tag: 'Exit', requestId: id, exit: { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'AgentSessionImportProjectNotFoundError', projectId: payload.projectId } } } });
      if (payload.expectedWorkspaceRoot !== undefined && payload.expectedWorkspaceRoot !== target.workspaceRoot) return send(socket, { _tag: 'Exit', requestId: id, exit: { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'AgentSessionImportProjectChangedError', projectId: payload.projectId } } } });
      let importedCount = 0;
      const skippedCount = 0;
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      for (const one of agentSessions) {
        if ((one.root ?? one.cwd) !== target.workspaceRoot) continue;
        if (one.mtimeMs < cutoff) continue;
        const instance = one.providerInstanceId ?? one.source;
        const threadId = `import:${instance}:${one.sessionId}`;
        if (importedSessions.has(threadId)) continue;
        importedSessions.add(threadId);
        const createdAt = one.messages[0]?.createdAt ?? new Date(one.mtimeMs).toISOString();
        const updatedAt = new Date(one.mtimeMs).toISOString();
        const model = one.source === 'codex' ? 'gpt-5.4' : 'claude-opus-4-7';
        const thread = { ...shellTemplate, id: threadId, projectId: target.id, title: one.title, providerInstanceId: instance, modelSelection: { instanceId: instance, model }, runtimeMode: 'full-access', interactionMode: 'default', branch: null, worktreePath: null, linkedPullRequest: null, historyOrigin: 'v1_import', lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId }, forkedFrom: null, tags: [], issues: [], createdBy: 'system', creationSource: 'server', createdAt, updatedAt, archivedAt: null, settledOverride: 'settled', settledAt: updatedAt, unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null, lastVisitedAt: null, latestRunId: null, latestRunStartedAt: null, latestRunCompletedAt: null, pendingRuntimeRequest: null, latestVisibleMessage: one.messages.length > 0 ? { role: one.messages.at(-1).role, text: one.messages.at(-1).text, createdAt: one.messages.at(-1).createdAt } : null };
        shells.set(threadId, { location: 'active', thread });
        const t = { sequence: 0, log: [], projection: emptyProjection({ ...thread }), subscribers: new Set(), pending: null, runs: 0 };
        threads.set(threadId, t);
        one.messages.forEach((message, index) => {
          const suffix = String(index).padStart(6, '0');
          const messageId = `${threadId}:${suffix}`;
          const itemId = `agent-session-import:v2:turn-item:${threadId}:${suffix}`;
          const common = { id: itemId, threadId, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: index + 1, status: 'completed', title: null, startedAt: message.createdAt, completedAt: message.createdAt, updatedAt: message.createdAt };
          pushEvent(threadId, { id: `agent-session-import:v2:message:${threadId}:${suffix}`, type: 'message.updated', threadId, occurredAt: message.createdAt, payload: { createdBy: message.role === 'user' ? 'user' : 'agent', creationSource: 'server', id: messageId, threadId, runId: null, nodeId: null, role: message.role, text: message.text, attachments: [], streaming: false, createdAt: message.createdAt, updatedAt: message.createdAt } });
          pushEvent(threadId, { id: itemId, type: 'turn-item.updated', threadId, occurredAt: message.createdAt, payload: message.role === 'user' ? { ...common, createdBy: 'user', creationSource: 'server', type: 'user_message', messageId, inputIntent: 'turn_start', text: message.text, attachments: [] } : { ...common, type: 'assistant_message', messageId, text: message.text, streaming: false } });
        });
        pushShell({ kind: 'thread.updated', location: 'active', thread });
        importedCount += 1;
      }
      return respond(socket, id, { importedCount, skippedCount });
    }
    if (tag === 'projects.mutate' && payload.type === 'project.delete') {
      // T3's project delete (ProjectService.ts): refused with threads unless `force`, which deletes them first.
      if (!projects.has(payload.projectId)) return refuse(socket, id, 'Project not found');
      const mine = [...shells.values()].filter((one) => one.thread.projectId === payload.projectId).map((one) => one.thread.id);
      if (mine.length > 0 && payload.force !== true) return refuse(socket, id, 'Project is not empty');
      for (const threadId of mine) deleteThread(threadId);
      projects.delete(payload.projectId);
      commands.push({ type: 'project.delete', projectId: payload.projectId, force: payload.force === true });
      pushShell({ kind: 'project.removed', projectId: payload.projectId });
      return respond(socket, id, {});
    }
    if (tag === 'projects.mutate' && payload.type === 'project.update') {
      // T3's project update (contracts' ProjectMutation; the server's ProjectCommands.ts): `archived` sets `archivedAt`
      // (kept as it was when the project is archived already), `pinned` and `title` as given; the project comes back.
      const had = projects.get(payload.projectId);
      if (!had) return refuse(socket, id, 'Project not found');
      const now = new Date().toISOString();
      const made = {
        ...had,
        ...(payload.title !== undefined ? { title: payload.title } : {}),
        ...(payload.pinned !== undefined ? { pinnedAt: payload.pinned ? (had.pinnedAt ?? now) : null } : {}),
        ...(payload.archived !== undefined ? { archivedAt: payload.archived ? (had.archivedAt ?? now) : null } : {}),
        updatedAt: now,
      };
      projects.set(made.id, made);
      if (made.id === project.id) Object.assign(project, made);
      pushShell({ kind: 'project.updated', project: made });
      commands.push({ ...payload });
      return respond(socket, id, made);
    }
    if (tag === 'projects.createFromThread') {
      // T3's Make it a project: a project of its own under its `projects/` folder, the thread re-homed into it (the
      // server's `thread.project.adopt-folder`, then `thread.metadata-updated` with the new projectId).
      const known = shells.get(payload.threadId);
      if (!known) return refuse(socket, id, 'Thread not found');
      const projectId = randomUUID();
      const now = new Date().toISOString();
      const root = known.thread.worktreePath ?? path.join(path.dirname(scratchRoot), 'projects', folderWords(known.thread.title) || 'project');
      const made = { ...project, id: projectId, title: known.thread.title, workspaceRoot: root, projectIcon: null, faviconPath: null, defaultModelSelection: null, createdAt: now, updatedAt: now };
      projects.set(projectId, made);
      pushShell({ kind: 'project.updated', project: made });
      touchShell(payload.threadId, { projectId, worktreePath: null });
      const t = threads.get(payload.threadId);
      if (t) pushEvent(payload.threadId, { type: 'thread.metadata-updated', payload: { ...t.projection.thread, projectId } });
      commands.push({ type: 'createFromThread', threadId: payload.threadId, projectId });
      return respond(socket, id, { projectId });
    }
    if (tag === 'orchestration.getThreadFamily') {
      const root = shells.get(payload.threadId)?.thread.lineage?.rootThreadId ?? payload.threadId;
      return respond(socket, id, { snapshotSequence: shellSequence, threads: [...shells.values()].filter((one) => one.location === 'active' && (one.thread.lineage?.rootThreadId ?? one.thread.id) === root).map((one) => one.thread) });
    }
    if (tag === 'orchestration.searchThreads') {
      // Titles first, then the messages' text, as T3's contracts order them (threadSearch.ts); each match with its snippet.
      const words = String(payload.query ?? '').toLowerCase();
      const wanted = Array.isArray(payload.projectIds) && payload.projectIds.length > 0 ? new Set(payload.projectIds) : null;
      const matches = [];
      const found = [];
      for (const [threadId, t] of threads) {
        const shell = shells.get(threadId)?.thread;
        if (!shell || (wanted && !wanted.has(shell.projectId))) continue;
        let hit = false;
        if (String(shell.title ?? '').toLowerCase().includes(words)) {
          matches.push({ threadId, projectId: shell.projectId, source: 'user', snippet: shell.title.slice(0, 240), messageCreatedAt: shell.createdAt ?? null, quality: 1, hits: 1 });
          hit = true;
        }
        for (const message of t.projection.messages ?? []) {
          const text = String(message.text ?? '');
          const at = text.toLowerCase().indexOf(words);
          if (at === -1) continue;
          matches.push({ threadId, projectId: shell.projectId, source: message.role === 'user' ? 'user' : 'assistant', snippet: text.slice(Math.max(0, at - 40), at + 200), messageCreatedAt: message.createdAt ?? null, quality: 1, hits: 1, messageId: message.id });
          hit = true;
          break;
        }
        if (hit) found.push(shell);
      }
      return respond(socket, id, { matches: matches.slice(0, payload.limit ?? 50), snapshotSequence: shellSequence, threads: found });
    }
    if (tag === 'orchestration.getFullThreadDiff') {
      commands.push({ type: 'getFullThreadDiff', ...payload });
      return respond(socket, id, { diff: options.fullDiff ?? '', truncated: false });
    }
    if (tag === 'scheduledTasks.subscribe') {
      const sub = { id, socket };
      subs.set(id, sub);
      scheduledSubs.add(sub);
      return chunk(sub, [{ tasks: [...scheduled.values()], timeZone: 'Asia/Tokyo' }]);
    }
    if (tag === 'scheduledTasks.upsert' || tag === 'scheduledTasks.setEnabled' || tag === 'scheduledTasks.delete' || tag === 'scheduledTasks.runNow') {
      commands.push({ type: tag, ...payload });
      const tell = () => {
        for (const sub of scheduledSubs) chunk(sub, [{ tasks: [...scheduled.values()], timeZone: 'Asia/Tokyo' }]);
      };
      if (tag === 'scheduledTasks.upsert') {
        const now = new Date().toISOString();
        const had = payload.id ? scheduled.get(payload.id) : null;
        if (payload.id && payload.requireExisting && !had) return refuse(socket, id, 'Scheduled task not found');
        const task = { id: payload.id ?? randomUUID(), title: payload.title, prompt: payload.prompt, enabled: payload.enabled, schedule: payload.schedule, projectId: payload.projectId, threadId: payload.threadId ?? had?.threadId ?? null, threadMode: payload.threadMode ?? had?.threadMode ?? (payload.threadId ? 'continue' : 'new_thread'), workspaceStrategy: payload.workspaceStrategy, modelSelection: payload.modelSelection, runtimeMode: payload.runtimeMode, interactionMode: payload.interactionMode, createdBy: payload.createdBy ?? 'user', creationSource: payload.creationSource ?? 'web', createdAt: had?.createdAt ?? now, updatedAt: now, nextRunAt: payload.enabled ? new Date(Date.now() + 3_600_000).toISOString() : null, lastRunAt: had?.lastRunAt ?? null, lastRunStatus: had?.lastRunStatus ?? 'never', lastRunError: null, runCount: had?.runCount ?? 0 };
        scheduled.set(task.id, task);
        tell();
        return respond(socket, id, { task });
      }
      const task = scheduled.get(payload.id);
      if (!task) return refuse(socket, id, 'Scheduled task not found');
      if (tag === 'scheduledTasks.delete') {
        scheduled.delete(payload.id);
        tell();
        return respond(socket, id, { id: payload.id });
      }
      if (tag === 'scheduledTasks.setEnabled') task.enabled = payload.enabled;
      else {
        task.lastRunAt = new Date().toISOString();
        task.lastRunStatus = 'succeeded';
        task.runCount += 1;
      }
      task.updatedAt = new Date().toISOString();
      tell();
      return respond(socket, id, { task });
    }
    if (tag === 'issues.list') return respond(socket, id, { viewers: {}, trackers: [], entries: issues.filter((one) => !payload.projectId || one.projectId === payload.projectId), errors: [], nextCursors: {} });
    if (tag === 'issues.candidates') return respond(socket, id, { labels: options.issueLabels ?? [], assignees: [] });
    if (tag === 'issues.comments') return respond(socket, id, { comments: [], nextCursor: null });
    if (tag === 'issues.setState' || tag === 'issues.comment') {
      commands.push({ type: tag, ...payload });
      return respond(socket, id, undefined);
    }
    // ----- the stand-in's host: pull requests the stacked action opened (contracts' pullRequest.ts) -----
    if (tag === 'pullRequests.runAction' || tag === 'pullRequests.replyToThread' || tag === 'pullRequests.setThreadResolution' || tag === 'pullRequests.submitReview' || tag === 'pullRequests.update') {
      commands.push({ type: tag, ...payload });
      const pr = prOf(payload);
      // A pull request a test listed (`pulls`) without the host's record: the call is only recorded.
      if (!pr && pulls.some((one) => one.number === payload.number)) return respond(socket, id, undefined);
      if (!pr) return refuse(socket, id, `No pull request #${payload.number}`);
      const now = new Date().toISOString();
      try {
        if (tag === 'pullRequests.runAction') return respond(socket, id, payload.replyWithSummary ? runPrAction(pr, payload) : (runPrAction(pr, payload), undefined));
        if (tag === 'pullRequests.replyToThread') {
          const thread = pr.threads.find((one) => one.id === payload.threadId);
          if (!thread) return refuse(socket, id, 'No such thread');
          thread.comments.push({ id: `PRRC_${randomUUID().slice(0, 8)}`, author: { login: 'you', name: null, avatarUrl: null }, body: payload.body, createdAt: now, url: null });
          thread.commentCount = thread.comments.length;
        } else if (tag === 'pullRequests.setThreadResolution') {
          const thread = pr.threads.find((one) => one.id === payload.threadId);
          if (!thread) return refuse(socket, id, 'No such thread');
          thread.isResolved = payload.resolved;
        } else if (tag === 'pullRequests.submitReview') {
          pr.reviews.push({ id: `PRR_${randomUUID().slice(0, 8)}`, kind: 'review', author: { login: 'you', name: null, avatarUrl: null }, body: payload.body, createdAt: now, url: null, path: null, reviewState: payload.verdict === 'approve' ? 'approved' : payload.verdict === 'request-changes' ? 'changes-requested' : 'commented' });
          if (payload.verdict === 'approve') pr.reviewDecision = 'approved';
          else if (payload.verdict === 'request-changes') pr.reviewDecision = 'changes-requested';
          pr.updatedAt = now;
          syncPrLinks(pr);
        } else if (tag === 'pullRequests.update') {
          if (payload.title) pr.title = payload.title;
          if (payload.body !== undefined) pr.body = payload.body;
          pr.updatedAt = now;
          syncPrLinks(pr);
        }
      } catch (error) {
        return refuse(socket, id, error instanceof Error ? error.message : String(error));
      }
      return respond(socket, id, undefined);
    }
    if (tag === 'pullRequests.list') return respond(socket, id, { viewers: {}, providers: [], entries: [...pulls, ...[...prs.values()].map((pr) => ({ provider: 'github', host: 'github.com', projectId: pr.projectId, projectTitle: project.title, repository: pr.repository, number: pr.number, title: pr.title, url: pr.url, author: pr.author, headBranch: pr.headBranch, baseBranch: pr.baseBranch, state: pr.state, isDraft: pr.isDraft, mergeability: pr.mergeability, additions: 0, deletions: 0, createdAt: pr.createdAt, updatedAt: pr.updatedAt, viewerReviewRequested: false, labels: [], reviewDecision: pr.reviewDecision ?? undefined, checksState: pr.checksState ?? undefined }))].filter((one) => (!payload.projectId || one.projectId === payload.projectId) && (!one.state || payload.state === 'all' || !payload.state || one.state === payload.state)), errors: [], truncated: false, nextCursors: {} });
    if (tag === 'pullRequests.checks') {
      const pr = prOf(payload);
      return respond(socket, id, pr ? { state: pr.state, checks: pr.checks } : null);
    }
    if (tag === 'pullRequests.detail') {
      const pr = prOf(payload);
      if (!pr) return refuse(socket, id, `No pull request #${payload.number}`);
      return respond(socket, id, prDetail(pr));
    }
    if (tag === 'pullRequests.activity') {
      const pr = prOf(payload);
      if (!pr) return refuse(socket, id, `No pull request #${payload.number}`);
      return respond(socket, id, { author: pr.author, reviewers: [], comments: pr.reviews, commentCount: pr.reviews.length, commentsTruncated: false, reviewThreads: pr.threads, commits: [] });
    }
    if (tag === 'pullRequests.threadComments') return respond(socket, id, { comments: [], nextCursor: null });
    if (tag === 'vcs.removeWorktree') {
      commands.push({ type: tag, ...payload });
      // A checkout that is not on this disk (the recordings' project): recorded alone.
      if (git(payload.cwd, ['rev-parse', '--is-inside-work-tree']).code !== 0) return respond(socket, id, undefined);
      const removed = git(payload.cwd, ['worktree', 'remove', ...(payload.force ? ['--force'] : []), payload.path]);
      if (removed.code !== 0) return refuse(socket, id, `git worktree remove failed: ${removed.stderr.trim()}`);
      return respond(socket, id, undefined);
    }
    if (tag === 'subscribeVcsStatus') {
      const sub = { id, socket, cwd: payload.cwd };
      subs.set(id, sub);
      if (!vcsSubs.has(payload.cwd)) vcsSubs.set(payload.cwd, new Set());
      vcsSubs.get(payload.cwd).add(sub);
      commands.push({ type: tag, cwd: payload.cwd });
      return chunk(sub, [{ _tag: 'snapshot', local: vcsLocal(payload.cwd), remote: vcsRemote(payload.cwd) }]);
    }
    if (tag === 'vcs.refreshStatus') return respond(socket, id, { ...vcsLocal(payload.cwd), ...(vcsRemote(payload.cwd) ?? { hasUpstream: false, aheadCount: 0, behindCount: 0, pr: null }) });
    if (tag === 'pullRequests.generateReviewGuide') {
      commands.push({ type: tag, ...payload });
      return respond(socket, id, { guide: null });
    }
    if (tag === 'server.getUsageSummary') {
      commands.push({ type: tag, ...payload });
      return respond(socket, id, { contractVersion: 6, readAt: new Date().toISOString(), timeZone: payload.timeZone, sinceDay: payload.sinceDay, untilDay: payload.untilDay, buckets: options.usage?.buckets ?? [], sources: options.usage?.sources ?? [], pricing: { status: 'unavailable', source: 'none', fetchedAt: null, knownModels: 0 }, scanDurationMs: 1 });
    }
    if (tag === 'vcs.listRefs') return respond(socket, id, { refs: (options.refs ?? ['main']).map((name) => ({ name, kind: 'local' })), isRepo: true, hasPrimaryRemote: false, nextCursor: null, totalCount: (options.refs ?? ['main']).length });
    if (tag === 'git.runStackedAction') {
      commands.push({ type: tag, ...payload });
      // A checkout a test made: real git. Elsewhere (the recordings' project, which is not on this disk): the result alone.
      if (git(payload.cwd, ['rev-parse', '--is-inside-work-tree']).code !== 0) return respond(socket, id, { action: payload.action, branch: { status: 'skipped_not_requested' }, commit: { status: 'skipped_no_changes' }, push: { status: 'skipped_not_requested' }, pr: { status: 'skipped_not_requested' }, toast: { title: 'Nothing to commit', cta: { kind: 'none' } } });
      try {
        return respond(socket, id, runStackedAction(payload));
      } catch (error) {
        return refuse(socket, id, error instanceof Error ? error.message : String(error));
      }
    }
    refuse(socket, id, `The stand-in does not know ${tag}`);
  };

  // ----- HTTP ----------------------------------------------------------------------------------------
  const body = (req) => new Promise((resolve) => {
    let text = '';
    req.on('data', (part) => (text += part));
    req.on('end', () => resolve(text));
  });
  const json = (res, status, value) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const known = (req) => {
    const auth = String(req.headers.authorization ?? '');
    const token = auth.replace(/^(Bearer|DPoP) /, '');
    return tokens.has(token) ? token : null;
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/.well-known/t3/environment') return json(res, 200, { ...environment, orchestrationProtocolVersion: protocol });
    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      const form = new URLSearchParams(await body(req));
      const dpop = typeof req.headers.dpop === 'string' && req.headers.dpop.split('.').length === 3;
      if (form.get('subject_token_type') === 'urn:ietf:params:oauth:token-type:access_token') {
        if (!dpop || !tokens.has(form.get('subject_token') ?? '')) return json(res, 401, { error: 'invalid_credential' });
        const token = randomBytes(24).toString('base64url');
        tokens.set(token, { kind: 'dpop' });
        commands.push({ type: 'renew' });
        return json(res, 200, { access_token: token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'DPoP', expires_in: options.tokenSeconds ?? 3600, scope: grant ?? 'orchestration:read orchestration:operate source-control:write diagnostics:read' });
      }
      const subject = form.get('subject_token') ?? '';
      if (!pairing.has(subject)) return json(res, 401, { error: 'invalid_credential' });
      pairing.delete(subject);
      const token = randomBytes(24).toString('base64url');
      tokens.set(token, { kind: dpop ? 'dpop' : 'bearer' });
      commands.push({ type: 'paired', dpop, scope: form.get('scope'), label: form.get('client_label') });
      // The grant is what was asked (T3's device path narrows its default grant to the request), or the narrower set a test gives.
      const granted = grant ?? form.get('scope') ?? '';
      return json(res, 200, { access_token: token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: dpop ? 'DPoP' : 'Bearer', expires_in: options.tokenSeconds ?? 3600, scope: granted });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/auth/websocket-ticket')) {
      if (!known(req)) return json(res, 401, { error: 'unauthorized' });
      const ticket = randomBytes(18).toString('base64url');
      tickets.add(ticket);
      return json(res, 200, { ticket, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    }
    const history = /^\/api\/orchestration\/threads\/([^/]+)\/history$/.exec(url.pathname);
    if (req.method === 'GET' && history) {
      if (!known(req)) return json(res, 401, { error: 'unauthorized' });
      const t = threads.get(decodeURIComponent(history[1]));
      const cursor = JSON.parse(Buffer.from(url.searchParams.get('cursor') ?? '', 'base64url').toString('utf8') || '{"older":[]}');
      const older = cursor.older ?? [];
      const page = older.slice(-historyPageSize);
      const rest = older.slice(0, -historyPageSize);
      const ids = new Set(page);
      const items = (t?.projection.turnItems ?? []).filter((item) => ids.has(item.runId)).map((item, position) => ({ position, visibility: 'local', sourceThreadId: item.threadId, sourceItemId: item.id, item }));
      return json(res, 200, { snapshotSequence: t?.sequence ?? 0, items, nextCursor: rest.length > 0 ? Buffer.from(JSON.stringify({ older: rest })).toString('base64url') : null, hasMoreHistory: rest.length > 0 });
    }
    const transcript = /^\/api\/orchestration\/threads\/([^/]+)\/transcript$/.exec(url.pathname);
    if (req.method === 'GET' && transcript) {
      if (!known(req)) return json(res, 401, { error: 'unauthorized' });
      const threadId = decodeURIComponent(transcript[1]);
      const t = threads.get(threadId);
      if (!t) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { threadId, title: shells.get(threadId)?.thread.title ?? '', updatedAt: new Date().toISOString(), items: t.projection.turnItems.map((item, position) => ({ position, visibility: 'local', sourceThreadId: threadId, sourceItemId: item.id, item })) });
    }
    const asset = /^\/api\/assets\/([\w-]+)\.sig\/[^/]+$/.exec(url.pathname);
    if (req.method === 'GET' && asset) {
      const kept = stored.get(Buffer.from(asset[1], 'base64url').toString());
      if (!kept) return json(res, 404, { error: 'not_found' });
      res.writeHead(200, { 'content-type': kept.mimeType, 'content-length': kept.bytes.length });
      return res.end(kept.bytes);
    }
    if (req.method === 'GET' && url.pathname === '/ws') {
      res.writeHead(url.searchParams.get('orchestrationProtocol') === String(protocol) ? 400 : 426);
      return res.end();
    }
    json(res, 404, { error: 'not_found' });
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws' || url.searchParams.get('orchestrationProtocol') !== String(protocol)) {
      socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n');
      return;
    }
    const ticket = url.searchParams.get('wsTicket') ?? '';
    if (!tickets.delete(ticket)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    const subs = new Map();
    let buffer = Buffer.alloc(0);
    const gone = () => {
      sockets.delete(socket);
      for (const sub of subs.values()) {
        shellSubs.delete(sub);
        scheduledSubs.delete(sub);
        for (const set of vcsSubs.values()) set.delete(sub);
        for (const t of threads.values()) t.subscribers.delete(sub);
      }
    };
    socket.on('close', gone);
    socket.on('error', gone);
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        const read = readWsFrame(buffer);
        if (!read) break;
        buffer = buffer.subarray(read.used);
        if (read.opcode === 8) return socket.end();
        if (read.opcode === 9) socket.write(wsFrame(read.payload, 10));
        if (read.opcode !== 1) continue;
        // How many frames Mozel sent hold a text (a secret's test counts the frames that carry its value).
        if (watched.length > 0) {
          const text = read.payload.toString('utf8');
          for (const one of watched) if (text.includes(one.text)) one.frames += 1;
        }
        const frame = JSON.parse(read.payload.toString('utf8'));
        if (frame._tag === 'Ping') send(socket, { _tag: 'Pong' });
        else if (frame._tag === 'Request') void request(socket, frame, subs);
        else if (frame._tag === 'Interrupt') {
          const sub = subs.get(frame.requestId);
          if (sub) {
            shellSubs.delete(sub);
            configSubs.delete(sub);
            scheduledSubs.delete(sub);
            for (const set of vcsSubs.values()) set.delete(sub);
            for (const t of threads.values()) t.subscribers.delete(sub);
            subs.delete(frame.requestId);
          }
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const runtimeFile = home ? path.join(home, 'userdata', 'server-runtime.json') : null;
  const writeRuntime = () => {
    if (!runtimeFile) return;
    mkdirSync(path.dirname(runtimeFile), { recursive: true });
    writeFileSync(runtimeFile, JSON.stringify({ version: 1, pid: process.pid, port, origin, startedAt: new Date().toISOString(), serverVersion: environment.serverVersion }));
  };
  writeRuntime();

  return {
    port,
    origin,
    commands,
    cardAnswers,
    /** From now on, counts the frames Mozel sends that hold `text`; read the count with the returned function. */
    watch(text) {
      const one = { text, frames: 0 };
      watched.push(one);
      return () => one.frames;
    },
    threadIds: { a: one.threadId, b: three.threadId },
    projectRoot: project.workspaceRoot,
    projectId: project.id,
    /** A one-time pairing link, as T3's Settings › Sharing & access makes one. */
    pairingLink() {
      const token = randomBytes(24).toString('base64url');
      pairing.add(token);
      return `${origin}/pair#token=${token}`;
    },
    /** A token as `t3 auth session issue` gives one (a plain bearer token). */
    bearer() {
      const token = randomBytes(24).toString('base64url');
      tokens.set(token, { kind: 'bearer' });
      return token;
    },
    tokenKinds: () => [...tokens.values()].map((one) => one.kind),
    /** Another client of T3's says something in a thread: its run plays as the recorded one did (the command run; the prose answer with `answer`). */
    /** A provider's usage limits change in T3 (its probe read them again): every config subscriber hears `providerStatuses`. */
    limitsElsewhere(windows, instanceId = 'claudeAgent') {
      const provider = config.config.providers.find((one) => one.instanceId === instanceId);
      if (!provider) throw new Error(`No provider ${instanceId}`);
      provider.usageLimits = { checkedAt: new Date().toISOString(), windows };
      pushProviders();
    },
    otherClientSends: (threadId, words, answer) => (answer === undefined ? startRun(threadId, words, 'command') : startRun(threadId, words, 'prose', undefined, answer)),
    /**
     * What the agent answers in the next run a message or a launch starts (from any client): the recorded prose run with
     * these words as its answer, streamed as the recording streamed its own. One run; then the recorded runs again.
     */
    nextAnswer(text) {
      nextAnswerText = text;
    },
    /** From now on a launch makes its thread `make` ms after it was asked, answers `reply` ms after that, and begins its run `run` ms later. */
    launchesTake(times) {
      launchTimes = { make: times.make ?? 0, reply: times.reply ?? 0, run: times.run ?? 0 };
    },
    /** The next launch is refused in these words (after its `make` time). */
    launchFails(words) {
      launchRefusal = words;
    },
    /** What a recorded command printed, when its line is opened (T3's `getTurnItem`, which carries the output): by the command. */
    setOutput(input, text) {
      options.outputs = { ...(options.outputs ?? {}), [input]: text };
    },
    /** Another agent (or T3 Code itself, `source: 'server'`) sent the words, or they steered a turn: T3's records say so. */
    sentAs: (threadId, words, shape) => startRun(threadId, words, 'command', shape),
    /** A run at work that stays so (run3 up to just before its request) until `runEnds`. */
    runHolds: async (threadId, words) => {
      const t = threads.get(threadId);
      if (!t) return;
      const { steps } = runOf(three, three.threadId, threadId, words, 0, Infinity);
      t.runs += 1;
      const at = steps.findIndex((step) => step.stream === 'thread' && step.value.event?.type === 'turn-item.updated' && step.value.event.payload.type === 'approval_request');
      t.held = steps.slice(at);
      await play(threadId, steps.slice(0, at));
    },
    /** The held run goes on to its end (its request comes and is answered on the way). */
    runEnds: async (threadId) => {
      const t = threads.get(threadId);
      if (!t?.held) return;
      const rest = t.held;
      t.held = null;
      await play(threadId, rest);
    },
    /** A run that asks for an approval and waits (run3 up to its request). */
    approvalWaits: (threadId, words, shape) => startRun(threadId, words, 'approval', shape),
    /**
     * A card only the user answers, in the thread's last run, as T3's server records it (Orchestrator.ts' `secret_request`,
     * `link_request`, `feedback_request` items: status `waiting`, its own status `pending`): `fields` are the card's own
     * (a secret's `label`, `reason`, `url`, `fields`, `delivery`; a link's `url`, `reason`, `requestedAccess`; a report's
     * `preview`, `conversationTrace`). Its item id is returned.
     */
    cardWaits(threadId, type, fields) {
      const t = threads.get(threadId);
      if (!t) throw new Error(`No thread ${threadId}`);
      const run = t.projection.runs.at(-1);
      const now = new Date().toISOString();
      const statusKey = type === 'secret_request' ? 'secretStatus' : type === 'link_request' ? 'linkStatus' : 'feedbackStatus';
      const ordinal = Math.max(0, ...t.projection.turnItems.map((one) => one.ordinal ?? 0)) + 1;
      const item = { id: `turn-item:${type.replace('_', '-')}:${randomUUID()}`, threadId, runId: run?.id ?? null, nodeId: null, providerThreadId: run?.providerThreadId ?? null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal, status: 'waiting', title: fields.label ?? null, startedAt: now, completedAt: null, updatedAt: now, type, ...fields, [statusKey]: 'pending' };
      pushEvent(threadId, { type: 'turn-item.updated', payload: item });
      return item.id;
    },
    /** The card is answered in another client of T3's (`saved`, `declined`, `sent`, `linked`, `cancelled`, ...): its item says so. */
    cardAnsweredElsewhere(threadId, itemId, status) {
      const t = threads.get(threadId);
      const item = t?.projection.turnItems.find((one) => one.id === itemId);
      if (!item) return;
      const statusKey = item.type === 'secret_request' ? 'secretStatus' : item.type === 'link_request' ? 'linkStatus' : 'feedbackStatus';
      const now = new Date().toISOString();
      pushEvent(threadId, { type: 'turn-item.updated', payload: { ...item, status: status === 'saved' || status === 'sent' || status === 'linked' ? 'completed' : 'cancelled', completedAt: now, updatedAt: now, [statusKey]: status } });
    },
    /** A run that asks a question and waits (the recorded one; as two questions, choice-only, or dismissible where asked). */
    questionWaits: (threadId, words, shape) => startRun(threadId, words, 'question', shape),
    /** The approval is answered in another client of T3's: the request resolves and the run goes on. */
    answeredElsewhere: async (threadId) => {
      const t = threads.get(threadId);
      if (!t?.pending) return;
      const rest = t.pending.after;
      t.pending = null;
      commands.push({ type: 'answered-elsewhere', threadId });
      await play(threadId, rest);
    },
    renameElsewhere: (threadId, title) => {
      touchShell(threadId, { title });
      const t = threads.get(threadId);
      if (t) pushEvent(threadId, { type: 'thread.metadata-updated', payload: { ...t.projection.thread, title } });
    },
    archiveElsewhere: (threadId) => touchShell(threadId, { archivedAt: new Date().toISOString() }),
    unarchiveElsewhere: (threadId) => touchShell(threadId, { archivedAt: null }),
    settleElsewhere: (threadId, settled) => touchShell(threadId, settled ? { settledOverride: 'settled', settledAt: new Date().toISOString() } : { settledOverride: 'active', settledAt: null }),
    /** Snoozed (an ISO time) or woken (null) in T3's own client. */
    snoozeElsewhere: (threadId, until) => touchShell(threadId, until ? { snoozedUntil: until, snoozedAt: new Date().toISOString() } : { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: new Date().toISOString() }),
    pinElsewhere: (threadId, pinned) => touchShell(threadId, pinned ? { pinnedAt: new Date().toISOString(), snoozedUntil: null, snoozedAt: null } : { pinnedAt: null, pinOrderKey: null }),
    autoSettleElsewhere: (threadId, enabled) => touchShell(threadId, { autoSettleDisabledAt: enabled ? null : new Date().toISOString() }),
    markUnreadElsewhere: (threadId) => markUnread(threadId),
    /** Its last run has ended with these words, unread, as T3's shell says it once the run is over (the replayed shell may lag). */
    restsElsewhere: (threadId, said) => touchShell(threadId, { status: 'idle', activityRunStatus: null, latestRunCompletedAt: new Date().toISOString(), latestVisibleMessage: { role: 'assistant', text: said }, lastVisitedAt: null }),
    /** Its last run stopped on an error, as T3's shell says it (`lastError`), read by nobody yet. */
    failElsewhere: (threadId, error) => touchShell(threadId, { lastError: error, status: 'idle', activityRunStatus: null, latestRunCompletedAt: new Date().toISOString() }),
    /** Another of T3's clients has the thread open (T3's own app): it is visited now, so T3 counts it read. */
    visitElsewhere: (threadId) => {
      const lastVisitedAt = new Date().toISOString();
      touchShell(threadId, { lastVisitedAt });
      // As T3 streams it to every client following the thread (contracts' OrchestrationV2ThreadVisit).
      if (threads.has(threadId)) pushEvent(threadId, { type: 'thread.visit-recorded', payload: { lastVisitedAt, opens: 1 } });
    },
    // ----- git and pull requests, from "T3's other client" and "the host" -----
    /** A thread given a checkout a test made (its project, its worktree, its branch), as T3's launch would have. */
    /**
     * Work T3 runs beside a thread whose run ended (the shell's `pendingBackgroundTasks`, contracts'
     * OrchestrationV2PendingBackgroundTask): a sub-agent, or a command the agent waits on (`awaited`). Empty: it is over.
     */
    backgroundElsewhere(threadId, tasks) {
      touchShell(threadId, { pendingBackgroundTasks: tasks });
    },
    checkoutElsewhere(threadId, { projectId, worktreePath, branch }) {
      touchShell(threadId, { ...(projectId ? { projectId } : {}), worktreePath: worktreePath ?? null, branch: branch ?? null });
      const t = threads.get(threadId);
      if (t) pushEvent(threadId, { type: 'thread.metadata-updated', payload: { ...t.projection.thread, ...(projectId ? { projectId } : {}), worktreePath: worktreePath ?? null, branch: branch ?? null } });
    },
    /** A commit made in T3's own client (its git button, with a message): real git, then T3's status stream says so. */
    commitElsewhere(cwd, message, files) {
      return runStackedAction({ cwd, action: 'commit', commitMessage: message, ...(files ? { filePaths: files } : {}) });
    },
    /** A push made in T3's own client. */
    pushElsewhere: (cwd) => runStackedAction({ cwd, action: 'push' }),
    /** The checkout changed by someone (a test's own git): T3's server would see it and tell its status stream. */
    vcsChanged: (cwd) => pushVcs(cwd),
    /** The host moved: checks passed or failed, a review came, a thread was opened on a line, the pull request was merged or closed there. */
    prElsewhere(number, patch) {
      const pr = prs.get(number);
      if (!pr) throw new Error(`No pull request #${number}`);
      const now = new Date().toISOString();
      if (patch.checks) {
        pr.checks = patch.checks;
        pr.checksState = pr.checks.some((one) => one.status === 'failure' || one.status === 'cancelled' || one.status === 'action-required') ? 'failing' : pr.checks.some((one) => one.status === 'pending') ? 'pending' : 'passing';
      }
      if (patch.review) {
        pr.reviews.push({ id: `PRR_${randomUUID().slice(0, 8)}`, kind: 'review', author: { login: patch.review.author ?? 'reviewer', name: null, avatarUrl: null }, body: patch.review.body ?? '', createdAt: now, url: null, path: null, reviewState: patch.review.state ?? 'commented' });
        if (patch.review.state === 'approved') pr.reviewDecision = 'approved';
        else if (patch.review.state === 'changes-requested') pr.reviewDecision = 'changes-requested';
      }
      if (patch.thread) pr.threads.push({ id: `PRRT_${randomUUID().replace(/-/g, '').slice(0, 20)}`, path: patch.thread.path, line: patch.thread.line ?? null, side: patch.thread.side ?? 'right', isResolved: false, isOutdated: false, comments: [{ id: `PRRC_${randomUUID().slice(0, 8)}`, author: { login: patch.thread.author ?? 'reviewer', name: null, avatarUrl: null }, body: patch.thread.body, createdAt: now, url: null }], commentCount: 1 });
      if (patch.state === 'merged') Object.assign(pr, { state: 'merged', mergedAt: now });
      else if (patch.state === 'closed') Object.assign(pr, { state: 'closed', closedAt: now });
      if (patch.mergeability) pr.mergeability = patch.mergeability;
      pr.updatedAt = now;
      syncPrLinks(pr);
    },
    /** The pull requests of the stand-in's host, as they stand. */
    prs: () => [...prs.values()].map((pr) => ({ number: pr.number, title: pr.title, body: pr.body, state: pr.state, isDraft: pr.isDraft, headBranch: pr.headBranch, baseBranch: pr.baseBranch, reviewDecision: pr.reviewDecision, checksState: pr.checksState, mergeMethod: pr.mergeMethod ?? null, reviews: pr.reviews.map((one) => ({ author: one.author.login, body: one.body, state: one.reviewState })), threads: pr.threads.map((one) => ({ id: one.id, path: one.path, line: one.line, isResolved: one.isResolved, comments: one.comments.map((c) => ({ author: c.author.login, body: c.body })) })) })),
    /** The thread's record as the stand-in's list has it (what a client's command set). */
    shellOf: (threadId) => shells.get(threadId) ?? null,
    /** T3's "No project" once a client asked for it (null before), and where its threads' folders go. */
    scratch: () => (scratchId ? { projectId: scratchId, root: scratchRoot } : null),
    /** The scheduled tasks as T3's page would list them. */
    scheduledTasks: () => [...scheduled.values()],
    /** Every thread the stand-in lists, with its project (for a test that counts what Mozel made). */
    threadsOf: (projectId) => [...shells.values()].filter((one) => one.thread.projectId === projectId).map((one) => one.thread),
    /** The project changed in T3's own client: its title, its icon (T3's kinds: lucide, emoji, monogram), its favicon. */
    projectElsewhere(patch) {
      const now = { ...project, ...patch, updatedAt: new Date().toISOString() };
      Object.assign(project, now);
      projects.set(project.id, now);
      pushShell({ kind: 'project.updated', project: now });
    },
    /** A project's icon set in T3's own client, looked up by its folder (T3's kinds: lucide, emoji, monogram). */
    iconElsewhere(root, projectIcon) {
      const found = [...projects.values()].find((one) => one.workspaceRoot === root);
      if (!found) throw new Error(`no project at ${root}`);
      const now = { ...found, projectIcon, updatedAt: new Date().toISOString() };
      projects.set(found.id, now);
      if (found.id === project.id) Object.assign(project, now);
      pushShell({ kind: 'project.updated', project: now });
    },
    /** A project added (or, with its id, changed) in T3's own client, with no thread: its id. */
    /** A project archived in T3's own window (its archivedAt set). */
    archiveProjectElsewhere(projectId) {
      const known = projects.get(projectId);
      if (!known) return;
      const now = { ...known, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      projects.set(projectId, now);
      if (project.id === projectId) Object.assign(project, now);
      pushShell({ kind: 'project.updated', project: now });
    },
    addProjectElsewhere({ id = randomUUID(), title, root }) {
      const now = new Date().toISOString();
      const made = { ...project, id, title, workspaceRoot: root, projectIcon: null, faviconPath: null, createdAt: projects.get(id)?.createdAt ?? now, updatedAt: now };
      projects.set(id, made);
      pushShell({ kind: 'project.updated', project: made });
      return id;
    },
    /**
     * A provider's sub-agent of `leadId`'s last run, as T3 0.1.11 shows one for Claude: a thread of its own in the shell
     * whose lineage names the lead, and a `subagent` item in the lead's run that names no child (Claude's adapter does not
     * expose it), tied by its title. `status`: running, then completed. Returns the child's id.
     */
    /**
     * A thread made in T3's own client, like another one (its project, its model), with nothing said yet: for scenes with
     * many. `projectId`: in another project (one `addProjectElsewhere` made), working in that project's folder.
     */
    threadElsewhere({ title, from, projectId }) {
      const template = shells.get(from)?.thread;
      if (!template) throw new Error('no such thread');
      const id = randomUUID();
      const now = new Date().toISOString();
      const other = projectId ? projects.get(projectId) : undefined;
      if (projectId && !other) throw new Error('no such project');
      const thread = { ...template, id, title, pinnedAt: null, archivedAt: null, settledOverride: null, createdAt: now, updatedAt: now, ...(other ? { projectId, worktreePath: null } : {}) };
      shells.set(id, { location: 'active', thread });
      threads.set(id, { sequence: 0, log: [], projection: emptyProjection({ ...thread }), subscribers: new Set(), pending: null, runs: 0 });
      pushShell({ kind: 'thread.updated', location: 'active', thread });
      return id;
    },
    subagentElsewhere(leadId, { title, status = 'running', asks, own }) {
      const lead = shells.get(leadId)?.thread;
      const t = threads.get(leadId);
      if (!lead || !t) throw new Error('no such lead');
      const childId = subagents.get(`${leadId}:${title}`) ?? `thread:subagent:${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const now = new Date().toISOString();
      if (!subagents.has(`${leadId}:${title}`)) {
        subagents.set(`${leadId}:${title}`, childId);
        // A provider's own (`creationSource: provider`, as T3's Claude adapter makes one: it cannot be sent messages), or
        // with `own` one of T3's `delegate_task` (made through its MCP server), a conversation of its own.
        const child = { ...lead, id: childId, title, creationSource: own ? 'mcp' : 'provider', createdBy: 'agent', latestUserAuthoredMessageAt: null, lineage: { parentThreadId: leadId, relationshipToParent: 'subagent', rootThreadId: leadId }, pendingRuntimeRequest: null, status: 'idle', activityRunStatus: null, pinnedAt: null, archivedAt: null, settledOverride: null, createdAt: now, updatedAt: now };
        shells.set(childId, { location: 'active', thread: child });
        threads.set(childId, { sequence: 0, log: [], projection: emptyProjection({ ...child }), subscribers: new Set(), pending: null, runs: 0 });
        pushShell({ kind: 'thread.updated', location: 'active', thread: child });
      }
      // It asks the user something of its own (the recorded approval, on its own thread), or (false) that was answered there.
      if (asks === true) void startRun(childId, title, 'approval');
      if (asks === false) void (async () => {
        const c = threads.get(childId);
        if (!c?.pending) return;
        const rest = c.pending.after;
        c.pending = null;
        await play(childId, rest);
      })();
      const runId = t.projection.runs.at(-1)?.id ?? '';
      pushEvent(leadId, { type: 'turn-item.updated', payload: { id: `turn-item:task:${childId}:subagent`, threadId: leadId, runId, nodeId: `node:task:${childId}`, type: 'subagent', status, title, subagentId: `node:task:${childId}`, origin: 'provider_native', driver: 'claudeAgent', providerInstanceId: 'claudeAgent', childThreadId: null, prompt: title, result: status === 'completed' ? 'done' : null, parentItemId: null, ordinal: 9_000_000, startedAt: now, completedAt: status === 'completed' ? now : null, updatedAt: now } });
      return childId;
    },
    /**
     * The agent shows a page (T3's html_render, an MCP tool of T3's own): the HTML kept as an attachment, and a finished
     * dynamic_tool item whose output names it, as MCP content blocks of JSON.
     */
    pageElsewhere(threadId, { title, html }) {
      const t = threads.get(threadId);
      if (!t) throw new Error('no such thread');
      const attachmentId = `page-${randomBytes(6).toString('hex')}`;
      stored.set(attachmentId, { mimeType: 'text/html', name: 'page.html', bytes: Buffer.from(html, 'utf8') });
      const runId = t.projection.runs.at(-1)?.id ?? '';
      const now = new Date().toISOString();
      pushEvent(threadId, { type: 'turn-item.updated', payload: { id: `turn-item:${attachmentId}`, threadId, runId, parentItemId: null, type: 'dynamic_tool', status: 'completed', toolName: 'mcp__t3-code__html_render', title: 'html_render', input: { title }, output: [{ type: 'text', text: JSON.stringify({ htmlRender: { attachmentId, title, height: 600 } }) }], createdAt: now, updatedAt: now } });
      return attachmentId;
    },
    /** The agent looks at a picture on this machine (a dynamic tool with `viewedImagePath`, as Codex's view_image). */
    viewedElsewhere(threadId, file) {
      const t = threads.get(threadId);
      if (!t) throw new Error('no such thread');
      const runId = t.projection.runs.at(-1)?.id ?? '';
      const now = new Date().toISOString();
      pushEvent(threadId, { type: 'turn-item.updated', payload: { id: `turn-item:view-${randomBytes(6).toString('hex')}`, threadId, runId, parentItemId: null, type: 'dynamic_tool', status: 'completed', toolName: 'view_image', title: 'view_image', input: { path: file }, viewedImagePath: file, output: {}, createdAt: now, updatedAt: now } });
    },
    /** The agent changed a file, with T3's own diff on the item (`diffStr`): a finished file_change in the last run. */
    editedElsewhere(threadId, { file, diff }) {
      const t = threads.get(threadId);
      if (!t) throw new Error('no such thread');
      const runId = t.projection.runs.at(-1)?.id ?? '';
      const now = new Date().toISOString();
      const id = `turn-item:edit-${randomBytes(6).toString('hex')}`;
      pushEvent(threadId, { type: 'turn-item.updated', payload: { id, threadId, runId, parentItemId: null, type: 'file_change', status: 'completed', fileName: file, diffStr: diff, createdAt: now, updatedAt: now } });
      return id;
    },
    /** A thread deleted for good in T3's own client: gone from its lists and from its projections, as `thread.delete` does. */
    deleteForGood: (threadId) => deleteThread(threadId),
    deleteElsewhere: (threadId) => {
      const known = shells.get(threadId);
      shells.delete(threadId);
      if (known) pushShell({ kind: 'thread.removed', location: known.location, threadId });
    },
    /** A thread with `runs` more runs of the recorded command run behind it (a long history). */
    async grow(threadId, runs) {
      const saved = delayMs;
      delayMs = 0;
      for (let i = 0; i < runs; i += 1) await startRun(threadId, `Message ${i + 1}`, 'command');
      delayMs = saved;
    },
    log: (threadId) => threads.get(threadId)?.log ?? [],
    /** Every socket is cut, as when the Mac sleeps or the network goes: the server stays. */
    drop() {
      for (const socket of sockets) socket.destroy();
    },
    setProtocol(next) {
      protocol = next;
    },
    /** What the next pairing is granted (null: what is asked), as T3's own grant policy might narrow it. */
    setGrant(next) {
      grant = next;
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      if (runtimeFile) rmSync(runtimeFile, { force: true });
    },
  };
}

// ----- RFC 6455, the little Mozel's client needs ----------------------------------------------------

function wsFrame(data, opcode = 1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
  return Buffer.concat([head, payload]);
}

function readWsFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskAt = offset;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (masked) for (let i = 0; i < payload.length; i += 1) payload[i] ^= buffer[maskAt + (i % 4)];
  return { opcode, payload, used: offset + length };
}

// Run by itself (`node e2e/fixtures/t3-fake.mjs <home>`), it serves until it is stopped and prints a pairing link.
if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const fake = await startFakeT3({ home: process.argv[2] });
  console.log(JSON.stringify({ origin: fake.origin, pairing: 'printed to stderr' }));
  console.error(fake.pairingLink());
}
