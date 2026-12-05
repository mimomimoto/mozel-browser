// The command palette's window: a small frameless window of its own, a child of the chrome window, laid over it where
// the palette stands. macOS draws its glass behind it, so what lies under the palette (the web page, the sidebar, the
// desktop) is seen through it, blurred, as through the sidebar; the page tints it with the space's glass. A view over
// the web views (a `WebContentsView`) could not do this: views are drawn into the window, so nothing under them shows
// through.
//
// It stands in the middle of the window, sidebar and all: its field a little above the middle. The page says how tall
// it is (`palette:size`), and the window takes that height, growing downwards: the field never moves while results
// change. It closes when it loses the keyboard (a click elsewhere, another app), and when the chrome window moves,
// changes size, is minimized, hidden or goes full screen. ⌘T's text that was neither run nor put away with Escape
// stays drawn while the window is away, and the next ⌘T in the same space opens on it (app.ts keeps the text, per
// space).

import { BrowserWindow, type Rectangle, type Session } from 'electron';
import type { PaletteMode } from '../shared/ipc.ts';
import { BEHIND_WINDOW, type MaterialSettings } from '../shared/material.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

/** The palette's width at most, and the margin it keeps from the window's sides. */
const PALETTE_WIDTH = 660;
const SIDE_MARGIN = 24;
/** The field's row: the window's height before the page has said its own. */
const FIELD_HEIGHT = 56;

/** Where the palette stands in a window's content of this size (window coordinates). */
export function paletteRect(content: Rectangle, height: number): Rectangle {
  const width = Math.max(0, Math.min(PALETTE_WIDTH, content.width - SIDE_MARGIN * 2));
  const top = Math.round(Math.min(Math.max(SIDE_MARGIN, content.height * 0.4 - 28), content.height * 0.4));
  const room = Math.max(FIELD_HEIGHT, content.height - top - SIDE_MARGIN);
  return { x: content.x + Math.round((content.width - width) / 2), y: content.y + top, width, height: Math.min(Math.max(FIELD_HEIGHT, Math.round(height)), room) };
}

export class OverlayView {
  /** The palette's own window; its page is `overlay.html`. */
  readonly palette: BrowserWindow;
  private visible = false;
  private bounds: Rectangle | null = null;
  private pending: { query: string; mode: PaletteMode; material: MaterialSettings; draft: boolean } | null = null;
  /** The way the palette was last opened while it shows (⌘T's 'new', the address's 'current', …). */
  private mode: PaletteMode | null = null;
  /** The height the page last said it has. */
  private height = FIELD_HEIGHT;
  private readonly win: BrowserWindow;
  private readonly onHidden: () => void;
  private readonly onAway: () => void;
  private readonly handBack: () => void;
  private readonly keptFor: () => string | null;
  /** The space whose unfinished ⌘T text the page keeps drawn while the window is away; null when it is drawn empty. */
  private keptSpace: string | null = null;
  /** Until a moment after the palette went: the chrome window is taking the keyboard back (see `hide`). */
  private handingBack: ReturnType<typeof setTimeout> | null = null;

