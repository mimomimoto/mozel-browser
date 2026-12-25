// Helpers shared by IPC handlers and the menu: terminals made, a tab shown beside another, a split tidied, arranged or
// split to the right, a page's companion, a tab opened in another browser, picture in picture, the panes cycled, the
// theme, commands for the chrome page, Settings opened at a section, and the lens.

import os from 'node:os';
import path from 'node:path';
import { shell, nativeTheme, Menu, type MenuItemConstructorOptions, type BaseWindow } from 'electron';
import type { AgentPreset, TabGroup, TerminalItem, ThemeSetting, UiCommand, SettingsPage, EventChannel, EventPayloads, PaletteMode } from '../../shared/ipc.ts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { arrangePatternsFor, arrangedAs, MAX_PANES } from '../../shared/layout.ts';
import { paneOfSession, withFocus } from '../../shared/term-panes.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { ChromeWindow } from '../window-set.ts';
import type { ConversationActs } from '../../shared/conversation-pane.ts';
import type { WindowParts } from './types.ts';

/** Commands that change what stands around a page, or the page itself: a page or a conversation in front keeps the keyboard. */
const KEEPS_KEYBOARD: ReadonlySet<UiCommand> = new Set<UiCommand>([
  'toggle-sidebar', 'show-sidebar', 'hide-sidebar', 'toggle-projects', 'show-projects', 'hide-projects', 'toggle-focus-mode', 'toggle-score',
  'toggle-focus', 'zoom-in', 'zoom-out', 'zoom-reset', 'bookmark-page', 'show-stage',
]);

/** What these commands need from bootstrap. */
interface StageCommandDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly cur: () => ChromeWindow<WindowParts> | null;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly conversationKey: (what: Parameters<ConversationActs['key']>[0]) => void;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly tabs: TabManager;
  readonly pty: PtyManager;
  splitAsk: { itemId: string; chosen: boolean } | null;
  readonly showPalette: (mode: PaletteMode, query?: string) => void;
  readonly closeItem: (itemId: string) => void;
}

/**
 * The commands the menu, the palette and the IPC handlers share.
 */
