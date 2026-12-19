// The tasks' manager (main/tasks.ts) as bootstrap makes it: where tasks and their worktrees are kept, and what a task's
// events do in the rest of Mozel (its conversation, the hosts' branch panels, merges, the sidebar).

import path from 'node:path';
import type { TerminalItem, AgentItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { TaskManager } from '../tasks.ts';
import type { Task } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import type { AgentDriver } from '../agent/driver.ts';
import { driverOf, type AgentThread } from '../../shared/agent.ts';
import { randomUUID } from 'node:crypto';
import type { Behind } from '../agent/behind.ts';
import type { SecretAsks } from '../agent/secret-asks.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { T3Branch } from '../t3/branch.ts';
import type { OrcaBranch } from '../orca/branch.ts';
import type { Recordings } from '../recordings.ts';
import type { PageMarks } from '../page-marks.ts';
import type { SideWindows } from '../conversation-window.ts';
import type { Schedules } from '../schedules.ts';
import type { ScoreNotes } from '../score-notes.ts';
import type { TeamLog } from '../team-log.ts';
import type { Door } from '../door.ts';

/** What the tasks' manager is given by bootstrap. */
export interface TaskManagerDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly takeBackAll: (threadId: string) => void;
  readonly recordings: Recordings;
  readonly wipeSignIns: (threadId: string) => Promise<void>;
  readonly pageMarks: PageMarks;
  readonly sideWindows: SideWindows;
  readonly pty: PtyManager;
  readonly worktreesDir: string;
  readonly scratchDir: string;
  readonly endForGood: (sessionId: string) => void;
  readonly agentDrivers: Partial<Record<AgentThread['driver'], AgentDriver>>;
  readonly secretAsks: SecretAsks;
  readonly behind: Behind;
  readonly t3Tasks: () => Task[];
  readonly agents: AgentEngine;
  readonly projectVars: (_folder: string, _who: string) => Promise<Record<string, string>>;
  readonly t3Branch: T3Branch | null;
  readonly orcaBranch: OrcaBranch | null;
  readonly schedules: Schedules;
  readonly scoreNotes: ScoreNotes;
  readonly lentTerminals: Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>;
  readonly lendTerminal: (sessionId: string, threadId: string | null) => void;
  readonly teamLog: TeamLog;
  readonly door: Door;
  readonly closeItem: (itemId: string) => void;
  readonly setUpWorktree: (task: Task) => Promise<string | null>;
}

/**
 * Makes the tasks' manager (bootstrap loads it).
 */
export function createTaskManager(deps: TaskManagerDeps) {
  const {
    userData, settings, state, send, takeBackAll, recordings, wipeSignIns, pageMarks, sideWindows, pty, worktreesDir, scratchDir, endForGood,
    agentDrivers, secretAsks, behind, t3Tasks, agents,
  } = deps;
  const tasks: TaskManager = new TaskManager({
    file: path.join(userData, 'tasks.json'),
    // A thread of T3's as a task of its own checkout (main/t3/branch.ts): the review reads it with Mozel's own git.
    outside: (taskId) => deps.t3Branch?.task(taskId) ?? deps.orcaBranch?.task(taskId),
    promptsDir: path.join(userData, 'tasks'),
    worktreesDir,
    // The folder, as Settings › Automation has it. Branches begin with `mozel/` and submodules are set up (fixed
    // defaults, not settings).
    worktreeHome: () => settings.get().worktreeDir,
    worktreeRoots: () => settings.get().worktreeDirsUsed,
    // A lead is not merged into while its agent is in a turn; once a child is merged into it, it is told to try the result.
    busy: (task) => task.threadId !== null && agents.thread(task.threadId)?.turns.at(-1)?.status === 'running',
    mergedInto: (child, lead) => {
      if (lead.threadId) agents.report(lead.threadId, `“${child.title}” (${child.branch ?? 'its branch'}) was merged into your branch. Run the project’s checks on the merged result before you go on.`);
    },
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
    startThread: ({ preset, cwd, title, prompt, root, start, images, parent }) => {
      const native = driverOf(preset);
      if (!native || !agentDrivers[native]) return null;
      const thread = agents.create({ presetId: preset.id, cwd, title, access: start.access, plan: start.plan, model: start.model, effort: start.effort });
      // The conversation is a tab like any other, in its project's folder; in front (the user has just started it) unless it was started behind.
      const tab = state.createAgentItem({ threadId: thread.id, title: thread.title, presetId: preset.id, cwd }, start.behind ? { background: true } : {});
      state.addToGroup(tab.id, state.projectGroup(root, path.basename(root)).id);
      // Begun at once, or (a task that is to start at a time) with its first message held until then.
      // A task another conversation's agent started begins with that agent's words, drawn as its (shared/team.ts).
      if (prompt.trim() !== '') void agents.send(thread.id, { text: prompt, ...(images ? { images } : {}), ...(start.after !== undefined ? { after: start.after } : {}), ...(parent ? { origin: 'parent' as const, from: parent } : {}) }).catch((err: unknown) => console.warn('[agents] the first message could not be sent:', err));
      return { threadId: thread.id, tabId: tab.id };
    },
    setUp: (task) => deps.setUpWorktree(task),
    projectEnv: (root) => deps.projectVars(root, 'the task’s agent'),
    extrasKept: (title, folders) => send('toast', { message: `Kept with its work, from “${title}”: ${folders.join(', ')}` }),
    hasThread: (threadId) => agents.has(threadId),
    endThread: async (threadId) => {
      const tab = state.findAgentItem(threadId);
      // Its way in through the door goes with it, and so does a pointer that marks a page for it.
      deps.door.revoke(threadId);
      pageMarks.gone(threadId);
      void behind.gone(threadId);
      void secretAsks.gone(threadId);
      takeBackAll(threadId);
      void wipeSignIns(threadId);
      deps.schedules.removeFor(threadId);
      deps.scoreNotes.forget(threadId);
      deps.teamLog.forget(threadId);
      void recordings.forget(threadId);
      for (const [sessionId, lend] of deps.lentTerminals) if (lend.threadId === threadId) deps.lendTerminal(sessionId, null);
      await agents.remove(threadId);
      if (tab) deps.closeItem(tab.id);
    },
    renameThread: (threadId, title) => {
      agents.rename(threadId, title);
      const tab = state.findAgentItem(threadId);
      if (tab) state.updateItem<AgentItem>(tab.id, { title });
    },
    changed: (list) => {
      send('tasks:update', [...list, ...t3Tasks()]);
      // A review's own window closes when its task is archived, and takes the task's name.
      sideWindows.follow('review', new Map(list.filter((task) => task.archivedAt === null).map((task) => [task.id, task.title] as const)));
    },
  });

  return { tasks };
}
