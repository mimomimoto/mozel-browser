// IPC handlers of questions (the ask view), downloads, terminals and their panes, a folder's Git status, and a new
// conversation's tab.

import path from 'node:path';
import type { WebContents, MenuItemConstructorOptions } from 'electron';
import type { TerminalItem, AgentPreset } from '../../shared/ipc.ts';
import type { DownloadManager } from '../downloads.ts';
import type { IpcRouter } from '../ipc.ts';
import type { AskView } from '../ask-view.ts';
import { gitRoot, gitStatus, gitDiff } from '../git.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { withFocus, withRatio, withMoved, paneOfSession, type PaneSide } from '../../shared/term-panes.ts';
import { terminalAnswer } from '../../shared/terminal-lend.ts';
import { findTmux, type PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { WindowSet, ChromeWindow } from '../window-set.ts';
import type { WindowParts } from './types.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
export interface TerminalHandlerDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly askViews: Map<number, AskView>;
  readonly asker: AppAsker;
  readonly downloads: DownloadManager;
  readonly pty: PtyManager;
  readonly agents: AgentEngine;
  readonly lentTerminals: Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>;
  readonly lendTerminal: (sessionId: string, threadId: string | null) => void;
  readonly sessionsInView: Map<string, Set<string>>;
  readonly presetById: (presetId: string) => AgentPreset;
  readonly terminalCwd: () => string;
  readonly createTerminal: (presetId: string, options?: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean }) => TerminalItem;
  readonly splitTerminal: (itemId: string, paneId: string | null, side: PaneSide) => string | null;
  readonly addShell: (itemId: string) => string | null;
  readonly showShells: (itemId: string, view: "one" | "row" | "column") => void;
  readonly closeTerminalPane: (itemId: string, paneId: string) => Promise<boolean>;
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
}

/**
 * Registers the questions', downloads' and terminals' handlers.
 */
export function registerTerminalHandlers(deps: TerminalHandlerDeps) {
  const {
    settings, state, windows, cur, askViews, asker, downloads, pty, agents, lentTerminals, lendTerminal, sessionsInView, presetById, terminalCwd,
    createTerminal, splitTerminal, addShell, showShells, closeTerminalPane, router, popupAt,
  } = deps;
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

  router.handle('download:show', ({ id }) => downloads.show(id));
  router.handle('download:cancel', ({ id }) => downloads.cancel(id));

  router.handle('term:attach', ({ sessionId }) => pty.attach(sessionId));
  router.handle('term:detach', ({ sessionId }) => pty.detach(sessionId));
  router.handle('term:history', ({ sessionId, rows }) => pty.paneHistory(sessionId, rows));
  router.handle('term:edit-state', ({ sessionId }) => pty.editState(sessionId));
  router.handle('term:prompt-jump', ({ sessionId, back, prompts }) => pty.jumpPrompt(sessionId, back, prompts));
  router.handle('term:write', ({ sessionId, data }) => {
    // The user types in a terminal lent to an agent: it is the user's again until they hand it back (what the terminal
    // answers to its program is no typing).
    const lend = lentTerminals.get(sessionId);
    if (lend && !lend.paused && !terminalAnswer(data)) {
      lend.paused = true;
      pty.setLent(sessionId, lend.threadId, true);
    }
    pty.write(sessionId, data);
  });
  router.handle('terminal:lent-menu', ({ sessionId, x, y }) => {
    const lend = lentTerminals.get(sessionId);
    if (!lend) return;
    const title = agents.thread(lend.threadId)?.title ?? 'the conversation';
    popupAt(
      [
        ...(lend.paused ? [{ label: 'Hand It Back to the Agent', sublabel: `“${title}” may type here again`, click: () => {
          const now = lentTerminals.get(sessionId);
          if (!now) return;
          now.paused = false;
          pty.setLent(sessionId, now.threadId, false);
        } }] : []),
        { label: 'Take It Back', sublabel: `“${title}” no longer reads or types here`, click: () => lendTerminal(sessionId, null) },
      ],
      x,
      y,
    );
  });
  router.handle('term:reply', async ({ sessionId, text, ai }) => {
    // The reply strip answers an AI: if the shell prompt is what waits there now, the words must not run as a command.
    if (ai && (await pty.identify(sessionId, true)) === null) throw new Error('No AI is running in that session any more');
    pty.reply(sessionId, text);
  });
  router.handle('term:resize', ({ sessionId, cols, rows }) => pty.resize(sessionId, cols, rows));
  router.handle('term:kill', ({ sessionId }) => pty.kill(sessionId));
  router.handle('term:split', ({ itemId, paneId, side }) => ({ paneId: splitTerminal(itemId, paneId ?? null, side) }));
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
  router.handle('term:new-shell', ({ itemId }) => ({ paneId: addShell(itemId) }));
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
    if (!item || item.sessionId === sessionId || paneOfSession(item, sessionId) === null) return;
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
  router.handle('agent:rename', ({ sessionId, title }) => {
    pty.rename(sessionId, title);
    const item = state.findTerminalItem(sessionId);
    if (item) state.updateItem<TerminalItem>(item.id, { title });
  });
  router.handle('agent:presets', () => settings.presets());

  return { fromChromePage };
}