export function createStageCommands(deps: StageCommandDeps) {
  const { settings, state, cur, send, conversationKey, inWindow, tabs, pty } = deps;
  /**
   * What a new session starts: the login shell, or a command typed into it ('custom', from the Sessions drawer or a
   * script). An agent is never started as a terminal's preset: one the user starts by hand in a shell is known by the
   * program in its foreground (pty.ts `identify`).
   */
  const presetById = (presetId: string): AgentPreset => {
    if (presetId === 'custom') return { id: 'custom', name: 'Custom', kind: 'agent', command: '', args: [] };
    return settings.presets().find((p) => p.id === 'shell')!;
  };

  /**
   * Where a new terminal starts (Settings › Terminal): home by default, the project in front when so set, or a folder
   * chosen there (home when it is gone).
   */
  const terminalCwd = (): string => {
    const startIn = settings.get().terminal.startIn;
    if (startIn === 'project') return state.landingProject()?.root ?? state.getActiveSpace().projectRoot ?? os.homedir();
    if (startIn !== 'home' && path.isAbsolute(startIn) && existsSync(startIn)) return startIn;
    return os.homedir();
  };

  /** A project's folder by its id (a folder with a root), or undefined. */
  const projectFolder = (groupId: string | undefined): TabGroup | undefined =>
    groupId ? state.listSpaces().flatMap((space) => space.groups).find((group) => group.id === groupId && group.root !== null) : undefined;
  /** A terminal or a page the user asked for: lands where the mode is (state.landingProject), at the project's root. */
  const newTerminalHere = (cwd?: string, into?: TabGroup): TerminalItem => {
    const project = into ?? state.landingProject();
    // A project asked for by name ("Terminal here") starts it there; otherwise where Settings says.
    const item = createTerminal('shell', { cwd: cwd ?? into?.root ?? terminalCwd() });
    state.landByMode(item.id, project);
    return item;
  };
  const createTerminal = (
    presetId: string,
    options: { cwd?: string | undefined; title?: string | undefined; command?: string | undefined; env?: Record<string, string>; background?: boolean } = {},
  ): TerminalItem => {
    const preset = presetById(presetId);
    const tmuxName = settings.get().terminal.persistSessions ? `mozel-${randomUUID().slice(0, 8)}` : undefined;
    const session = pty.create({ preset, cwd: options.cwd ?? terminalCwd(), title: options.title, command: options.command, tmuxName, env: options.env });
    return state.createTerminalItem({ sessionId: session.id, title: session.title, presetId: session.presetId, cwd: session.cwd, tmuxName: session.tmux }, options.background ? { background: true } : {});
  };

  /** Shows `newId` in a pane next to `anchorId`: splits a single view, grows a layout, or just activates. */
  const showBeside = (anchorId: string, newId: string): void => {
    const space = state.getActiveSpace();
    if (!space.layout) {
      // A tab that stands in a folder stays there when something is opened beside it: the split the two make
      // takes the folder's place for it (a project's conversation with its terminal is still the project's).
      const folder = state.folderOf(anchorId);
      state.setLayout('columns', [anchorId, newId]);
      const made = folder ? state.getActiveSpace().splits.find((split) => split.itemIds.includes(anchorId) && split.itemIds.includes(newId)) : undefined;
      if (folder && made && state.folderOf(anchorId) !== folder) state.addToGroup(made.id, folder);
      return;
    }
    const pane = space.layout.itemIds.indexOf(anchorId);
    if (pane === -1 || !state.insertPane(pane, newId, 'auto')) state.activateItem(newId);
  };
  const tidyActiveSplit = (): void => {
    const splitId = state.getActiveSpace().layout?.splitId;
    if (!splitId || !state.tidySplit(splitId)) send('toast', { message: 'Nothing to tidy: open a split first' });
  };

  /** The split in front takes the next of the patterns its number of panes has (the menu's key walks them). */
  const arrangeActiveSplitNext = (): void => {
    const split = state.getActiveSpace().splits.find((sp) => sp.id === state.getActiveSpace().layout?.splitId);
    const patterns = split ? arrangePatternsFor(split.itemIds.length) : [];
    if (!split || patterns.length === 0) {
      send('toast', { message: 'Nothing to arrange: open a split first' });
      return;
    }
    const now = arrangedAs(split.root);
    state.arrangeSplit(split.id, patterns[(now ? patterns.indexOf(now) + 1 : 0) % patterns.length]!);
  };

  /** Pane header action: a conversation gets a terminal in its folder. */
  const openCompanion = (itemId: string): string => {
    const item = state.getItem(itemId);
    if (!item) throw new Error('Unknown item');
    let created: string;
    if (item.kind === 'agent') {
      // A conversation gets a terminal in its folder, where its agent works.
      created = createTerminal('shell', { cwd: item.cwd || undefined }).id;
      state.updateItem<TerminalItem>(created, { of: item.threadId });
      const folder = state.folderOf(itemId);
      if (folder) state.addToGroup(created, folder);
    } else {
      created = createTerminal('shell').id;
    }
    showBeside(itemId, created);
    return created;
  };

  /** The user asked for it explicitly, so no prompt: hand the page to the default browser. */
  const openExternalTab = (itemId: string): void => {
    const item = state.getItem(itemId);
    if (item?.kind !== 'web' || !/^https?:/.test(item.url)) return;
    void shell.openExternal(item.url);
  };

  /**
   * The video of a tab goes into a window of its own, or comes back from it (main/pip.ts: the
   * playing video of any frame of the page, the largest first). Fixed scripts with a user
   * gesture, like a browser's own media control; nothing of the page's is taken but a few numbers.
   */
  const togglePictureInPicture = async (itemId: string): Promise<boolean> => {
    const result = await tabs.pips.toggle(itemId);
    if (result === 'none') send('toast', { message: 'No video on this page' });
    return result !== 'none';
  };

  /** ⌥⌘] / ⌥⌘[: the active pane moves around the layout. */
  const cyclePane = (delta: number): void => {
    const space = state.getActiveSpace();
    const ids = space.layout?.itemIds ?? [];
    if (ids.length < 2) return;
    const current = Math.max(0, ids.indexOf(space.activeItemId ?? ''));
    const next = ids[(current + delta + ids.length) % ids.length];
    if (next) state.activateItem(next);
  };

  const openSession = (sessionId: string): TerminalItem => {
    const existing = state.findTerminalOf(sessionId);
    if (existing) {
      state.activateItem(existing.id);
      // A pane of a split tab: the keyboard goes to it.
      const paneId = paneOfSession(existing, sessionId);
      const panes = paneId ? withFocus(existing, paneId) : null;
      if (panes) state.updateItem<TerminalItem>(existing.id, { panes });
      return existing;
    }
    const info = pty.get(sessionId);
    if (!info) throw new Error('Unknown terminal session');
    return state.createTerminalItem({ sessionId, title: info.title, presetId: info.presetId, cwd: info.cwd, tmuxName: info.tmux });
  };

  const setTheme = async (theme: ThemeSetting): Promise<void> => {
    const next = await settings.update({ theme });
    nativeTheme.themeSource = theme;
    send('settings:changed', next);
  };

  const uiCommand = (command: UiCommand): void => {
    // The front conversation's own keys go to its page, not to the window's.
    if (command.startsWith('agent-')) return conversationKey(command.slice('agent-'.length) as Parameters<ConversationActs['key']>[0]);
    if (!KEEPS_KEYBOARD.has(command)) cur()?.main.focusChrome();
    send('ui:command', { command });
  };
  /** Settings opens at one of its pages, scrolled to a heading when one is named: the menu bar's way to what is set there. */
  const openSettingsAt = (section: SettingsPage, heading?: string): void => {
    cur()?.main.focusChrome();
    send('ui:settings', heading ? { section, heading } : { section });
  };
  /** A view of the space in front's list (shared/lens.ts): "project" asks which project to focus on, in a menu; "all" ends a focus. */
  const showLens = (lens: 'project' | 'all'): void => {
    const space = state.getActiveSpace();
    if (lens === 'all') return state.setLens(space.id, null);
    const projects = space.groups.filter((group) => group.root !== null);
    const focused = space.lens?.kind === 'project' ? space.lens.groupId : null;
    Menu.buildFromTemplate(
      projects.length === 0
        ? [{ label: 'No Project in This Space', enabled: false }]
        : projects.map((group): MenuItemConstructorOptions => ({ label: group.name, type: 'radio', checked: group.id === focused, click: () => state.setLens(space.id, { kind: 'project', groupId: group.id }) })),
    ).popup(inWindow());
  };

  const splitRight = (): void => {
    const space = state.getActiveSpace();
    const active = state.getActiveItem();
    if (!active) return deps.showPalette('new');
    const ids = space.layout?.itemIds ?? [active.id];
    if (ids.length >= MAX_PANES) {
      send('toast', { message: `A split holds ${MAX_PANES} panes at most` });
      return;
    }
    const at = ids.indexOf(active.id);
    const project = state.landingProject();
    const item = state.createWebItem('', { background: true });
    state.landByMode(item.id, project);
    if (!state.insertPane(at === -1 ? ids.length - 1 : at, item.id, 'right')) {
      deps.closeItem(item.id);
      return;
    }
    deps.splitAsk = { itemId: item.id, chosen: false };
    deps.showPalette('current');
  };
  /** The palette closed: with nothing chosen, the pane ⌘D opened goes again (only while it is still empty). */
  const endSplitAsk = (): void => {
    const asked = deps.splitAsk;
    if (!asked || asked.chosen) return;
    deps.splitAsk = null;
    const item = state.getItem(asked.itemId);
    if (item?.kind === 'web' && item.url === '') deps.closeItem(asked.itemId);
  };
  /**
   * A choice was made for the pane ⌘D opened. An address opened in it; anything else that came to the front (an open tab,
   * a new terminal) takes the pane's place, and the empty tab goes.
   */
  const settleSplitAsk = (asked: { itemId: string }): void => {
    if (deps.splitAsk === asked) deps.splitAsk = null;
    const item = state.getItem(asked.itemId);
    const front = state.getActiveItem();
    if (item?.kind !== 'web' || item.url !== '' || !front || front.id === asked.itemId) return;
    // What came to the front stands outside the split (its split is no longer shown): the split comes back with the empty
    // pane in front, and what was chosen takes that pane.
    const split = state.getActiveSpace().splits.find((one) => one.itemIds.includes(asked.itemId));
    if (split && !split.itemIds.includes(front.id)) {
      state.activateItem(asked.itemId);
      const panes = state.getActiveSpace().layout?.itemIds ?? [];
      const pane = panes.indexOf(asked.itemId);
      if (pane !== -1) state.assignPane(pane, front.id);
    }
    deps.closeItem(asked.itemId);
    // (Closing a tab hands the front to the one it came from: what was chosen stays in front.)
    state.activateItem(front.id);
  };

  return {
    presetById, terminalCwd, projectFolder, newTerminalHere, createTerminal, showBeside, tidyActiveSplit, arrangeActiveSplitNext, openCompanion,
    openExternalTab, togglePictureInPicture, cyclePane, openSession, setTheme, uiCommand, openSettingsAt, showLens, splitRight, endSplitAsk,
    settleSplitAsk,
  };
}
