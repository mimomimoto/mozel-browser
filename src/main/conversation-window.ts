// Parts of the main window in windows of their own (as Claude's and Codex's desktop apps pop a conversation out and
// VS Code moves a terminal into a new window; a review read on a second monitor beside the work).
// Each is a chrome page of Mozel's own that draws its one thing with the same component as the main window, fed with
// the same events (the main window's `send` mirrors the channels each kind needs to it):
//  - a conversation (renderer/conversation-window.ts): it stays a tab of the main window, both show it, and either may
//    be written in;
//  - a task's review (renderer/review-window.ts): the review of that one task, whatever tab is in front there;
//  - a terminal (renderer/terminal-window.ts): moved, not shown twice (a program has one size): the main window's pane
//    says where it is, and closing the window brings it back.
// Closing the tab (or archiving the task) closes its window; closing the window leaves the tab.

import { BrowserWindow, nativeTheme, type Session, type WebContents } from 'electron';
import type { SchemeChoice } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { schemeArgument, titleBarOptions, windowColours } from './window.ts';

export type SideKind = 'conversation' | 'review' | 'terminal';

/** Each kind's page, and the size it opens at. */
const PAGES: Record<SideKind, { page: string; width: number; height: number; minWidth: number; minHeight: number }> = {
  conversation: { page: 'conversation.html', width: 760, height: 860, minWidth: 380, minHeight: 320 },
  review: { page: 'review.html', width: 1120, height: 860, minWidth: 560, minHeight: 360 },
  terminal: { page: 'terminal.html', width: 860, height: 560, minWidth: 360, minHeight: 200 },
};

export interface SideWindowDeps {
  chromeSession: Session;
  preloadPath: string;
  /** Marks the page as trusted chrome for IPC. */
  trust: (webContentsId: number) => void;
  /** Sends it the events the main window's page gets that its kind needs. */
  mirror: (contents: WebContents, kind: SideKind) => void;
  scheme: () => SchemeChoice;
  /** A window was opened or closed (the main window's pane of a terminal says where it is). */
  changed: (kind: SideKind) => void;
}

const keyOf = (kind: SideKind, id: string): string => `${kind}:${id}`;

export class SideWindows {
  private readonly open = new Map<string, { kind: SideKind; id: string; win: BrowserWindow }>();
  private readonly deps: SideWindowDeps;

  constructor(deps: SideWindowDeps) {
    this.deps = deps;
  }

  /** Opens one thing in a window of its own (a tab's conversation or terminal, a task's review), or brings its window to the front. */
  show(kind: SideKind, id: string, title: string): BrowserWindow {
    const key = keyOf(kind, id);
    const there = this.open.get(key)?.win;
    if (there && !there.isDestroyed()) {
      if (there.isMinimized()) there.restore();
      there.focus();
      return there;
    }
    const page = PAGES[kind];
    const scheme = this.deps.scheme();
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    const win = new BrowserWindow({
      width: page.width,
      height: page.height,
      minWidth: page.minWidth,
      minHeight: page.minHeight,
      title: title || 'Mozel',
      show: false,
      ...titleBarOptions(colours),
      backgroundColor: colours.background,
      webPreferences: secureWebPreferences({ session: this.deps.chromeSession, preload: this.deps.preloadPath, arguments: [schemeArgument(scheme)] }),
    });
    this.deps.trust(win.webContents.id);
    this.deps.mirror(win.webContents, kind);
    // A chrome page: it never navigates and opens nothing (a link it shows opens as a tab of the main window).
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-redirect', (event) => event.preventDefault());
    win.once('ready-to-show', () => win.show());
    void win.loadURL(`${CHROME_ORIGIN}/${page.page}#${encodeURIComponent(id)}`);
    this.open.set(key, { kind, id, win });
    win.on('closed', () => {
      if (this.open.get(key)?.win !== win) return;
      this.open.delete(key);
      this.deps.changed(kind);
    });
    this.deps.changed(kind);
    return win;
  }

  /** What of a kind is in a window of its own (tab ids, or task ids for a review). */
  items(kind: SideKind): string[] {
    return [...this.open.values()].filter((entry) => entry.kind === kind).map((entry) => entry.id);
  }

  has(kind: SideKind, id: string): boolean {
    const win = this.open.get(keyOf(kind, id))?.win;
    return win !== undefined && !win.isDestroyed();
  }

  /** The page of one thing's window, to send it what is meant for it alone (a terminal's menu). */
  contents(kind: SideKind, id: string): WebContents | null {
    const win = this.open.get(keyOf(kind, id))?.win;
    return win && !win.isDestroyed() ? win.webContents : null;
  }

  /** The window of a page (a menu pops up over the window that asked for it). */
  windowOf(contents: WebContents): BrowserWindow | null {
    for (const entry of this.open.values()) if (!entry.win.isDestroyed() && entry.win.webContents === contents) return entry.win;
    return null;
  }

  /** Windows of things that are gone (a tab closed, a task archived) close; the others take their title. */
  follow(kind: SideKind, titles: Map<string, string>): void {
    for (const entry of this.open.values()) {
      if (entry.kind !== kind || entry.win.isDestroyed()) continue;
      const title = titles.get(entry.id);
      if (title === undefined) entry.win.close();
      else if (title !== '' && entry.win.getTitle() !== title) entry.win.setTitle(title);
    }
  }

  close(kind: SideKind, id: string): void {
    this.open.get(keyOf(kind, id))?.win.close();
  }

  /** The scheme or the system's appearance changed: open windows follow. */
  setScheme(scheme: SchemeChoice): void {
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    for (const { win } of this.open.values()) {
      if (win.isDestroyed()) continue;
      win.setBackgroundColor(colours.background);
      win.webContents.send('scheme:changed', scheme);
    }
  }
}
