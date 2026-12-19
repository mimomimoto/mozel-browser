// IPC handlers of tasks: their list, making one, their changes, commits, merges and pushes (with the check for keys
// and tokens before a commit or a push), a project's origin and publishing, the keys of issue trackers, pull
// requests and how a branch lands; and the branch panels of T3 Code's threads and Orca's chats.

import path from 'node:path';
import { safeStorage, app, type MenuItemConstructorOptions } from 'electron';
import type { TaskPullRequest, EventChannel, EventPayloads, WebItem } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { MERGE_WORDS, mergeQuestion, type Question, type About } from '../../shared/ask.ts';
import { repoFacts, listBranches, gitRoot, gitOrigin, originUrl, hardenedGit } from '../git.ts';
import { fetchBranch as fetchOrigin } from '../git-write.ts';
import type { TaskManager } from '../tasks.ts';
import { PullRequests, type PullRequestResult } from '../pull-request.ts';
import { PullFinder } from '../pull-find.ts';
import { GitLabRequests } from '../gitlab.ts';
import { ForgejoRequests } from '../forgejo.ts';
import { AzureRequests } from '../azure.ts';
import { BitbucketRequests } from '../bitbucket.ts';
import { GitCafeRequests } from '../gitcafe.ts';
import { LinearIssues } from '../linear.ts';
import { JiraIssues } from '../jira.ts';
import { HostKeys } from '../host-keys.ts';
import { hostSender } from '../host-fetch.ts';
import { Hosts } from '../hosts.ts';
import { baseConflictWords, type Task, checksAsk, reviewAsk, type MergeWay } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { findProgram, agentEnvironment } from '../agent/shell-env.ts';
import { driverOf, titleFromPrompt } from '../../shared/agent.ts';
import { secretLines } from '../../shared/secret-scan.ts';
import { REPO_NAME } from '../../shared/repos.ts';
import { execFile } from 'node:child_process';
import type { PtyManager } from '../pty.ts';
import { serviceSession } from '../sessions.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { T3Link } from '../t3/link.ts';
import type { OrcaLink } from '../orca/link.ts';
import type { T3Side } from '../t3/side.ts';
import { T3Branch } from '../t3/branch.ts';
import { OrcaBranch } from '../orca/branch.ts';
import { MODE_OF_ACCESS } from '../../shared/t3-thread.ts';
import { NO_HOST_WORDS, type AgentHostRegistry } from '../agent-hosts.ts';
import type { T3Start } from './types.ts';
import { sealsNow } from './sealing.ts';
import type { Vaults } from '../vaults.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
export interface TaskHandlerDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly asker: AppAsker;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly pty: PtyManager;
  readonly scratchDir: string;
  readonly t3: T3Link;
  readonly launchInT3: (_input: T3Start) => Promise<string>;
  readonly t3Tasks: () => Task[];
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly openProjects: () => Array<{ name: string; folder: string }>;
  readonly t3Changed: () => void;
  readonly t3Side: T3Side;
  readonly orca: OrcaLink;
  readonly terminalCwd: () => string;
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  t3Branch: T3Branch | null;
  orcaBranch: OrcaBranch | null;
  readonly vaults: Vaults;
}

/**
 * Registers the tasks' handlers; returns the hosts of pull requests and issues the other handlers ask too.
 */
