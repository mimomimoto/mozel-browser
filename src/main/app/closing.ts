// Closing and putting away: a tab closed (and a terminal tab's own panes), a conversation let go, a task put away or
// settled (with the project's own scripts run when a task settles or its worktree is set up), and a settled or
// archived conversation brought back.

import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { TerminalItem, EventChannel, EventPayloads, AgentPreset } from '../../shared/ipc.ts';
import type { PageMarks } from '../page-marks.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { TaskManager } from '../tasks.ts';
import type { Recordings } from '../recordings.ts';
import type { Schedules } from '../schedules.ts';
import type { Door } from '../door.ts';
import type { OwnScript, Task } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { agoWords } from '../../shared/agent.ts';
import { randomUUID } from 'node:crypto';
import { sessionsOf, type PaneSide, focusedPane, terminalsOf, MAX_TERMINAL_PANES, halfSize, withSplit, viewOf, withShell, withView, withoutPane } from '../../shared/term-panes.ts';
import type { Behind } from '../agent/behind.ts';
import type { SecretAsks } from '../agent/secret-asks.ts';
import type { ScoreNotes } from '../score-notes.ts';
import type { TeamLog } from '../team-log.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import { isHelperThread } from '../mozel-ai.ts';

/** What closing needs from bootstrap. */
export interface ClosingDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly takeBackAll: (threadId: string) => void;
  readonly recordings: Recordings;
  readonly wipeSignIns: (threadId: string) => Promise<void>;
  readonly pageMarks: PageMarks;
  readonly tabs: TabManager;
  readonly ownRuns: Map<string, (exitCode: number | null) => void>;
  readonly pty: PtyManager;
  readonly endForGood: (sessionId: string) => void;
  readonly secretAsks: SecretAsks;
  readonly behind: Behind;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly schedules: Schedules;
  readonly scoreNotes: ScoreNotes;
  readonly lentTerminals: Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>;
  readonly lendTerminal: (sessionId: string, threadId: string | null) => void;
  readonly teamLog: TeamLog;
  readonly door: Door;
  readonly shellPreset: AgentPreset;
  readonly t3Settling: Map<string, number>;
  readonly settleT3: (itemId: string) => Promise<boolean>;
  readonly t3Said: (error: unknown) => void;
  readonly archiveT3: (itemId: string) => Promise<void>;
  readonly bringBackT3: (threadId: string) => Promise<string | null>;
  readonly showT3Thread: (threadId: string, front: boolean) => Promise<void>;
  readonly presetById: (presetId: string) => AgentPreset;
  readonly sendArchiveArea: () => void;
  readonly keepQuickAtTile: (threadId: string) => void;
}

/**
 * How tabs, terminal panes, conversations and tasks are closed, settled and brought back.
 */
