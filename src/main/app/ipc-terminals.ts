// IPC handlers of questions (the ask view), downloads, terminals and their panes, a folder's Git status, and a new
// conversation's tab.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { TerminalItem, AgentPreset } from '../../shared/ipc.ts';
import type { DownloadManager } from '../downloads.ts';
import type { IpcRouter } from '../ipc.ts';
import type { AskView } from '../ask-view.ts';
import { gitRoot, gitStatus, gitDiff } from '../git.ts';
import { withFocus, withRatio, withMoved, withSession, paneOfSession, type PaneSide, type ShellsAs } from '../../shared/term-panes.ts';
import { terminalAnswer } from '../../shared/terminal-answer.ts';
import type { SideWindows } from '../conversation-window.ts';
import type { Notifier } from '../notify.ts';
import { findTmux, type PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
interface TerminalHandlerDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly sideWindows: SideWindows;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly askViews: Map<number, AskView>;
  readonly asker: AppAsker;
  readonly downloads: DownloadManager;
  readonly pty: PtyManager;
  readonly notifier: Notifier;
  readonly sessionsInView: Map<string, Set<string>>;
  readonly presetById: (presetId: string) => AgentPreset;
  readonly terminalCwd: () => string;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly splitTerminal: (itemId: string, paneId: string | null, side: PaneSide) => Promise<string | null>;
  readonly addShell: (itemId: string) => Promise<string | null>;
  readonly showShells: (itemId: string, view: ShellsAs) => void;
  readonly closeTerminalPane: (itemId: string, paneId: string) => Promise<boolean>;
  readonly router: IpcRouter;
}

/**
 * Registers the questions', downloads' and terminals' handlers.
 */