export function registerTaskHandlers(deps: TaskHandlerDeps) {
  const {
    userData, settings, state, send, hosts, asker, confirmed, openInNewTab, pty, scratchDir, t3, launchInT3, t3Tasks, agents, tasks, openProjects,
    t3Changed, t3Side, orca, terminalCwd, router, popupAt,
  } = deps;
  router.handle('task:list', () => [...tasks.list(), ...t3Tasks()]);
  router.handle('task:context', async ({ cwd }) => {
    // The folder the user chose; else where the tab in front is; else the project of the last task.
    // The tab of a task stands for its project, not for its own worktree: the next task starts
    // from the project's branch, not from on top of this one.
    const front = state.getActiveItem();
    const frontFolder = front?.kind === 'terminal' ? (tasks.ofSession(front.sessionId)?.root ?? pty.get(front.sessionId)?.cwd) : front?.kind === 'agent' ? (tasks.ofThread(front.threadId)?.root ?? front.cwd) : undefined;
    const folder = cwd && path.isAbsolute(cwd) ? cwd : (frontFolder || terminalCwd() || tasks.list()[0]?.root || null);
    const facts = folder ? await repoFacts(folder) : null;
    return {
      folder,
      repository: facts !== null,
      branch: facts?.branch ?? null,
      canIsolate: Boolean(facts?.head),
      presets: settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== ''),
      scratch: scratchDir,
      last: tasks.lastStart(),
    };
  });
  router.handle('task:scratch', async () => ({ folder: await tasks.scratch() }));
  router.handle('task:branches', async ({ folder }) => ({ list: path.isAbsolute(folder) ? await listBranches(folder, 'mozel') : [] }));
  // The desk's shelf: each project's card says its branch, or that it is no Git repository.
  router.handle('task:shelf', async ({ roots }) =>
    Promise.all(
      roots.filter((root) => path.isAbsolute(root)).map(async (root) => {
        const facts = await repoFacts(root).catch(() => null);
        return { root, repository: facts !== null, branch: facts?.branch ?? null };
      }),
    ),
  );
  router.handle('task:fetch-branch', async ({ folder, branch }) => {
    const root = path.isAbsolute(folder) ? await gitRoot(folder) : null;
    if (!root) return { ok: false as const, message: 'Not a Git repository' };
    // `git fetch origin <branch>` brings origin/<branch> up to date; the task starts from that.
    return (await fetchOrigin(root, branch)) ? { ok: true as const, ref: `origin/${branch}` } : { ok: false as const, message: `The branch ${branch} could not be fetched from origin` };
  });
  router.handle('task:create', async ({ prompt, presetId, cwd, isolation, start, onTop, images, from, race, issue, title, agent, host }) => {
    // A new conversation is a thread of T3's, begun with these words on the agent
    // chosen (Claude's or Codex's instance in T3; T3's default otherwise), its model where T3 offers it, else T3's own
    // default; in a project T3 knows, or T3's "No project" for a quick chat. A race tags each thread with its id; a
    // stack is a worktree from the other thread's branch; one that begins at a time is T3's scheduled task, run once.
    void issue;
    if (start?.after !== undefined) {
      // The host the task was asked of (an Orca project's desk names Orca), else the one that starts conversations: a
      // host without scheduled tasks says so in its own name, never in T3 Code's.
      const link = host !== undefined ? hosts.get(host) : hosts.launcher();
      const why = link ? link.whyNot() : NO_HOST_WORDS;
      if (!link || why !== null) throw new Error(why ?? 'The host could not be reached');
      if (link !== t3) throw new Error(`${link.name} keeps no task that begins at a time: start it now, or keep it for later`);
      const project = cwd === scratchDir || cwd.startsWith(scratchDir + path.sep) ? null : t3.projectOfRoot(cwd);
      if (!project) throw new Error('T3 Code does not know this project: add it in T3 Code first');
      const preset = settings.presets().find((one) => one.id === presetId);
      const driver = preset ? driverOf(preset) : null;
      const own = agent?.hostId === 't3' ? agent : null;
      const made = await t3.upsertScheduledTask({ title: (title ?? titleFromPrompt(prompt)).slice(0, 80) || 'Task', prompt, enabled: true, schedule: { type: 'once', runAt: new Date(start.after).toISOString() }, projectId: project.id, workspaceStrategy: isolation === 'worktree' ? { type: 'worktree', baseRef: from ?? 'HEAD' } : { type: 'root' }, modelSelection: { instanceId: own?.instanceId ?? (driver === 'codex' ? 'codex' : 'claudeAgent'), model: own?.model ?? start.model ?? 'default', options: [] }, runtimeMode: start.access ? MODE_OF_ACCESS[start.access] : 'full-access', interactionMode: start.plan ? 'plan' : 'default' });
      return { taskId: made, note: `It begins at ${new Date(start.after).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} as a scheduled task of T3 Code’s (its Scheduled tasks page lists it).` };
    }
    const threadId = await launchInT3({ prompt, presetId, cwd, isolation, from, onTop, start, images, ...(agent ? { agent } : {}), ...(host ? { host } : {}), ...(title ? { title } : {}), ...(race ? { tags: [`race:${race}`] } : {}) });
    // Where the desk begins next time: this start's agent, place, leave and plan. A task behind is not a choice to
    // keep.
    if (cwd !== scratchDir && !cwd.startsWith(scratchDir + path.sep)) tasks.rememberStart({ presetId, isolation, access: start?.access ?? null, plan: start?.plan === true, model: start?.model ?? null, agent: agent ?? null });
    return { taskId: threadId };
  });
  // A stacked task, once the one below has landed: moved onto the base below, and its pull request pointed there.
  router.handle('task:bring-base', async ({ taskId }) => {
    const result = await tasks.bringBase(taskId);
    if (result.ok || result.conflicts.length === 0) return { ok: result.ok, message: result.message };
    const task = tasks.get(taskId);
    // A conflict goes to the task's own agent, in its conversation: it has the files and knows what it meant.
    if (task?.threadId && agents.thread(task.threadId)) {
      const sent = await agents.send(task.threadId, { text: baseConflictWords(task.base ?? 'the base', result.conflicts) }).then(() => true, () => false);
      if (sent) return { ok: true, message: `${result.message}: its agent was asked to put them together` };
    }
    await tasks.giveUpBase(taskId);
    return { ok: false, message: `${result.message} (taken back): put them together by hand` };
  });
  router.handle('task:restack', async ({ taskId }) => {
    const result = await tasks.restack(taskId);
    const task = tasks.get(taskId);
    if (!result.ok || !task?.pull || !task.branch || !task.base) return result;
    const pointed = await pulls.retarget(task.folder, task.branch, task.base);
    if (!pointed.ok) return { ok: true, message: `${result.message}; its pull request still points at the task below: ${pointed.message}` };
    tasks.setPull(taskId, pointed.pr);
    return { ok: true, message: `${result.message}, and its pull request with it` };
  });
  router.handle('task:changes', ({ taskId, fresh }) => tasks.changes(taskId, fresh === true));
  router.handle('task:diff', async ({ taskId, path: file, untracked, ignoreSpace, sinceHead }) => ({ diff: file.split('/').includes('..') ? '' : await tasks.diff(taskId, file, untracked, ignoreSpace === true, sinceHead === true) }));
  // The review's reading aids: commit by commit, a search through every changed file, what was looked at.
  router.handle('task:commits', ({ taskId }) => tasks.commits(taskId));
  router.handle('task:commit-diff', async ({ taskId, sha, path: file, ignoreSpace }) => ({ diff: file.split('/').includes('..') ? '' : await tasks.commitDiff(taskId, sha, file, ignoreSpace === true) }));
  router.handle('task:search', ({ taskId, query }) => tasks.search(taskId, query));
  router.handle('task:viewed', ({ taskId, path: file, hash }) => tasks.setViewed(taskId, file, hash));
  /**
   * Before a task's commit or push: what looks like a key or a token in what it would take is named (file and line,
   * never the value), and the user says whether it goes all the same. The keyboard starts on Cancel.
   */
  const secretsAllowed = async (taskId: string, what: 'commit' | 'push', files?: readonly string[]): Promise<boolean> => {
    const found = await tasks.secretsBefore(taskId, what, files).catch(() => []);
    if (found.length === 0) return true;
    const many = found.length === 1 ? 'A line looks' : `${found.length} lines look`;
    return confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'key',
        title: [what === 'commit' ? `Commit what looks like a key?` : `Push what looks like a key?`],
        detail: [`${many} like a key or a token. ${what === 'commit' ? `A commit keeps ${found.length === 1 ? 'it' : 'them'} in the history.` : `A push puts ${found.length === 1 ? 'it' : 'them'} on the remote, where others may see ${found.length === 1 ? 'it' : 'them'}, and taking ${found.length === 1 ? 'it' : 'them'} back is not enough: a key that left must be replaced.`}`],
        note: secretLines(found),
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'go', label: what === 'commit' ? 'Commit Anyway' : 'Push Anyway', role: 'go' },
        ],
        start: 'out',
      },
      { at: 'window' },
    );
  };
  router.handle('task:commit', async ({ taskId, message, files, partial }) => {
    if ((partial ?? []).some((part) => part.path.split('/').includes('..'))) return { ok: false, message: 'Not a file of the task' };
    // A file committed in part is looked at whole for keys (what is left out is looked at too).
    const looked = files || partial ? [...(files ?? []), ...(partial ?? []).map((part) => part.path)] : undefined;
    if (!(await secretsAllowed(taskId, 'commit', looked))) return { ok: false, message: 'Not committed: take the key out first, or keep it in a file the project ignores' };
    return tasks.commit(taskId, message, files, partial);
  });
  router.handle('task:take-back-file', ({ taskId, path: file }) => tasks.takeBackFile(taskId, file));
  router.handle('task:take-back-hunk', ({ taskId, path: file, hunk }) => (file.split('/').includes('..') ? { ok: false, message: 'Not a file of the task' } : tasks.takeBackHunk(taskId, file, hunk)));
  router.handle('task:merge', ({ taskId }) => tasks.merge(taskId));
  router.handle('task:push', async ({ taskId }) => {
    if (!(await secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key', url: null };
    const result = await tasks.push(taskId);
    // The host's own page for proposing the branch, as a tab: there the user is signed in and writes the rest.
    if (result.ok && result.url) openInNewTab(result.url, false);
    if (result.ok) void findPulls().catch(() => undefined);
    return result;
  });
  // A task's pull request, through the host's own program (the user's `gh`, signed in by the user). Each of
  // these is a press in the review; nothing is asked of the host by itself.
  // A project published on the host: only on the user's press, with the user's own `gh` (signed in by them): `gh repo
  // create <name> --private|--public --source <folder> --remote origin --push`, for a repository that has no origin
  // yet. What it would run is shown before the press.
  router.handle('project:origin', ({ folder }) => gitOrigin(folder));
  router.handle('project:publish', async ({ folder, name, visibility }) => {
    if (!openProjects().some((open) => open.folder === folder)) throw new Error('That folder is not a project open in Mozel.');
    if (!REPO_NAME.test(name)) throw new Error('A repository’s name is letters, digits, dots, hyphens and underscores.');
    const facts = await gitOrigin(folder);
    if (!facts.repository) throw new Error('That folder is not a repository: make it one first.');
    if (facts.origin) throw new Error('That repository has an origin already.');
    const program = await findProgram('gh');
    if (!program) throw new Error('GitHub’s gh is not on this Mac: install it and sign in (gh auth login).');
    const env = { ...(await agentEnvironment()), GH_PROMPT_DISABLED: '1' };
    return new Promise<{ url: string }>((resolve, reject) => {
      execFile(program, ['repo', 'create', name, visibility === 'public' ? '--public' : '--private', '--source', folder, '--remote', 'origin', '--push'], { cwd: folder, env, timeout: 180_000, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`gh could not publish it: ${String(stderr || err.message).trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300)}`));
          return;
        }
        resolve({ url: /https:\/\/\S+/.exec(String(stdout))?.[0] ?? '' });
      });
    });
  });
  // The keys of the hosts that have no program of their own (Bitbucket, GitCafe, Linear): entered in Settings, kept
  // with safeStorage (the Keychain is opened when one is saved or first used, never at start), never sent to a page.
  const hostKeys = new HostKeys({
    file: path.join(userData, 'host-keys.json'),
    crypt: { available: () => sealsNow(), encrypt: (text) => safeStorage.encryptString(text).toString('base64'), decrypt: (secret) => safeStorage.decryptString(Buffer.from(secret, 'base64')) },
    // A key kept as a place in a password manager is read with the same programs as a secret's card.
    read: (ask) => deps.vaults.read(ask),
    changed: (view) => send('host-keys:update', view),
  });
  void hostKeys.load();
  router.handle('host-key:state', () => hostKeys.view());
  router.handle('host-key:save', ({ host, key, email, site, vault }) => (vault ? hostKeys.saveReference(host, vault, key, email ?? null, site ?? null) : hostKeys.save(host, key, email ?? null, site ?? null)));
  router.handle('host-key:forget', ({ host }) => hostKeys.forget(host));
  const pulls = new Hosts({
    github: new PullRequests({ program: () => findProgram('gh'), environment: agentEnvironment }),
    gitlab: new GitLabRequests({ program: () => findProgram('glab'), environment: agentEnvironment }),
    forgejo: new ForgejoRequests({ program: () => findProgram('tea'), environment: agentEnvironment, origin: (folder) => originUrl(folder) }),
    azure: new AzureRequests({ program: () => findProgram('az'), environment: agentEnvironment, origin: (folder) => originUrl(folder) }),
    bitbucket: new BitbucketRequests({ key: () => hostKeys.get('bitbucket'), refused: () => hostKeys.refused('bitbucket'), send: hostSender(serviceSession, 'Bitbucket'), origin: (folder) => originUrl(folder) }),
    gitcafe: new GitCafeRequests({ key: () => hostKeys.get('gitcafe'), refused: () => hostKeys.refused('gitcafe'), send: hostSender(serviceSession, 'GitCafe'), origin: (folder) => originUrl(folder) }),
    origin: (folder) => originUrl(folder),
  });
  const linear = new LinearIssues({ key: () => hostKeys.get('linear'), refused: () => hostKeys.refused('linear'), send: hostSender(serviceSession, 'Linear') });
  // Jira Cloud's issues, with the site, email and API token entered in Settings › Agents.
  const jira = new JiraIssues({ key: () => hostKeys.get('jira'), refused: () => hostKeys.refused('jira'), send: hostSender(serviceSession, 'Jira') });

  const pullRequest = async (taskId: string, run: (task: Task & { branch: string }) => Promise<PullRequestResult>): Promise<TaskPullRequest> => {
    const task = tasks.get(taskId);
    const available = task ? await pulls.available(task.folder) : await pulls.available();
    if (!task || !task.branch || task.phase !== 'ready') return { available, ok: false, message: 'This task has no branch of its own', pr: null };
    if (!available) return { available, ok: false, message: `The program ${await pulls.programOf(task.folder)} is not there`, pr: null };
    const result = await run(task as Task & { branch: string });
    // What the host said is kept with the task: the review shows it from then on without asking.
    if (result.ok) tasks.setPull(taskId, result.pr);
    return result.ok ? { available, ok: true, message: '', pr: result.pr } : { available, ok: false, message: result.message, pr: task.pull };
  };
  // A pull request made elsewhere is linked to its task by itself: the host is asked once for each value of the task
  // branch's remote-tracking ref, and what was asked is kept in the profile (main/pull-find.ts).
  const pullFinder = new PullFinder({
    file: path.join(userData, 'pull-asked.json'),
    tasks: () => tasks.list(),
    ref: async (folder, branch) => {
      const repo = await hardenedGit(folder);
      return repo ? (await repo.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).stdout.trim() : '';
    },
    available: (folder) => pulls.available(folder),
    of: (folder, branch) => pulls.of(folder, branch),
    unlinked: (taskId) => !tasks.get(taskId)?.pull,
    link: (taskId, pr) => tasks.setPull(taskId, pr),
  });
  const pullsLoaded = pullFinder.load().catch(() => undefined);
  const findPulls = async (): Promise<void> => {
    await pullsLoaded;
    await pullFinder.find();
  };
  const pullTimer = setInterval(() => void findPulls().catch(() => undefined), 60_000);
  app.on('before-quit', () => clearInterval(pullTimer));
  // Without `ask` nothing leaves the machine: opening the review asks no host about anything.
  router.handle('task:pr', ({ taskId, ask }) => pullRequest(taskId, (task) => (ask ? pulls.of(task.folder, task.branch) : Promise.resolve({ ok: true, pr: task.pull }))));
  router.handle('task:pr-create', ({ taskId, title, body, draft }) =>
    pullRequest(taskId, async (task) => {
      if (!task.base) return { ok: false, message: 'The project was on no branch when the task was made' };
      // The branch has to be on the remote as it stands here: pushed first, as "Push" does (asked first, as there).
      if (!(await secretsAllowed(taskId, 'push'))) return { ok: false, message: 'Not pushed: a commit of the task holds what looks like a key' };
      const pushed = await tasks.push(taskId);
      if (!pushed.ok) return { ok: false, message: pushed.message };
      return pulls.create(task.folder, { title, body, base: task.base, branch: task.branch, draft });
    }),
  );
  router.handle('task:pr-hand', async ({ taskId, what }) => {
    const task = tasks.get(taskId);
    const pr = task?.pull;
    if (!task || !pr) throw new Error('This task has no pull request yet');
    if (!task.threadId || !agents.thread(task.threadId)) throw new Error('Its agent runs in a terminal: tell it there');
    const text = what === 'checks' ? checksAsk(pr) : reviewAsk(pr, await pulls.comments(task.folder, pr.number));
    await agents.send(task.threadId, { text });
  });
  router.handle('task:pr-ready', ({ taskId }) => pullRequest(taskId, (task) => pulls.ready(task.folder, task.branch)));
  /** The way of merging used last for each repository (by its folder), while Mozel runs: the next question offers it first. */
  const mergedLast = new Map<string, MergeWay>();
  /**
   * The other ways of merging, as a menu under the button that asked; the way chosen, or null when the menu closed
   * without one. (The menu's close may come before its click: a moment is given to the click.)
   */
  const pickMergeWay = (ways: MergeWay[], x: number, y: number): Promise<MergeWay | null> =>
    new Promise((resolve) => {
      popupAt(
        ways.map((way) => ({ label: MERGE_WORDS[way].label, sublabel: MERGE_WORDS[way].says, click: () => resolve(way) })),
        x,
        y,
        () => setTimeout(() => resolve(null), 200),
      );
    });
  router.handle('task:pr-land', ({ taskId, x, y }) =>
    pullRequest(taskId, async (task) => {
      // It changes the project for everyone who has it, and cannot be taken back from here: asked first, in the way
      // used last for the repository (or as one commit), with the others the host allows a press away.
      const ways = await pulls.ways(task.folder);
      const last = mergedLast.get(task.root);
      const way = last && ways.includes(last) ? last : ways.includes('squash') ? 'squash' : ways[0]!;
      const answer = await asker.ask(mergeQuestion(task.title, task.base, way, ways.length > 1), { at: 'window' });
      const chosen = answer?.action === way ? way : answer?.action === 'another' ? await pickMergeWay(ways.filter((other) => other !== way), x, y) : null;
      if (!chosen) return pulls.of(task.folder, task.branch);
      mergedLast.set(task.root, chosen);
      return pulls.land(task.folder, task.branch, chosen);
    }),
  );
  // The same review for a thread of T3's (main/t3/branch.ts): its checkout read with Mozel's git, every
  // write T3's own command on a press, and T3's status stream telling the review of what T3's other clients did.
  deps.t3Branch = new T3Branch({
    link: t3,
    side: t3Side,
    tasks,
    send: (channel, payload) => send(channel, payload),
    changed: t3Changed,
    secretsAllowed,
    confirmed,
    mergeWay: async (title, base, ways, at) => {
      const way = ways.includes('squash') ? 'squash' : ways[0]!;
      const answer = await asker.ask(mergeQuestion(title, base, way, ways.length > 1), { at: 'window' });
      return answer?.action === way ? way : answer?.action === 'another' ? pickMergeWay(ways.filter((other) => other !== way), at.x, at.y) : null;
    },
    tell: (threadId, text) => t3.send(threadId, { text, steer: false }),
    toast: (message) => send('toast', { message }),
  });
  app.on('before-quit', () => deps.t3Branch?.shutdown());
  deps.orcaBranch = new OrcaBranch({ link: orca, tasks, secretsAllowed, changed: t3Changed });
  // Both are T3's own (the intercept answers them for a T3 thread); a task of Mozel's own has neither.
  router.handle('task:pr-review', ({ taskId }) => Promise.resolve({ available: true, ok: false, message: 'A review is submitted through T3 Code for its threads; this task’s pull request is reviewed on the host', pr: tasks.get(taskId)?.pull ?? null }));
  router.handle('task:worktree-remove', () => Promise.resolve({ ok: false, message: 'A worktree of Mozel’s own goes with Put away' }));

  return { hostKeys, pulls, linear, jira };
}