export function createClosing(deps: ClosingDeps) {
  const {
    settings, state, send, hosts, confirmed, takeBackAll, recordings, wipeSignIns, pageMarks, tabs, ownRuns, pty, endForGood, secretAsks, behind,
    agents, tasks, schedules, scoreNotes, lentTerminals, lendTerminal, teamLog, door, shellPreset, t3Settling, settleT3, t3Said, archiveT3,
    bringBackT3, showT3Thread, presetById,
  } = deps;
  const closeItem = (itemId: string): void => {
    const item = state.closeItem(itemId);
    if (!item) return;
    if (item.kind === 'web') tabs.destroy(itemId);
    if (item.kind === 'terminal') {
      // Every pane's session: an ended one leaves the list with its tab; one at work stays a session, as the tab's
      // does.
      for (const sessionId of sessionsOf(item)) if (pty.get(sessionId)?.status === 'exited') pty.remove(sessionId);
    }
    // A conversation whose tab is closed and which is no task's (a task takes its own away) is let go with it,
    // and with it its way in through the door and a pointer that marks a page for it.
    if (item.kind === 'agent' && !tasks.ofThread(item.threadId) && !hosts.isHosted(item.threadId)) letConversationGo(item.threadId);
    // A page's own conversation goes with its tab (kept as a quick chat, or let go): main/page-chat.ts, on the change.
  };
  // ----- a terminal tab's own panes ---------------------------------------
  /**
   * A new terminal split off one of a tab's panes (the one with the keyboard when none is named), on its right or below
   * it: a shell of its own in the folder that pane is in now, started at half its size, with the keyboard. The pane's id,
   * or null when nothing was split (not a terminal, the pane is gone, the tab holds as many as it can).
   */
  const splitTerminal = (itemId: string, paneId: string | null, side: PaneSide): string | null => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return null;
    const from = paneId ?? focusedPane(item);
    const source = terminalsOf(item).find((pane) => pane.id === from);
    if (!source) return null;
    if (terminalsOf(item).length >= MAX_TERMINAL_PANES) {
      send('toast', { message: `A terminal tab holds ${MAX_TERMINAL_PANES} panes at most` });
      return null;
    }
    const info = source.sessionId ? pty.get(source.sessionId) : undefined;
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset: shellPreset, cwd: info?.cwd || source.cwd || undefined, tmuxName, ...(info ? { size: halfSize(info.cols, info.rows, side) } : {}) });
    const panes = withSplit(item, from, { id: randomUUID(), sessionId: session.id, cwd: session.cwd, tmuxName: session.tmux }, side);
    if (!panes) {
      endForGood(session.id);
      return null;
    }
    state.updateItem<TerminalItem>(itemId, { panes });
    return panes.focus;
  };
  /**
   * One more shell in a terminal tab: in the folder of the one with the keyboard (the one shown), at its size (it is
   * shown in the same place), shown and with the keyboard. A tab of one terminal shows its shells one at a time from
   * now on; one that shows them side by side gets it on the right of the one with the keyboard. The pane's id, or null
   * when none was added.
   */
  const addShell = (itemId: string): string | null => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return null;
    if (terminalsOf(item).length >= MAX_TERMINAL_PANES) {
      send('toast', { message: `A terminal tab holds ${MAX_TERMINAL_PANES} shells at most` });
      return null;
    }
    const source = terminalsOf(item).find((pane) => pane.id === focusedPane(item));
    const info = source?.sessionId ? pty.get(source.sessionId) : undefined;
    const sideBySide = viewOf(item) === 'split';
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset: shellPreset, cwd: info?.cwd || source?.cwd || undefined, tmuxName, ...(info ? { size: sideBySide ? halfSize(info.cols, info.rows, 'right') : { cols: info.cols, rows: info.rows } } : {}) });
    const panes = withShell(item, { id: randomUUID(), sessionId: session.id, cwd: session.cwd, tmuxName: session.tmux });
    if (!panes) {
      endForGood(session.id);
      return null;
    }
    state.updateItem<TerminalItem>(itemId, { panes });
    return panes.focus;
  };
  /** The tab's shells shown one at a time, side by side or stacked. */
  const showShells = (itemId: string, view: 'one' | 'row' | 'column'): void => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withView(item, view) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  };
  /**
   * Closes one pane of a split terminal tab: its program ends. One at work (anything but the shell at its prompt) is asked
   * about first. The tab's last pane is the tab: its close is the tab's. A task's own terminal is the task's to put away.
   * Where the tab shows its shells one at a time the words are a shell's.
   */
  const closeTerminalPane = async (itemId: string, paneId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'terminal') return false;
    const pane = terminalsOf(item).find((one) => one.id === paneId);
    if (!pane) return false;
    if (!item.panes) return askToClose(itemId);
    const word = viewOf(item) === 'one' ? 'shell' : 'pane';
    if (paneId === item.id && tasks.ofSession(item.sessionId)) {
      send('toast', { message: `This ${word} is the task’s own: close the tab to put the task away` });
      return false;
    }
    const running = pane.sessionId ? await pty.runningCommand(pane.sessionId) : null;
    if (running !== null) {
      // The program as the system names it (`npm run dev`), cut to a line.
      const line = running.replace(/\s+/g, ' ').trim();
      const yes = await confirmed(destroyQuestion({ icon: 'terminal', title: `Close this ${word}?`, detail: [{ site: line.length > 60 ? `${line.slice(0, 60)}…` : line }, ` is still running in it. Closing the ${word} ends it.`], deed: word === 'shell' ? 'Close Shell' : 'Close Pane' }), { at: 'window' });
      if (!yes) return false;
    }
    // Read again: the tab may have changed while the question was up (another pane closed, the tab itself).
    const now = state.getItem(itemId);
    const patch = now?.kind === 'terminal' ? withoutPane(now, paneId) : null;
    if (!now || !patch) return false;
    state.updateItem<TerminalItem>(itemId, patch);
    if (pane.sessionId) endForGood(pane.sessionId);
    return true;
  };
  /** The terminal in front, and the pane of it a menu acts on: the one with the keyboard. */
  const frontTerminal = (): TerminalItem | null => {
    const active = state.getActiveItem();
    return active?.kind === 'terminal' ? active : null;
  };

  /** A conversation let go for good: what only it used goes with it, then the conversation itself. */
  const letConversationGo = (threadId: string): void => {
    door.revoke(threadId);
    pageMarks.gone(threadId);
    void behind.gone(threadId);
    void secretAsks.gone(threadId);
    takeBackAll(threadId);
    void wipeSignIns(threadId);
    schedules.removeFor(threadId);
    scoreNotes.forget(threadId);
    teamLog.forget(threadId);
    void recordings.forget(threadId);
    for (const [sessionId, lend] of lentTerminals) if (lend.threadId === threadId) lendTerminal(sessionId, null);
    void agents.remove(threadId);
  };

  /**
   * Closes an item because the user asked for it. A web page is asked first whether it may go:
   * one with unsaved changes brings up "Leave this page?", and "Stay" keeps its tab. What the
   * app closes by itself (a tab that moved into a bookmark folder, an archived tab) is not asked.
   */
  const askToClose = async (itemId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    if (!item) return false;
    if (item.kind === 'web' && !(await tabs.requestClose(itemId))) return false;
    if (item.kind === 'agent' && hosts.isHosted(item.threadId)) {
      // A chat of one of Orca's bots (held under its bot): Mozel's tab of it goes, and the chat stays the bot's in Orca
      // (Orca settles none, and closing its Home Chat there would end the bot's home).
      if (hosts.of(item.threadId)?.holdsElsewhere?.(item.threadId)) {
        closeItem(itemId);
        return true;
      }
      return settleT3(item.id);
    }
    // The tab of a task's agent is the task: closing it puts the task away, which takes the tab with it.
    const task = item.kind === 'terminal' ? tasks.ofSession(item.sessionId) : item.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
    if (task) {
      const result = await putAway(task.id);
      if (!result.ok && result.message) send('toast', { message: result.message });
      return result.ok;
    }
    closeItem(itemId);
    return true;
  };
  /**
   * Puts a task away: its agent ends, its tab closes, its worktree and its branch go. Work that
   * is nowhere else (not merged, not pushed as it stands) is asked about first, in the words of
   * what is lost; "Cancel" leaves everything as it is.
   */
  const putAway = async (taskId: string): Promise<{ ok: boolean; message: string }> => {
    const task = tasks.get(taskId);
    if (!task) return { ok: false, message: 'Unknown task' };
    let result = await tasks.archive(taskId, false);
    if (!result.ok && result.reason === 'unmerged') {
      const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Throw away “${task.title}”?`, detail: `${result.message}. Its worktree and its branch are removed.`, deed: 'Throw Away' }), { at: 'window' });
      if (!yes) return { ok: false, message: '' };
      result = await tasks.archive(taskId, true);
    }
    return result.ok ? { ok: true, message: '' } : { ok: false, message: result.message };
  };
  /**
   * Settles the conversation of a tab: its work is done. The tab leaves the list and its program ends; what
   * was said, its checkpoints, its task and the task's worktree are kept, and it can be brought back from its
   * project's folder. Only a conversation that rests can be settled; one that cannot says why.
   */
  const settleItem = (itemId: string): boolean => {
    const item = state.getItem(itemId);
    // A host's conversation is archived, not settled.
    if (item?.kind === 'agent' && hosts.isHosted(item.threadId)) {
      void archiveT3(itemId);
      return true;
    }
    if (item?.kind !== 'agent' || !tasks.ofThread(item.threadId)) return false;
    try {
      agents.settle(item.threadId);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    // What only its tab could use goes: a pointer that marks a page for it, its way in through the door.
    pageMarks.gone(item.threadId);
    door.revoke(item.threadId);
    closeItem(itemId);
    const task = tasks.ofThread(item.threadId);
    // Said, with a way back for a moment; what follows a settle waits for that moment to pass.
    send('toast', { message: `“${item.title}” is settled: its project’s folder keeps it`, undo: { threadId: item.threadId } });
    if (task) runOnSettle(task);
    return true;
  };
  /**
   * Runs a script of the user's own by itself in a task's worktree, in a terminal behind in the project's folder, and
   * says how it ended. The line ends the shell with the script's success or failure: a script that succeeded takes its
   * terminal with it, one that failed leaves it ended, with what it printed. Never in tmux (it is not the user's shell
   * to come back to). On Windows the shell is PowerShell, whose own words say the same.
   */
  const runOwnBehind = (script: OwnScript, task: Task): Promise<number | null> =>
    new Promise((resolve) => {
      try {
        const line = process.platform === 'win32' ? `${script.command}; if ($?) { exit 0 } else { exit 1 }` : `${script.command} && exit 0 || exit 1`;
        const session = pty.create({ preset: presetById('custom'), cwd: task.folder, title: `${script.name} · ${task.title}`, command: line });
        const tab = state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, { background: true });
        state.addToGroup(tab.id, state.projectGroup(task.root, path.basename(task.root)).id);
        ownRuns.set(session.id, (exitCode) => {
          if (exitCode === 0) queueMicrotask(() => state.getItem(tab.id) && closeItem(tab.id));
          resolve(exitCode);
        });
      } catch (error) {
        console.warn('[scripts] a script of the user’s own could not be started:', error);
        resolve(null);
      }
    });
  /** The scripts of the user's own for a project that also run by themselves at `when`. */
  const ownScriptsAt = (root: string, when: 'worktree' | 'settle'): OwnScript[] => settings.get().ownScripts.filter((script) => script.also === when && script.root === root);
  /** How long the toast after a settle offers to undo it (the window's own `UNDO_MS` is the same). */
  const UNDO_MS = 6000;
  /**
   * A task settled: the user's scripts for its project that run then run in its worktree, one after the other. A task
   * in the project's own folder is skipped: what such a script does (cleaning build output) is for the task's copy only.
   */
  const runOnSettle = (task: Task): void => {
    if (task.branch === null || task.folder === task.root) return;
    const scripts = ownScriptsAt(task.root, 'settle');
    if (scripts.length === 0) return;
    void (async () => {
      // The toast that said so offers a way back for UNDO_MS: a conversation brought back meanwhile runs nothing.
      await new Promise((resolve) => setTimeout(resolve, UNDO_MS));
      if (task.threadId === null || !agents.thread(task.threadId)?.settled) return;
      for (const script of scripts) {
        if ((await runOwnBehind(script, task)) !== 0) send('toast', { message: `“${script.name}” did not succeed for “${task.title}”: its terminal stays in the project` });
      }
    })();
  };
  /** How long the agent of a new worktree waits for the scripts that set it up: past that it starts, and the script runs on. */
  const SET_UP_WAIT_MS = 10 * 60_000;
  /**
   * A task's worktree was made: the user's scripts for its project that run then (installing what it needs, for one) run
   * in it one after the other, and its agent waits for them. One that fails or keeps running is said in words, the
   * scripts after it are not run, and the agent starts all the same: it can see what is missing as well as the user can.
   */
  const setUpWorktree = async (task: Task): Promise<string | null> => {
    for (const script of ownScriptsAt(task.root, 'worktree')) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), SET_UP_WAIT_MS);
      });
      const ended = await Promise.race([runOwnBehind(script, task), late]);
      clearTimeout(timer);
      if (ended === 'late') return `“${script.name}” was still running after ten minutes; the agent was started, and the script runs on in its terminal.`;
      if (ended !== 0) {
        if (tasks.get(task.id)?.archivedAt === null) send('toast', { message: `“${script.name}” did not succeed in the worktree of “${task.title}”: its terminal stays in the project` });
        return `“${script.name}” did not succeed in the worktree; its terminal stays in the project.`;
      }
    }
    return null;
  };
  /**
   * A project's settled conversations, the one settled last first: in one host's section, that host's alone; else
   * (`undefined`) every host's and Mozel's own. Never a helper ask of Mozel's (its plumbing).
   */
  const settledOf = (root: string, section?: ProjectSection): Array<{ threadId: string; taskId: string; title: string; at: number }> =>
    [
      ...(section === undefined || section === null
        ? tasks.list().flatMap((task) => {
            const thread = task.threadId ? agents.thread(task.threadId) : undefined;
            return task.root === root && thread && thread.settled !== null ? [{ threadId: thread.id, taskId: task.id, title: thread.title, at: thread.settled }] : [];
          })
        : []),
      // T3's settled threads of the project: brought back, they are unsettled in T3 (and stand in both lists again).
      ...hosts
        .all()
        .filter((host) => section === undefined || host.id === section)
        .flatMap((host) => host.threads())
        .flatMap((line) => (line.root === root && line.settled !== null && !isHelperThread(line, line.title) ? [{ threadId: line.threadId, taskId: line.threadId, title: line.title, at: line.settled }] : [])),
    ].sort((a, b) => b.at - a.at);
  /** Brings a settled conversation back: a tab again, in front, in its project's folder (the one named, or the open space's). */
  const bringBack = async (threadId: string, groupId?: string): Promise<string | null> => {
    if (hosts.isHosted(threadId)) return bringBackT3(threadId);
    const thread = agents.thread(threadId);
    const task = tasks.ofThread(threadId);
    if (!thread || thread.settled === null || !task) return null;
    // Its worktree was let go while it was settled: made again from its branch before the conversation can work there.
    if (task.cleared) {
      const made = await tasks.restoreWorktree(task.id);
      if (!made.ok) {
        send('toast', { message: `It stays settled: its worktree could not be made again (${made.message})` });
        return null;
      }
    }
    agents.unsettle(threadId);
    const made = state.findAgentItem(threadId) ?? state.createAgentItem({ threadId, title: thread.title, presetId: thread.presetId, cwd: thread.cwd }, { background: false });
    const folder = groupId !== undefined && state.getActiveSpace().groups.some((group) => group.id === groupId) ? groupId : state.projectGroup(task.root, path.basename(task.root)).id;
    state.addToGroup(made.id, folder);
    tasks.adoptThread(task.id, made.id, threadId);
    state.activateItem(made.id);
    // A quick chat that is a favorite comes back to its tile, wherever it was brought back from.
    deps.keepQuickAtTile(threadId);
    return made.id;
  };
  /** What stands on a project's shelf, as a menu: each comes back by a press; under "Put Away" each goes for good, as a task does. */
  const settledMenu = (root: string, groupId?: string, section?: ProjectSection): MenuItemConstructorOptions[] => {
    const settled = settledOf(root, section);
    const name = (entry: { title: string; at: number }): string => `${entry.title.length > 48 ? `${entry.title.slice(0, 48)}…` : entry.title}  ·  ${agoWords(entry.at)}`;
    return [
      ...settled.map((entry) => ({ label: name(entry), click: () => void bringBack(entry.threadId, groupId) })),
      { type: 'separator' as const },
      { label: 'Put Away', submenu: settled.map((entry) => ({ label: name(entry), click: () => (hosts.isHosted(entry.threadId) ? void hosts.of(entry.threadId)?.archive(entry.threadId).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) })) : void putAway(entry.taskId).then((result) => (!result.ok && result.message ? send('toast', { message: result.message }) : undefined))) })) },
    ];
  };
  /**
   * T3's Archived list of the project, as a submenu of the folder (where the shelf stands): each comes back by a press
   * (T3's Unarchive), as a row again, or onto the shelf if it was settled when it was archived.
   */
  const archivedMenu = (root: string, groupId?: string, section?: ProjectSection): MenuItemConstructorOptions[] => {
    // In one host's section, that host's archive alone; never a helper ask of Mozel's.
    const archived = hosts
      .all()
      .filter((host) => section === undefined || host.id === section)
      .flatMap((host) => host.archivedOf(root).filter((entry) => !isHelperThread(host.line(entry.threadId), entry.title)).map((entry) => ({ ...entry, host })));
    if (archived.length === 0) return [];
    const name = (entry: { title: string; at: number }): string => `${entry.title.length > 48 ? `${entry.title.slice(0, 48)}…` : entry.title}  ·  ${agoWords(entry.at)}`;
    return [
      {
        label: 'Archived',
        submenu: archived.map((entry) => ({ label: name(entry), click: () => void unarchiveThread(entry.threadId, groupId) })),
      },
    ];
  };
  /**
   * A host's archived conversation brought back (T3's Unarchive): its row again, in front, or onto its project's shelf if
   * it was settled when it was archived.
   */
  const unarchiveThread = async (threadId: string, groupId?: string): Promise<void> => {
    const host = hosts.of(threadId);
    if (!host) return;
    const title = host.line(threadId)?.title ?? 'The conversation';
    try {
      await host.unarchive(threadId);
    } catch (error) {
      return t3Said(error);
    }
    t3Settling.delete(threadId);
    await showT3Thread(threadId, true);
    if (!state.findAgentItem(threadId)) {
      if (groupId) void bringBack(threadId, groupId);
      else send('toast', { message: `“${title}” is back from ${host.name}’s archive: its project’s shelf holds it` });
    }
  };
  /** A host's archived conversation removed for good, after the same question a row's Delete… asks. */
  const deleteArchivedThread = async (threadId: string): Promise<void> => {
    const host = hosts.of(threadId);
    if (!host) return;
    const title = host.line(threadId)?.title ?? 'this conversation';
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Delete “${title}”?`, detail: `It is removed from ${host.name} for good, with everything said in it, here and in ${host.name}.`, deed: 'Delete' }), { at: 'window' });
    if (!yes) return;
    const removed = await host.remove(threadId).then(
      () => true,
      (error: unknown) => {
        t3Said(error);
        return false;
      },
    );
    if (removed) void wipeSignIns(threadId);
    deps.sendArchiveArea();
  };

  return {
    closeItem, splitTerminal, addShell, showShells, closeTerminalPane, frontTerminal, letConversationGo, askToClose, putAway, settleItem,
    runOnSettle, setUpWorktree, settledOf, bringBack, settledMenu, archivedMenu, unarchiveThread, deleteArchivedThread,
  };
}
