// Parts of the main window in windows of their own. Each is a Mozel chrome page that draws its one thing with the same
// component as the main window, fed the same events (the main window's `send` mirrors the channels each kind needs):
//  - a conversation (renderer/conversation-window.ts): it stays a tab of the main window, both show it, and either may
//    be written in;
//  - a task's review (renderer/review-window.ts): the review of that task, whatever tab is in front;
//  - a terminal (renderer/terminal-window.ts): moved, not shown twice (a program has one size). The main window's pane
//    says where it is, and closing the window brings it back.
// Closing the tab (or archiving the task) closes its window; closing the window leaves the tab.

import { BrowserWindow, nativeTheme, type BaseWindow, type Session, type WebContents } from 'electron';
import type { SchemeChoice } from '../shared/ipc.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import { schemeArgument, titleBarOptions, windowColours } from './window.ts';

export type SideKind = 'conversation' | 'review' | 'terminal';

const PAGES: Record<SideKind, { page: string; width: number; height: number; minWidth: number; minHeight: number }> = {
  conversation: { page: 'conversation.html', width: 760, height: 860, minWidth: 380, minHeight: 320 },
  review: { page: 'review.html', width: 1120, height: 860, minWidth: 560, minHeight: 360 },
  terminal: { page: 'terminal.html', width: 860, height: 560, minWidth: 360, minHeight: 200 },
};

interface SideWindowDeps {
  chromeSession: Session;
  preloadPath: string;
  /** Marks the page as trusted chrome for IPC. */
  trust: (webContentsId: number) => void;
  /** Sends it the main window's events that its kind needs. */
  mirror: (contents: WebContents, kind: SideKind) => void;
  scheme: () => SchemeChoice;
  /** A window was opened or closed, or the keyboard came to it or left it (a terminal's pane in the main window says where it is). */
  changed: (kind: SideKind) => void;
}

const keyOf = (kind: SideKind, id: string): string => `${kind}:${id}`;

export class SideWindows {
  private readonly open = new Map<string, { kind: SideKind; id: string; win: BrowserWindow }>();
  private readonly deps: SideWindowDeps;

  constructor(deps: SideWindowDeps) {
    this.deps = deps;
  }

  /** Opens one thing in its own window, or brings its window to the front. */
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
    // A chrome page never navigates or opens windows; a link it shows opens as a tab of the main window.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-redirect', (event) => event.preventDefault());
    // Its page died: it starts again, in the colours of now (it was made with those of then).
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit') setTimeout(() => !win.isDestroyed() && win.webContents.reload(), 300);
    });
    win.webContents.on('did-finish-load', () => win.webContents.send('scheme:changed', this.deps.scheme()));
    win.once('ready-to-show', () => win.show());
    void win.loadURL(`${CHROME_ORIGIN}/${page.page}#${encodeURIComponent(id)}`);
    this.open.set(key, { kind, id, win });
    win.on('focus', () => this.deps.changed(kind));
    win.on('blur', () => this.deps.changed(kind));
    win.on('closed', () => {
      if (this.open.get(key)?.win !== win) return;
      this.open.delete(key);
      this.deps.changed(kind);
    });
    this.deps.changed(kind);
    return win;
  }

  /** The ids of a kind's things in their own windows (tab ids, or task ids for a review). */
  items(kind: SideKind): string[] {
    return [...this.open.values()].filter((entry) => entry.kind === kind).map((entry) => entry.id);
  }

  /** What the chrome windows are told of the terminals here (`terminal:out`). */
  terminalsOut(): { itemIds: string[]; front: string | null } {
    const front = this.focused();
    return { itemIds: this.items('terminal'), front: front?.kind === 'terminal' ? front.id : null };
  }

  /** The page of one thing's window, for messages meant for it alone (a terminal's menu). */
  contents(kind: SideKind, id: string): WebContents | null {
    const win = this.open.get(keyOf(kind, id))?.win;
    return win && !win.isDestroyed() ? win.webContents : null;
  }

  /** What a window shows, when it is one of these. */
  of(win: BaseWindow): { kind: SideKind; id: string } | null {
    for (const entry of this.open.values()) if (entry.win === win) return { kind: entry.kind, id: entry.id };
    return null;
  }

  /** What a page draws, when it is one of these windows'. */
  kindOf(contents: WebContents): SideKind | null {
    for (const entry of this.open.values()) if (!entry.win.isDestroyed() && entry.win.webContents === contents) return entry.kind;
    return null;
  }

  /** The window of a page, so a menu pops up over the window that asked for it. */
  windowOf(contents: WebContents): BrowserWindow | null {
    for (const entry of this.open.values()) if (!entry.win.isDestroyed() && entry.win.webContents === contents) return entry.win;
    return null;
  }

  /** The one of these windows that has the keyboard: a key of the menu is about it, not about the tab in front elsewhere. */
  focused(): { kind: SideKind; id: string; win: BrowserWindow } | null {
    return [...this.open.values()].find(({ win }) => !win.isDestroyed() && win.isFocused()) ?? null;
  }

  /** Windows of things that are gone (a tab closed, a task archived) close; the others take their new title. */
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

  /** The scheme or the system appearance changed: open windows follow. */
  setScheme(scheme: SchemeChoice): void {
    const colours = windowColours(scheme, nativeTheme.shouldUseDarkColors);
    for (const { win } of this.open.values()) {
      if (win.isDestroyed()) continue;
      win.setBackgroundColor(colours.background);
      win.webContents.send('scheme:changed', scheme);
    }
  }
}