  /**
   * `onHidden`: the palette went. `onAway`: it went because the keyboard went to another window or app (the chrome window
   * did not hear its own blur: it was the palette's). `keptFor`: as ⌘T's palette goes, the space whose unfinished text
   * is kept (the page keeps it drawn), or null.
   */
  constructor(options: { win: BrowserWindow; chromeSession: Session; preloadPath: string; onHidden: () => void; onAway: () => void; handBack: () => void; keptFor: () => string | null; bootArguments: string[]; clear: boolean }) {
    this.win = options.win;
    this.onHidden = options.onHidden;
    this.onAway = options.onAway;
    this.handBack = options.handBack;
    this.keptFor = options.keptFor;
    const mac = process.platform === 'darwin';
    this.palette = new BrowserWindow({
      parent: this.win,
      show: false,
      width: PALETTE_WIDTH,
      height: FIELD_HEIGHT,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      hasShadow: true,
      // macOS rounds a frameless window's corners and its glass with them (the page's box has the same radius).
      roundedCorners: true,
      title: 'Mozel',
      // Where macOS draws no glass (Windows, Linux) the page paints its solid ground in a rounded box.
      ...(mac ? { visualEffectState: 'active' as const } : { transparent: true }),
      backgroundColor: '#00000000',
      webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments }),
    });
    this.palette.excludedFromShownWindowsMenu = true;
    this.setClear(options.clear);
    const contents = this.palette.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    this.palette.on('blur', () => {
      if (!this.visible) return;
      this.hide();
      // Where the keyboard went is known a moment later: the chrome window, or something else (another app or window).
      setTimeout(() => {
        if (!this.win.isDestroyed() && !this.win.isFocused()) this.onAway();
      }, 60);
    });
    // The palette stands over one place of the window: the user moving the window or changing its size, minimizing it,
    // hiding it or taking it into or out of full screen puts the palette away. A move or a size the app itself gives
    // (a new window placed as it is shown, a cascade) is followed instead, so that a new window keeps the palette it
    // opens with.
    for (const event of ['will-move', 'will-resize', 'minimize', 'hide', 'enter-full-screen', 'leave-full-screen'] as const) {
      this.win.on(event as 'minimize', () => this.hide());
    }
    for (const event of ['move', 'resize'] as const) {
      this.win.on(event as 'move', () => {
        if (this.visible) this.place();
      });
    }
    // Shown while its window did not have the keyboard (a new window still on its way to the front, the app behind
    // another): the keyboard goes to the palette once the window has it.
    this.win.on('focus', () => {
      if (!this.visible || this.palette.isDestroyed() || this.palette.isFocused()) return;
      this.palette.focus();
      this.palette.webContents.focus();
    });
    this.win.once('closed', () => this.destroy());
    void contents.loadURL(`${CHROME_ORIGIN}/overlay.html`);
  }

  get webContents(): Electron.WebContents {
    return this.palette.webContents;
  }

  get webContentsId(): number {
    return this.palette.webContents.id;
  }

  /** The glass behind the palette, as behind the chrome window (main/window.ts setBlur). */
  setClear(on: boolean): void {
    if (this.palette.isDestroyed() || process.platform !== 'darwin') return;
    this.palette.setVibrancy(on ? BEHIND_WINDOW : null);
  }

  /** The stage's box tells that the window is laid out (the palette is placed by the window's own content box). */
  setBounds(bounds: Rectangle): void {
    this.bounds = bounds;
    if (this.pending && bounds.width > 0 && bounds.height > 0) {
      const { query, mode, material, draft } = this.pending;
      this.pending = null;
      this.show(query, mode, material, draft);
    }
  }

  /** The page's box is this tall: the window takes it, its top where it is. */
  setHeight(height: number): void {
    this.height = height;
    if (this.visible) this.place();
  }

  private place(): void {
    if (this.win.isDestroyed() || this.palette.isDestroyed()) return;
    const rect = paletteRect(this.win.getContentBounds(), this.height);
    const now = this.palette.getBounds();
    if (now.x === rect.x && now.y === rect.y && now.width === rect.width && now.height === rect.height) return;
    this.palette.setBounds(rect, false);
  }

  /**
   * Shows the palette. Before the renderer has reported the content area, the window has no layout; showing it then
   * would stand in the wrong place, so the request waits for the first bounds. `draft`: `query` is ⌘T's unfinished text.
   */
  show(query: string, mode: PaletteMode, material: MaterialSettings, draft = false): void {
    if (!this.bounds || this.bounds.width === 0 || this.bounds.height === 0 || this.palette.isDestroyed()) {
      this.pending = { query, mode, material, draft };
      return;
    }
    this.visible = true;
    this.mode = mode;
    this.keptSpace = null;
    const { height } = this.win.getContentBounds();
    // The glass's setting goes with it: the palette is made of the glass the window shows (renderer/overlay.ts).
    this.palette.webContents.send('palette:open', { query, mode, material, windowHeight: height, draft });
    this.place();
    if (this.win.isFocused() || this.palette.isFocused()) {
      this.palette.show();
      this.palette.focus();
      this.palette.webContents.focus();
    } else this.palette.showInactive();
  }

  hide(): void {
    this.pending = null;
    if (!this.visible) return;
    this.visible = false;
    // ⌘T's text that was neither run nor put away with Escape is kept (asked before `mode` is forgotten).
    this.keptSpace = this.mode === 'new' ? this.keptFor() : null;
    this.mode = null;
    const hadKeyboard = !this.palette.isDestroyed() && this.palette.isFocused();
    // As the palette's window goes, macOS makes the chrome window the key window again and gives the keyboard back to
    // the view that had it before the palette opened. In a split that view's focus would bring its pane to the front
    // (main/tabs.ts onFocus), and the pane ⌘D or New Split had just put in front would lose the address typed for it.
    // So meanwhile a page taking the keyboard moves nothing (`isHandingBack`), and the keyboard is given to what is in
    // front (`handBack`).
    if (hadKeyboard) {
      if (this.handingBack) clearTimeout(this.handingBack);
      this.handingBack = setTimeout(() => (this.handingBack = null), 100);
      this.handBack();
    }
    if (!this.palette.isDestroyed()) {
      this.palette.hide();
      this.palette.webContents.send('palette:closed', { keep: this.keptSpace !== null });
    }
    // The keyboard goes back to the window the palette stood over (macOS would leave it nowhere).
    if (hadKeyboard && !this.win.isDestroyed() && this.win.isVisible()) this.win.focus();
    this.onHidden();
  }

  /**
   * The window now shows this space: a kept text of another space is no longer drawn, so that ⌘T here never shows it
   * for a frame (a window shows what its page last drew), a private space's least of all.
   */
  showsSpace(spaceId: string | null): void {
    if (this.visible || this.keptSpace === null || this.keptSpace === spaceId) return;
    this.keptSpace = null;
    if (!this.palette.isDestroyed()) this.palette.webContents.send('palette:closed', { keep: false });
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Whether the chrome window is taking the keyboard back from the palette, which just went: a page's focus then is not the user's choice. */
  isHandingBack(): boolean {
    return this.handingBack !== null;
  }

  /** Whether the palette has the keyboard (its window is the key window). */
  isFocused(): boolean {
    return this.visible && !this.palette.isDestroyed() && this.palette.isFocused();
  }

  /** Whether the palette shows, opened in this way. */
  showing(mode: PaletteMode): boolean {
    return this.visible && this.mode === mode;
  }

  destroy(): void {
    this.visible = false;
    if (!this.palette.isDestroyed()) this.palette.destroy();
  }
}
