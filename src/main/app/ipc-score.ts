// The score: a project's conversations as lines through time (components/score.ts), with its team's talk and commits;
// the commit threads beside it; and a project's beginnings: cloned, created, picked, a repository started, a task moved
// into a worktree or promoted.

import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { AgentItem, EventChannel, EventPayloads, TabGroup } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import type { Question, About } from '../../shared/ask.ts';
import { commitsSince, branchLine, uncommittedFiles, conflictsBetween, upstreamAheadBehind, aheadBehind, commitFacts, gitClone, gitStart, gitOrigin } from '../git.ts';
import { threadsFrom, type ThreadBranchIn } from '../../shared/commit-threads.ts';
import type { TaskManager } from '../tasks.ts';
import { parentOf, type Task } from '../../shared/tasks.ts';
import { stat, mkdir } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import type { AgentThread } from '../../shared/agent.ts';
import type { ScoreNotes } from '../score-notes.ts';
import type { TeamLog } from '../team-log.ts';
import { cloneSource, projectName } from '../../shared/repos.ts';
import { type TeamNote, NOTE_TEXT_MAX, teamStanding, TEAM_PER_HOUR, TEAM_USER } from '../../shared/team.ts';
import { type ScoreAside, scoreTurns, ASIDE_KEPT_MS, type ScoreLine, scoreLine, type ScoreCommit, commitOwner, makesCommits } from '../../shared/score.ts';
import type { PtyManager } from '../pty.ts';
import type { AppState } from '../state.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { HOST_IDS, HOST_INFO, type AgentHostId } from '../../shared/agent-hosts.ts';

/** What these handlers need from bootstrap. */
export interface ScoreDeps {
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly openDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly pty: PtyManager;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly scoreNotes: ScoreNotes;
  readonly teamLog: TeamLog;
  readonly childrenOf: (lead: string) => Task[];
  readonly teamTalkOn: (lead: string) => boolean;
  readonly groupOfRoot: (root: string) => TabGroup | undefined;
  readonly router: IpcRouter;
  readonly menuSymbol: (name: string) => Pick<MenuItemConstructorOptions, "icon">;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
}

/**
 * Registers the score's, the threads' and a new project's handlers.
 */
