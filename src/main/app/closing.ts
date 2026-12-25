// Closing and putting away: a tab closed (and a terminal tab's own panes), a conversation let go, a task put away or
// settled (with the project's own scripts run when a task settles or its worktree is set up), and an archived
// conversation brought back. A host's conversation is closed and archived in Mozel alone (main/app/host-list.ts).

import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { TerminalItem, EventChannel, EventPayloads, AgentPreset } from '../../shared/ipc.ts';
import type { PageMarks } from '../page-marks.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { TaskManager } from '../tasks.ts';
import type { Recordings } from '../recordings.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { agoWords } from '../../shared/agent.ts';
import { randomUUID } from 'node:crypto';
import { sessionsOf, type PaneSide, focusedPane, terminalsOf, MAX_TERMINAL_PANES, halfSize, withSplit, viewOf, withShell, withView, withoutPane, type ShellsAs } from '../../shared/term-panes.ts';
import type { ScoreNotes } from '../score-notes.ts';
import type { TeamLog } from '../team-log.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import type { KeptList } from '../kept-list.ts';

/** What closing needs from bootstrap. */
interface ClosingDeps {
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
  readonly pty: PtyManager;
  readonly endForGood: (sessionId: string) => void;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly scoreNotes: ScoreNotes;
  readonly teamLog: TeamLog;
  readonly shellPreset: AgentPreset;
  /** What of the hosts is archived in Mozel, put there and brought back (main/app/host-list.ts). */
  readonly kept: KeptList;
  readonly archiveRow: (itemId: string) => boolean;
  readonly restoreRow: (threadId: string) => Promise<string | null>;
  readonly sendArchiveArea: () => void;
  readonly keepQuickAtTile: (threadId: string) => void;
}

/**
 * How tabs, terminal panes, conversations and tasks are closed, settled and brought back.
 */
export function createClosing(deps: ClosingDeps) {
  const {
    settings, state, send, hosts, confirmed, takeBackAll, recordings, wipeSignIns, pageMarks, tabs, pty, endForGood,
    agents, tasks, scoreNotes, teamLog, shellPreset, kept, archiveRow, restoreRow,
  } = deps;
  const closeItem = (itemId: string): void => {
    const inPrivate = state.isPrivateItem(itemId);
    const item = state.closeItem(itemId);
    if (!item) return;
    if (item.kind === 'web') tabs.destroy(itemId);
    if (item.kind === 'terminal') {
      // Every pane's session: an ended one leaves the list with its tab; one at work stays a session, as the tab's
      // does. A private space keeps nothing: what runs in it ends with its tab.
      for (const sessionId of sessionsOf(item)) if (inPrivate || pty.get(sessionId)?.status === 'exited') endForGood(sessionId);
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
  const splitTerminal = async (itemId: string, paneId: string | null, side: PaneSide): Promise<string | null> => {
    const asked = state.getItem(itemId);
    if (asked?.kind !== 'terminal') return null;
    const from = paneId ?? focusedPane(asked);
    await pty.folder(terminalsOf(asked).find((pane) => pane.id === from)?.sessionId ?? '');
    // Read again: the tab may have changed while the folder was asked for.
    const item = state.getItem(itemId);
    const source = item?.kind === 'terminal' ? terminalsOf(item).find((pane) => pane.id === from) : undefined;
    if (item?.kind !== 'terminal' || !source) return null;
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
  const addShell = async (itemId: string): Promise<string | null> => {
    const asked = state.getItem(itemId);
    if (asked?.kind !== 'terminal') return null;
    await pty.folder(terminalsOf(asked).find((pane) => pane.id === focusedPane(asked))?.sessionId ?? '');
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
  const showShells = (itemId: string, view: ShellsAs): void => {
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
    pageMarks.gone(threadId);
    takeBackAll(threadId);
    void wipeSignIns(threadId);
    scoreNotes.forget(threadId);
    teamLog.forget(threadId);
    void recordings.forget(threadId);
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
    if (item.kind === 'agent' && hosts.isHosted(item.threadId)) return archiveRow(item.id);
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
    if (item?.kind === 'agent' && hosts.isHosted(item.threadId)) return archiveRow(itemId);
    if (item?.kind !== 'agent' || !tasks.ofThread(item.threadId)) return false;
    try {
      agents.settle(item.threadId);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    // What only its tab could use goes: a pointer that marks a page for it.
    pageMarks.gone(item.threadId);
    closeItem(itemId);
    // Said, with a way back for a moment.
    send('toast', { message: `“${item.title}” is settled: its project’s folder keeps it`, undo: { threadId: item.threadId } });
    return true;
  };
  /**
   * A project's archived conversations, the newest first: in one host's section, that host's alone; else (`undefined`)
   * every host's and Mozel's own.
   */
  const settledOf = (root: string, section?: ProjectSection): Array<{ threadId: string; taskId: string; title: string; at: number }> =>
    [
      ...(section === undefined || section === null
        ? tasks.list().flatMap((task) => {
            const thread = task.threadId ? agents.thread(task.threadId) : undefined;
            return task.root === root && thread && thread.settled !== null ? [{ threadId: thread.id, taskId: task.id, title: thread.title, at: thread.settled }] : [];
          })
        : []),
      ...kept.archived().flatMap((row) => (row.root === root && (section === undefined || row.hostId === section) ? [{ threadId: row.threadId, taskId: row.threadId, title: row.title, at: row.at }] : [])),
    ].sort((a, b) => b.at - a.at);
  /** Brings an archived conversation back: a tab again, in front, in its project's folder (the one named, or the open space's). */
  const bringBack = async (threadId: string, groupId?: string): Promise<string | null> => {
    if (hosts.isHosted(threadId)) return restoreRow(threadId);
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
  /** A project's archived conversations as a menu: each comes back by a press; a task of Mozel's own can be put away for good. */
  const settledMenu = (root: string, groupId?: string, section?: ProjectSection): MenuItemConstructorOptions[] => {
    const settled = settledOf(root, section);
    const own = settled.filter((entry) => !hosts.isHosted(entry.threadId));
    const name = (entry: { title: string; at: number }): string => `${entry.title.length > 48 ? `${entry.title.slice(0, 48)}…` : entry.title}  ·  ${agoWords(entry.at)}`;
    return [
      ...settled.map((entry) => ({ label: name(entry), click: () => void bringBack(entry.threadId, groupId) })),
      ...(own.length > 0
        ? [{ type: 'separator' as const }, { label: 'Put Away', submenu: own.map((entry) => ({ label: name(entry), click: () => void putAway(entry.taskId).then((result) => (!result.ok && result.message ? send('toast', { message: result.message }) : undefined)) })) }]
        : []),
    ];
  };
  /** An archived conversation of a host's taken out of Mozel: its host keeps it, and it can be taken in again. */
  const forgetThread = (threadId: string): void => {
    const row = kept.archivedRow(threadId);
    if (!kept.forget(threadId) || !row) return;
    deps.sendArchiveArea();
    send('toast', { message: `“${row.title}” is out of Mozel. ${hosts.of(threadId)?.name ?? 'Its host'} keeps it` });
  };

  return {
    closeItem, splitTerminal, addShell, showShells, closeTerminalPane, frontTerminal, letConversationGo, askToClose, putAway, settleItem,
    settledOf, bringBack, settledMenu, forgetThread,
  };
}
