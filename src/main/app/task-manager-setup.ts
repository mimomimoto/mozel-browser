// The tasks' manager (main/tasks.ts) as bootstrap makes it: where tasks and their worktrees are kept, and what a task's
// events do in the rest of Mozel (its conversation, the hosts' branch panels, merges, the sidebar).

import path from 'node:path';
import type { TerminalItem, AgentItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { TaskManager } from '../tasks.ts';
import type { Task } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { randomUUID } from 'node:crypto';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { T3Branch } from '../t3/branch.ts';
import type { OrcaBranch } from '../orca/branch.ts';
import type { Recordings } from '../recordings.ts';
import type { PageMarks } from '../page-marks.ts';
import type { SideWindows } from '../conversation-window.ts';
import type { ListTeller } from './list-teller.ts';
import type { ScoreNotes } from '../score-notes.ts';
import type { TeamLog } from '../team-log.ts';

/** What the tasks' manager is given by bootstrap. */
interface TaskManagerDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly lists: ListTeller;
  readonly takeBackAll: (threadId: string) => void;
  readonly recordings: Recordings;
  readonly wipeSignIns: (threadId: string) => Promise<void>;
  readonly pageMarks: PageMarks;
  readonly sideWindows: SideWindows;
  readonly pty: PtyManager;
  readonly worktreesDir: string;
  readonly scratchDir: string;
  readonly endForGood: (sessionId: string) => void;
  readonly t3Tasks: () => Task[];
  readonly agents: KeptThreads;
  readonly projectVars: (_folder: string, _who: string) => Promise<Record<string, string>>;
  readonly t3Branch: T3Branch | null;
  readonly orcaBranch: OrcaBranch | null;
  readonly scoreNotes: ScoreNotes;
  readonly teamLog: TeamLog;
  readonly closeItem: (itemId: string) => void;
  /** A host's conversation named in its host; false for one of no host. */
  readonly renameT3: (threadId: string, title: string) => boolean;
}

/**
 * Makes the tasks' manager (bootstrap loads it).
 */
export function createTaskManager(deps: TaskManagerDeps) {
  const {
    userData, settings, state, send, lists, takeBackAll, recordings, wipeSignIns, pageMarks, sideWindows, pty, worktreesDir, scratchDir, endForGood,
    t3Tasks, agents,
  } = deps;
  const tasks: TaskManager = new TaskManager({
    file: path.join(userData, 'tasks.json'),
    // A thread of T3's as a task of its own checkout (main/t3/branch.ts): the review reads it with Mozel's own git.
    outside: (taskId) => deps.t3Branch?.task(taskId) ?? deps.orcaBranch?.task(taskId),
    handedOutside: (taskId, at) => void deps.t3Branch?.handed(taskId, at),
    promptsDir: path.join(userData, 'tasks'),
    worktreesDir,
    // The folder for worktrees. Branches begin with `mozel/` and submodules are set up (fixed, not settings).
    worktreeHome: () => settings.get().worktreeDir,
    worktreeRoots: () => settings.get().worktreeDirsUsed,
    scratchDir,
    presets: () => settings.presets(),
    startSession: ({ preset, cwd, title, promptFile, tabId, root, behind, env }) => {
      // A task's agent is a terminal tab like any other: it is found, renamed, moved, split and
      // closed where the tabs are, and it is on the Wall. A new one comes to the front (the user
      // has just started it) in its project's folder; started again, it keeps the tab it has.
      const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
      const session = pty.create({ preset, cwd, title, promptFile: promptFile ?? undefined, tmuxName, env });
      const tab = tabId ? state.getItem(tabId) : undefined;
      if (tab?.kind === 'terminal') {
        const before = tab.sessionId;
        state.updateItem<TerminalItem>(tab.id, { sessionId: session.id, tmuxName: session.tmux, title: session.title, presetId: session.presetId });
        if (before && before !== session.id) endForGood(before);
        return { sessionId: session.id, tabId: tab.id };
      }
      // Started behind, its tab does not come to the front: the user goes on where they are.
      const item = state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, behind ? { background: true } : {});
      state.addToGroup(item.id, state.projectGroup(root, path.basename(root)).id);
      return { sessionId: session.id, tabId: item.id };
    },
    session: (sessionId) => pty.get(sessionId),
    endSession: (sessionId) => {
      const tab = state.findTerminalItem(sessionId);
      endForGood(sessionId);
      if (tab) deps.closeItem(tab.id);
    },
    projectEnv: (root) => deps.projectVars(root, 'the task’s agent'),
    extrasKept: (title, folders) => send('toast', { message: `Kept with its work, from “${title}”: ${folders.join(', ')}` }),
    endThread: async (threadId) => {
      const tab = state.findAgentItem(threadId);
      // A pointer that marks a page for it goes with it.
      pageMarks.gone(threadId);
      takeBackAll(threadId);
      void wipeSignIns(threadId);
      deps.scoreNotes.forget(threadId);
      deps.teamLog.forget(threadId);
      void recordings.forget(threadId);
      await agents.remove(threadId);
      if (tab) deps.closeItem(tab.id);
    },
    renameThread: (threadId, title) => {
      if (!deps.renameT3(threadId, title)) agents.rename(threadId, title);
      const tab = state.findAgentItem(threadId);
      if (tab) state.updateItem<AgentItem>(tab.id, { title });
    },
    changed: (list) => {
      lists.tasks([...list, ...t3Tasks()]);
      // A review's own window closes when its task is archived, and takes the task's name.
      sideWindows.follow('review', new Map(list.filter((task) => task.archivedAt === null).map((task) => [task.id, task.title] as const)));
    },
  });

  return { tasks };
}