export function registerScoreHandlers(deps: ScoreDeps) {
  const {
    state, send, hosts, hostThread, hostFacts, openDialog, confirmed, pty, agents, tasks, scoreNotes, teamLog, childrenOf, teamTalkOn, groupOfRoot,
    router, menuSymbol, popupAt,
  } = deps;
  /** What a conversation was before each time it went back, as the score and its own menu show it. */
  const asidesOf = (threadId: string): ScoreAside[] =>
    agents.asidesOf(threadId).map((aside) => {
      const turns = scoreTurns(aside.thread);
      const from = turns.findIndex((turn) => turn.id === aside.first);
      // The notes were written of the same turns, in the conversation they went from.
      for (const turn of turns) turn.note = scoreNotes.of(threadId, turn.id);
      return { id: aside.id, at: aside.at, until: aside.at + ASIDE_KEPT_MS, files: aside.files, turns: from === -1 ? turns : turns.slice(from) };
    });
  router.handle('score:lines', ({ threadIds }) =>
    threadIds.flatMap((threadId): ScoreLine[] => {
      // A host's conversation is read from its mirror where it is followed, else from its facts.
      const thread = agents.thread(threadId) ?? (hosts.isHosted(threadId) ? (hostThread(threadId) ?? hostFacts(threadId)) : undefined);
      if (!thread) return [];
      const line = scoreLine(thread);
      for (const turn of line.turns) turn.note = scoreNotes.of(threadId, turn.id);
      line.asides = asidesOf(threadId);
      // What the score shows and nobody has summarised yet is asked about (where summaries are on).
      scoreNotes.want(threadId, line.turns);
      return [line];
    }),
  );
  // A lead's team: its record (the asks read from its children's tasks, the rest kept), the chat's words, the switch.
  router.handle('team:log', ({ lead }) => {
    const kids = childrenOf(lead);
    const asks: TeamNote[] = kids.map((task) => ({ id: `ask-${task.id}`, at: task.createdAt, lead, from: lead, to: [task.threadId!], kind: 'ask', text: task.prompt.slice(0, NOTE_TEXT_MAX) }));
    const notes = [...asks, ...teamLog.of(lead)].sort((a, b) => a.at - b.at);
    const standing = teamStanding(notes, Date.now());
    return { notes, members: [lead, ...kids.map((task) => task.threadId!)], talk: teamTalkOn(lead), thisHour: standing.thisHour, budget: TEAM_PER_HOUR, paused: standing.paused };
  });
  router.handle('team:talk', ({ lead, on }) => {
    const task = tasks.ofThread(lead);
    if (!task) throw new Error('That conversation has no task, and so no team.');
    tasks.setTeamTalk(task.id, on);
    send('team:update', { lead });
  });
  // The user's words in the team's chat: to the agents named, or to every one (the lead and its children), each as the
  // user's own words in its conversation, kept once in the record.
  router.handle('team:post', async ({ lead, to, text }) => {
    if (tasks.ofThread(lead) && parentOf(tasks.ofThread(lead)!) !== null) throw new Error('Only a lead has a team’s chat.');
    const members = [lead, ...childrenOf(lead).map((task) => task.threadId!)];
    const targets = to.length === 0 ? members : to.filter((one) => members.includes(one));
    if (targets.length === 0) throw new Error('None of them is of this team.');
    const reached: string[] = [];
    for (const threadId of targets) {
      const thread = agents.thread(threadId);
      if (!thread || thread.settled !== null) continue;
      await agents.send(threadId, { text });
      reached.push(threadId);
    }
    if (reached.length === 0) throw new Error('None of them can be told: each is settled, or runs in a terminal.');
    teamLog.add({ lead, from: TEAM_USER, to: reached, kind: 'user', text });
    return { sent: reached.length };
  });
  router.handle('team:resume', ({ lead }) => {
    teamLog.add({ lead, from: TEAM_USER, to: [], kind: 'resume', text: '' });
  });
  // The commit track beside the score: each conversation's commits since its task began (its branch's, or its project's
  // where it works in the project's own folder), each given to the turn that ran in that folder at its time when only
  // one did, the newest first.
  router.handle('score:commits', async ({ threadIds }) => {
    const now = Date.now();
    const byFolder = new Map<string, { against: string; lines: ScoreLine[] }>();
    for (const threadId of threadIds) {
      const task = tasks.ofThread(threadId);
      const thread = agents.thread(threadId);
      if (!task || !thread || !task.repository || !task.baseCommit) continue;
      const folder = task.branch ? task.folder : task.root;
      const kept = byFolder.get(folder) ?? { against: task.baseCommit, lines: [] };
      kept.lines.push(scoreLine(thread));
      byFolder.set(folder, kept);
    }
    const found = new Map<string, ScoreCommit>();
    for (const [folder, { against, lines }] of byFolder) {
      for (const commit of await commitsSince(folder, against, 60)) {
        if (found.has(commit.sha)) continue;
        const owner = commitOwner(commit.at, lines, now);
        found.set(commit.sha, { ...commit, threadId: owner?.threadId ?? null, turnId: owner?.turnId ?? null });
      }
    }
    return [...found.values()].sort((a, b) => b.at - a.at).slice(0, 60);
  });
  // The team's threads beside a conversation (shared/commit-threads.ts): the lead above the conversation's own task,
  // its children and theirs, each branch's own line since it began, who made each commit, what is not committed, a
  // commit under way, and where a child would meet its parent.
  const teamOf = (threadId: string): Task[] => {
    let top = tasks.ofThread(threadId);
    for (let step = 0; top && step < 8; step += 1) {
      const up = parentOf(top);
      const above = up ? tasks.ofThread(up) : undefined;
      if (!above) break;
      top = above;
    }
    if (!top) return [];
    const all = tasks.list().filter((task) => task.archivedAt === null);
    const team: Task[] = [top];
    for (let grew = true; grew; ) {
      grew = false;
      for (const task of all) {
        const up = parentOf(task);
        if (!team.includes(task) && up !== null && team.some((member) => member.threadId === up)) {
          team.push(task);
          grew = true;
        }
      }
    }
    // A conversation in the project's own checkout counts too: its lane is the branch it began on (not only worktree
    // branches are read).
    return team.filter(
      (task) => task.repository && task.baseCommit !== null && task.phase === 'ready' && (task.isolation === 'worktree' ? task.branch !== null : task.base !== null),
    );
  };
  router.handle('threads:commits', async ({ threadId }) => {
    const team = teamOf(threadId);
    const lead = team[0];
    const now = Date.now();
    if (!lead) return threadsFrom({ branches: [], ahead: 0, behind: 0 }, now);
    const byThread = new Map(team.map((task) => [task.threadId, task]));
    const branches = await Promise.all(
      team.map(async (task): Promise<ThreadBranchIn> => {
        const thread = task.threadId ? agents.thread(task.threadId) : undefined;
        const line = thread ? [scoreLine(thread)] : [];
        const above = task.stackedOn ? tasks.get(task.stackedOn) : parentOf(task) ? byThread.get(parentOf(task)) : undefined;
        const parentTask = above && team.includes(above) ? above : task === lead ? undefined : lead;
        // A worktree's own branch, or, in the project's own checkout, the branch the conversation began on.
        const branchName = task.branch ?? task.base!;
        const [commits, local, conflicts] = await Promise.all([
          branchLine(task.root, task.baseCommit!, branchName),
          task.cleared ? Promise.resolve([]) : uncommittedFiles(task.folder),
          parentTask?.branch && task.branch && task.outcome?.how !== 'merged' ? conflictsBetween(task.root, parentTask.branch, task.branch) : Promise.resolve([]),
        ]);
        const running = thread?.entries.some((entry) => entry.kind === 'tool' && entry.status === 'running' && makesCommits(`${entry.title}\n${entry.detail}`)) ?? false;
        return {
          taskId: task.id,
          title: task.title,
          threadId: task.threadId,
          parentTaskId: task === lead ? null : (parentTask?.id ?? lead.id),
          branch: branchName,
          base: task.branch ? task.base : null,
          createdAt: task.createdAt,
          commits: commits.map((commit) => ({ ...commit, turnId: commitOwner(commit.at, line, now)?.turnId ?? null })),
          local,
          committing: running,
          conflicts,
        };
      }),
    );
    // A branch of its own stands against the branch it came from; the project's own branch against its remote copy (what is
    // not pushed yet to GitHub, GitLab or wherever origin is).
    if (lead.branch === null) {
      const up = await upstreamAheadBehind(lead.root, lead.base!);
      return threadsFrom({ branches, ahead: up?.ahead ?? 0, behind: up?.behind ?? 0, upstream: up?.upstream ?? null }, now);
    }
    const standing = lead.base ? await aheadBehind(lead.root, lead.base, lead.branch) : { ahead: 0, behind: 0 };
    return threadsFrom({ branches, ...standing }, now);
  });
  // One commit of a team's thread, opened under its row: its body and files. Only a commit of that team.
  router.handle('threads:commit', async ({ threadId, sha }) => {
    const lead = teamOf(threadId)[0];
    if (!lead) throw new Error('This conversation has no branch of its own');
    const facts = await commitFacts(lead.root, sha);
    if (!facts) throw new Error('That commit is not here');
    return facts;
  });
  // A project from elsewhere, or a folder made one (shared/repos.ts). Cloned into a folder that is not there yet,
  // inside the one the user chose; made a repository with an empty first commit.
  router.handle('project:clone', async ({ url, parent }) => {
    const source = cloneSource(url);
    if (typeof source === 'string') throw new Error(source);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, source.name);
    if (await stat(dest).then(() => true, () => false)) throw new Error(`${dest} is there already: choose another folder to clone into`);
    const done = await gitClone(source.url, dest);
    if (done.code !== 0) throw new Error(done.said !== '' ? `Git could not clone it: ${done.said}` : 'Git could not clone it');
    return { folder: dest };
  });
  router.handle('project:create', async ({ name, parent }) => {
    const named = projectName(name);
    if (typeof named === 'string') throw new Error(named);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, named.name);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
    if (await stat(dest).then(() => true, () => false)) throw new Error(`${dest} is there already: choose another name`);
    await mkdir(dest);
    await gitStart(dest);
    return { folder: dest };
  });
  // New Project: a folder chosen, or a new one made by name in a folder chosen for it (made a repository when asked),
  // then added to each host chosen through the host's own way (T3's `project.create`, Orca's `repo.add`). Everything is
  // checked before anything is made: each host linked and able to add one, a repository for Orca, the name, the place.
  // It gets its folder on the right at once and its overview opens; a host that refused afterwards is said in words.
  router.handle('project:pick-folder', async ({ purpose }) => {
    const result = await openDialog({ properties: ['openDirectory', 'createDirectory'], title: purpose === 'folder' ? 'The project’s folder' : 'Where the new project’s folder goes', buttonLabel: 'Choose' });
    const chosen = result.canceled ? null : (result.filePaths[0] ?? null);
    return { path: chosen, repository: chosen !== null && (await gitOrigin(chosen)).repository };
  });
  router.handle('project:new', async ({ folder, name, parent, git, hostIds }) => {
    const isDir = (where: string): Promise<boolean> => stat(where).then((facts) => facts.isDirectory(), () => false);
    const wanted = HOST_IDS.filter((one) => hostIds.includes(one));
    if (wanted.length === 0) throw new Error('Choose where its agents run: T3 Code, Orca or both');
    let root: string;
    let title: string;
    let make: string | null = null;
    if (folder !== undefined) {
      if (!path.isAbsolute(folder) || !(await isDir(folder))) throw new Error('That folder is not there');
      root = path.resolve(folder);
      title = path.basename(root) || root;
    } else {
      const named = projectName(name ?? '');
      if (typeof named === 'string') throw new Error(named);
      if (parent === undefined || !path.isAbsolute(parent) || !(await isDir(parent))) throw new Error('Choose where its folder goes');
      root = path.join(parent, named.name);
      if (path.dirname(root) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
      if (await stat(root).then(() => true, () => false)) throw new Error(`${root} is there already: choose another name, or Existing Folder`);
      title = named.name;
      make = root;
    }
    const repository = make === null && (await gitOrigin(root)).repository;
    for (const hostId of wanted) {
      const host = hosts.get(hostId);
      if (!host?.addProject || !host.on || host.state().kind !== 'connected') throw new Error(`${HOST_INFO[hostId].name} is not connected: link it in Settings › Agents first`);
      if (hostId === 'orca' && !repository && !git) throw new Error('Orca needs a git repository: make it one, or leave Orca out');
    }
    if (make !== null) await mkdir(make);
    if (git && !(repository || (make === null && (await gitOrigin(root)).repository))) await gitStart(root);
    const added: AgentHostId[] = [];
    const failed: Array<{ hostId: AgentHostId; says: string }> = [];
    for (const hostId of wanted) {
      try {
        await hosts.get(hostId)!.addProject!(root, title);
        added.push(hostId);
      } catch (error) {
        failed.push({ hostId, says: error instanceof Error ? error.message : String(error) });
      }
    }
    // Its folder at once (a host's list gives one a moment later anyway), and its overview in front.
    const group = added.length > 0 ? (groupOfRoot(root) ?? state.sharedProjectGroup(root, title)?.group ?? null) : null;
    if (group) state.openProjectPage(group.id, 'home', null, state.getActiveSpace().id);
    return { root, groupId: group?.id ?? null, added, failed };
  });
  // The + of a host's Agents: a new conversation, or a new project, for that host.
  router.handle('host:plus-menu', ({ x, y }) =>
    new Promise<'agent' | 'project' | null>((resolve) => {
      // The choice answers at once; a menu closed with nothing chosen answers null (its item's click comes first).
      popupAt(
        [
          { label: 'New Agent', ...menuSymbol('bubble.left'), click: () => resolve('agent') },
          { label: 'New Project…', ...menuSymbol('folder.badge.plus'), click: () => resolve('project') },
        ],
        x,
        y,
        () => setTimeout(() => resolve(null), 0),
      );
    }),
  );
  // A conversation that works in the project's own checkout goes on in a worktree of its own, asked first: a branch
  // from where the project stands, the conversation moved there as a promoted quick chat's is.
  router.handle('task:to-worktree', async ({ taskId }) => {
    const task = tasks.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    if (thread && (thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0)) throw new Error('It is at work: let the turn end, or stop it, before it moves');
    const session = task.sessionId ? pty.get(task.sessionId) : undefined;
    if (session && session.status !== 'exited') throw new Error('Its program still runs in the folder: end it first');
    const tab = task.tabId ? state.getItem(task.tabId) : undefined;
    const yes = await confirmed(
      {
        kind: 'guard',
        raised: 'you',
        icon: 'folder',
        title: [`Move “${task.title}” to a worktree of its own?`],
        detail: [`A branch is made from where ${path.basename(task.root)} stands now and checked out beside it; the conversation goes on there. What it changed so far stays in your folder: Bring My Folder’s Changes in its review takes it along.`],
        note: null,
        remember: null,
        actions: [
          { id: 'cancel', label: 'Cancel', role: 'out' },
          { id: 'move', label: 'Move It', role: 'go' },
        ],
        start: 'out',
      },
      tab ? { at: 'pane', itemId: tab.id } : { at: 'window' },
    );
    if (!yes) return { moved: false, branch: null };
    const moved = await tasks.toWorktree(taskId);
    if (moved.threadId && agents.has(moved.threadId)) agents.moveTo(moved.threadId, moved.folder);
    if (moved.tabId) {
      const item = state.getItem(moved.tabId);
      if (item?.kind === 'agent') state.updateItem<AgentItem>(item.id, { cwd: moved.folder });
    }
    return { moved: true, branch: moved.branch };
  });
  // A quick chat made a project: its folder moves to the place chosen under the name given and becomes a repository;
  // its tab goes into that project's folder, and its conversation goes on there. Nothing may run in the folder while it
  // moves.
  router.handle('task:promote', async ({ taskId, name, parent }) => {
    const task = tasks.get(taskId);
    if (!task) throw new Error('That task is no longer there');
    if (!tasks.isQuick(task)) throw new Error('It is a project’s task already');
    const named = projectName(name);
    if (typeof named === 'string') throw new Error(named);
    if (!path.isAbsolute(parent) || !(await stat(parent).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    const dest = path.join(parent, named.name);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('A name does not reach outside its folder');
    const thread = task.threadId ? agents.thread(task.threadId) : undefined;
    if (thread && (thread.status === 'starting' || thread.status === 'working' || thread.requests.length > 0)) throw new Error('It is at work: let the turn end, or stop it, before it moves');
    const session = task.sessionId ? pty.get(task.sessionId) : undefined;
    if (session && session.status !== 'exited') throw new Error('Its program still runs in the folder: end it first');
    const moved = await tasks.promote(taskId, dest);
    if (moved.threadId && agents.has(moved.threadId)) agents.moveTo(moved.threadId, dest);
    if (moved.tabId && state.getItem(moved.tabId)) {
      const tab = state.getItem(moved.tabId);
      if (tab?.kind === 'agent') state.updateItem<AgentItem>(tab.id, { cwd: dest });
      state.addToGroup(moved.tabId, state.projectGroup(moved.root, path.basename(moved.root)).id);
    }
    return { folder: dest };
  });
  router.handle('project:start-repo', async ({ folder }) => {
    if (!path.isAbsolute(folder) || !(await stat(folder).then((facts) => facts.isDirectory(), () => false))) throw new Error('That folder is not there');
    await gitStart(folder);
  });
  router.handle('agent:asides', ({ threadId }) => asidesOf(threadId).map((aside) => ({ id: aside.id, at: aside.at, until: aside.until, files: aside.files, turns: aside.turns.length })));
  router.handle('score:bring-back', async ({ asideId }) => {
    const aside = agents.aside(asideId);
    const source = aside ? state.findAgentItem(aside.of) : undefined;
    const thread = agents.bringAsideBack(asideId);
    if (!aside || !thread) return { itemId: null };
    // Its turns were summarised where they came from: nothing is asked about them a second time.
    scoreNotes.adopt(aside.of, thread.id);
    // A tab of its own, in front, in the folder of the conversation that went back and under it.
    const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: thread.presetId, cwd: thread.cwd });
    state.updateItem<AgentItem>(tab.id, { of: aside.of });
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    await tasks.wrap({ presetId: thread.presetId, cwd: thread.cwd, title: thread.title, threadId: thread.id, tabId: tab.id });
    send('score:update', { threadId: aside.of });
    return { itemId: tab.id };
  });

}