export function registerTerminalHandlers(deps: TerminalHandlerDeps) {
  const {
    settings, state, windows, sideWindows, cur, askViews, asker, downloads, pty, notifier, sessionsInView, presetById,
    terminalCwd, createTerminal, splitTerminal, addShell, showShells, closeTerminalPane, router,   } = deps;
  // Questions. The chrome page asks its own and says where things stand; only an ask view says what was answered.
  const fromChromePage = (sender: WebContents): void => {
    if (windows.ofContents(sender)?.win.webContents.id !== sender.id) throw new Error('Rejected: not the chrome page');
  };
  router.handle('ask:open', ({ question, about, still }, { sender }) => {
    fromChromePage(sender);
    return asker.ask(question, about, { still, fromChrome: true });
  });
  // (Each runs as the window the page or ask view is part of: its own Asker answers.)
  router.handle('ask:located', ({ id, geometry }, { sender }) => {
    fromChromePage(sender);
    cur()?.parts?.asker.located(id, geometry);
  });
  router.handle('ask:ready', (_request, { sender }) => {
    if (askViews.get(sender.id)?.markReady()) cur()?.parts?.asker.ready(sender.id);
  });
  router.handle('ask:measured', ({ id, width, height }, { sender }) => cur()?.parts?.asker.measured(sender.id, id, { width, height }));
  router.handle('ask:answer', ({ id, action, remember, byKey, value }, { sender }) => cur()?.parts?.asker.answered(sender.id, id, action, remember, byKey, value));

  router.handle('download:list', () => downloads.list());
  router.handle('download:show', ({ id }) => downloads.show(id));
  router.handle('download:cancel', ({ id }) => downloads.cancel(id));

  /** The page that shows a terminal: the window it was moved to, else the chrome window whose space holds its tab. */
  const shownBy = (sessionId: string): number | null => {
    const item = state.findTerminalOf(sessionId);
    const page = item ? (sideWindows.contents('terminal', item.id) ?? windows.ofItem(item.id)?.win.webContents) : null;
    return page?.id ?? null;
  };
  /** Sessions the user named: the titles their programs set leave the name alone (a tab keeps that over a restart, `TerminalItem.named`). */
  const namedByHand = new Set<string>();
  const drawing = new Set<number>();
  router.handle('term:attach', ({ sessionId }, { sender }) => {
    const page = sender.id;
    // A window that closes says nothing of the terminals it drew.
    if (!drawing.has(page)) {
      drawing.add(page);
      sender.once('destroyed', () => {
        drawing.delete(page);
        pty.leave(page);
      });
    }
    return pty.attach(sessionId, page);
  });
  router.handle('term:detach', ({ sessionId }, { sender }) => pty.detach(sessionId, sender.id));
  // Every page that draws a terminal hears its bell: one of them has it told.
  router.handle('term:bell', ({ sessionId }, { sender }) => {
    const info = pty.get(sessionId);
    if (info && pty.speaks(sessionId, sender.id, shownBy(sessionId))) notifier.onBell(info);
  });
  router.handle('term:history', ({ sessionId, rows }) => pty.paneHistory(sessionId, rows));
  router.handle('term:find', ({ sessionId, text, forward, next }) => pty.findInPane(sessionId, text, forward, next));
  router.handle('term:clear', ({ sessionId, row }) => pty.clearPane(sessionId, row));
  router.handle('term:edit-state', ({ sessionId }) => pty.editState(sessionId));
  router.handle('term:prompt-jump', ({ sessionId, back, prompts }) => pty.jumpPrompt(sessionId, back, prompts));
  router.handle('term:write', ({ sessionId, data }, { sender }) => {
    if (terminalAnswer(data) && !pty.speaks(sessionId, sender.id, shownBy(sessionId))) return;
    pty.write(sessionId, data);
  });
  router.handle('term:reply', async ({ sessionId, text, ai }) => {
    // The reply strip answers an AI: if the shell prompt is what waits there now, the words must not run as a command.
    if (ai && (await pty.identify(sessionId, true)) === null) throw new Error('No AI is running in that session any more');
    pty.reply(sessionId, text);
  });
  router.handle('term:resize', ({ sessionId, cols, rows }) => pty.resize(sessionId, cols, rows));
  router.handle('term:kill', ({ sessionId }) => pty.kill(sessionId));
  router.handle('term:split', async ({ itemId, paneId, side }) => ({ paneId: await splitTerminal(itemId, paneId ?? null, side) }));
  router.handle('term:pane-close', async ({ itemId, paneId }) => ({ closed: await closeTerminalPane(itemId, paneId) }));
  router.handle('term:pane-focus', ({ itemId, paneId }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withFocus(item, paneId) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  router.handle('term:pane-ratio', ({ itemId, splitId, ratio }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withRatio(item, splitId, ratio) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  // The strip of a tab's shells: one more, the way they are shown, one moved along it.
  router.handle('term:new-shell', async ({ itemId }) => ({ paneId: await addShell(itemId) }));
  router.handle('term:shells-view', ({ itemId, view }) => showShells(itemId, view));
  router.handle('term:shell-move', ({ itemId, paneId, index }) => {
    const item = state.getItem(itemId);
    const panes = item?.kind === 'terminal' ? withMoved(item, paneId, index) : null;
    if (panes) state.updateItem<TerminalItem>(itemId, { panes });
  });
  // A program in a pane named its terminal: its own shell takes the name (the strip and the bar read it), not the tab,
  // which follows its own terminal. Only a pane's session, never the tab's own or one of no tab.
  router.handle('term:pane-title', ({ sessionId, title }) => {
    const item = state.findTerminalOf(sessionId);
    if (!item || item.sessionId === sessionId || paneOfSession(item, sessionId) === null || namedByHand.has(sessionId)) return;
    pty.rename(sessionId, title);
  });
  router.handle('term:in-view', ({ sessionIds }, { sender }) => {
    const chrome = windows.ofContents(sender);
    if (chrome) sessionsInView.set(chrome.key, new Set(sessionIds));
  });
  router.handle('term:tmux', () => ({ available: findTmux() !== null, path: findTmux() }));
  router.handle('git:status', async ({ cwd }) => {
    if (!path.isAbsolute(cwd)) return { root: null, files: [], unfiltered: [] };
    const root = await gitRoot(cwd);
    return { root, ...(root ? await gitStatus(root) : { files: [], unfiltered: [] }) };
  });
  router.handle('git:diff', async ({ cwd, path: file, untracked }) => {
    if (!path.isAbsolute(cwd) || file.split('/').includes('..')) return { diff: '' };
    const root = await gitRoot(cwd);
    return { diff: root ? await gitDiff(root, file, untracked) : '' };
  });
  router.handle('term:list', () => pty.list());

  router.handle('agent:create', ({ presetId, command, cwd, title, open }) => {
    if (open === false) {
      const preset = presetById(presetId);
      const session = pty.create({ preset, cwd: cwd ?? terminalCwd(), title, command });
      return { sessionId: session.id, itemId: null };
    }
    const item = createTerminal(presetId, { cwd, title, command });
    return { sessionId: item.sessionId, itemId: item.id };
  });
  router.handle('agent:rerun', ({ sessionId }) => {
    const was = pty.get(sessionId);
    if (was?.status !== 'exited') return;
    const command = was.presetId === 'custom' ? [was.command, ...was.args].join(' ') : undefined;
    const item = state.findTerminalOf(sessionId);
    if (item) {
      const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
      const session = pty.create({ preset: presetById(was.presetId), cwd: was.cwd, title: was.title, command, tmuxName, size: { cols: was.cols, rows: was.rows } });
      state.updateItem<TerminalItem>(item.id, withSession(item, sessionId, { sessionId: session.id, tmuxName: session.tmux })!);
      state.activateItem(item.id);
    } else createTerminal(was.presetId, { cwd: was.cwd, title: was.title, command });
    pty.remove(sessionId);
  });
  router.handle('agent:rename', ({ sessionId, title }) => {
    pty.rename(sessionId, title);
    namedByHand.add(sessionId);
    const item = state.findTerminalItem(sessionId);
    if (item) state.updateItem<TerminalItem>(item.id, { title, named: true });
  });
  router.handle('agent:presets', () => settings.presets());

  return { fromChromePage };
}
