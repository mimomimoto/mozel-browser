// The command palette's window: a small frameless child window of the chrome window, placed over it where the palette
// stands. macOS draws its glass behind it, so the page, sidebar and desktop under it show through blurred. A
// `WebContentsView` could not do this: views are drawn into the window, so nothing under them shows through.
//
// It is centred on the window with its field a little above the middle. The page reports its height (`palette:size`) and
// the window grows downwards, so the field never moves while results change. It closes when it loses the keyboard and
// when the chrome window moves, resizes, is minimized, hidden or enters or leaves full screen. Cmd+T text that was
// neither run nor dismissed with Escape stays drawn while the window is hidden, and the next Cmd+T in the same space
// opens on it (app.ts keeps the text per space).

import { BrowserWindow, type Rectangle, type Session } from 'electron';
import type { PaletteMode } from '../shared/ipc.ts';
import { BEHIND_WINDOW, type MaterialSettings } from '../shared/material.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

/** The palette's maximum width, and the margin it keeps from the window's sides. */
const PALETTE_WIDTH = 660;
const SIDE_MARGIN = 24;
/** The field's row: the window's height before the page reports its own. */
const FIELD_HEIGHT = 56;

/** The palette's rectangle in window coordinates for a content area of this size; `scale`: the UI scale (`height` is the page's own). */
function paletteRect(content: Rectangle, height: number, scale: number): Rectangle {
  const field = FIELD_HEIGHT * scale;
  const width = Math.max(0, Math.min(Math.round(PALETTE_WIDTH * scale), content.width - SIDE_MARGIN * 2));
  const top = Math.round(Math.min(Math.max(SIDE_MARGIN, content.height * 0.4 - field / 2), content.height * 0.4));
  const room = Math.max(field, content.height - top - SIDE_MARGIN);
  return { x: content.x + Math.round((content.width - width) / 2), y: content.y + top, width, height: Math.round(Math.min(Math.max(FIELD_HEIGHT, height) * scale, room)) };
}

export class OverlayView {
  /** The palette's own window; its page is `overlay.html`. */
  readonly palette: BrowserWindow;
  private visible = false;
  /** Its page's script runs: before that, what it is told is lost. */
  private loaded = false;
  private bounds: Rectangle | null = null;
  private pending: { query: string; mode: PaletteMode; material: MaterialSettings; draft: boolean } | null = null;
  /** How the palette was last opened while shown (Cmd+T's 'new', the address's 'current', ...). */
  private mode: PaletteMode | null = null;
  private height = FIELD_HEIGHT;
  private readonly win: BrowserWindow;
  private readonly onHidden: () => void;
  private readonly onAway: () => void;
  private readonly handBack: () => void;
  private readonly keptFor: () => string | null;
  private readonly scale: () => number;
  /** The space whose unfinished Cmd+T text the page keeps drawn while the window is hidden; null when drawn empty. */
  private keptSpace: string | null = null;
  /** Set briefly after the palette hides, while the chrome window takes the keyboard back (see `hide`). */
  private handingBack: ReturnType<typeof setTimeout> | null = null;

  /**
   * `onHidden`: the palette hid. `onAway`: it hid because the keyboard went to another window or app (the chrome window
   * did not get the blur, the palette did). `keptFor`: when Cmd+T's palette hides, the space whose unfinished text is kept,
   * or null. `scale`: the UI scale its page is drawn at, 1 for 100 %.
   */
  constructor(options: { win: BrowserWindow; chromeSession: Session; preloadPath: string; onHidden: () => void; onAway: () => void; handBack: () => void; keptFor: () => string | null; scale: () => number; bootArguments: string[]; clear: boolean }) {
    this.win = options.win;
    this.onHidden = options.onHidden;
    this.onAway = options.onAway;
    this.handBack = options.handBack;
    this.keptFor = options.keptFor;
    this.scale = options.scale;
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
      // macOS rounds a frameless window's corners and its glass with them; the page's box uses the same radius.
      roundedCorners: true,
      title: 'Mozel',
      // Where macOS draws no glass (Windows, Linux) the page paints a solid background in a rounded box.
      ...(mac ? { visualEffectState: 'active' as const } : { transparent: true }),
      backgroundColor: '#00000000',
      webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments }),
    });
    this.palette.excludedFromShownWindowsMenu = true;
    this.setClear(options.clear);
    const contents = this.palette.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('did-finish-load', () => {
      this.loaded = true;
      this.showPending();
    });
    // Its renderer died: the palette goes, and its page is loaded again for the next time.
    contents.on('render-process-gone', (_event, details) => {
      this.loaded = false;
      this.hide();
      if (details.reason !== 'clean-exit') setTimeout(() => !contents.isDestroyed() && contents.reload(), 300);
    });
    this.palette.on('blur', () => {
      if (!this.visible) return;
      this.hide();
      // Where the keyboard went is known only a moment later: the chrome window, or another app or window.
      setTimeout(() => {
        if (!this.win.isDestroyed() && !this.win.isFocused()) this.onAway();
      }, 60);
    });
    // The palette sits over one place of the window, so a user move, resize, minimize, hide or full-screen change hides it.
    // A move or resize the app makes itself (placing a new window, a cascade) is followed instead, so a new window keeps the
    // palette it opens with.
    for (const event of ['will-move', 'will-resize', 'minimize', 'hide', 'enter-full-screen', 'leave-full-screen'] as const) {
      this.win.on(event as 'minimize', () => this.hide());
    }
    for (const event of ['move', 'resize'] as const) {
      this.win.on(event as 'move', () => {
        if (this.visible) this.place();
      });
    }
    // Shown while its window did not have the keyboard (a new window still coming to the front, the app behind another):
    // the keyboard goes to the palette once the window gets it.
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

  /** The glass behind the palette, matching the chrome window's (window.ts setBlur). */
  setClear(on: boolean): void {
    if (this.palette.isDestroyed() || process.platform !== 'darwin') return;
    this.palette.setVibrancy(on ? BEHIND_WINDOW : null);
  }

  /** The stage's bounds; their arrival means the window is laid out. The palette is placed by the window's content box. */
  setBounds(bounds: Rectangle): void {
    this.bounds = bounds;
    this.showPending();
  }

  /** What was asked for before the window was laid out, or before the page could hear. */
  private showPending(): void {
    if (!this.pending || !this.loaded || !this.bounds || this.bounds.width === 0 || this.bounds.height === 0) return;
    const { query, mode, material, draft } = this.pending;
    this.pending = null;
    this.show(query, mode, material, draft);
  }

  /** The page's box is this tall: the window takes the height and keeps its top. */
  setHeight(height: number): void {
    this.height = height;
    if (this.visible) this.place();
  }

  private place(): void {
    if (this.win.isDestroyed() || this.palette.isDestroyed()) return;
    const rect = paletteRect(this.win.getContentBounds(), this.height, this.scale());
    const now = this.palette.getBounds();
    if (now.x === rect.x && now.y === rect.y && now.width === rect.width && now.height === rect.height) return;
    this.palette.setBounds(rect, false);
  }

  /**
   * Shows the palette. Until the renderer reports the content area the window has no layout and the palette would be
   * misplaced, so the request waits for the first bounds, and for the palette's own page. `draft`: `query` is Cmd+T's
   * unfinished text.
   */
  show(query: string, mode: PaletteMode, material: MaterialSettings, draft = false): void {
    if (!this.loaded || !this.bounds || this.bounds.width === 0 || this.bounds.height === 0 || this.palette.isDestroyed()) {
      this.pending = { query, mode, material, draft };
      return;
    }
    this.visible = true;
    this.mode = mode;
    this.keptSpace = null;
    const height = this.win.getContentBounds().height / this.scale();
    // The material setting goes along: the palette uses the same glass as the window (renderer/overlay.ts).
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
    // Cmd+T text that was neither run nor dismissed with Escape is kept; read before `mode` is cleared.
    this.keptSpace = this.mode === 'new' ? this.keptFor() : null;
    this.mode = null;
    const hadKeyboard = !this.palette.isDestroyed() && this.palette.isFocused();
    // When the palette's window hides, macOS makes the chrome window key again and refocuses the view that had the
    // keyboard before. In a split that focus would bring its pane to the front (tabs.ts onFocus), and the pane that Cmd+D
    // or New Split had just put in front would lose the address typed for it. So during the hand-back a page taking focus
    // moves nothing (`isHandingBack`), and the keyboard goes to the front pane (`handBack`).
    if (hadKeyboard) {
      if (this.handingBack) clearTimeout(this.handingBack);
      this.handingBack = setTimeout(() => (this.handingBack = null), 100);
      this.handBack();
    }
    if (!this.palette.isDestroyed()) {
      this.palette.hide();
      if (this.loaded) this.palette.webContents.send('palette:closed', { keep: this.keptSpace !== null });
    }
    // The keyboard goes back to the window under the palette; macOS would leave it nowhere.
    if (hadKeyboard && !this.win.isDestroyed() && this.win.isVisible()) this.win.focus();
    this.onHidden();
  }

  /**
   * The window now shows this space: kept text of another space is cleared so Cmd+T here never shows it for a frame (a
   * window shows what its page last drew). This matters most for a private space.
   */
  showsSpace(spaceId: string | null): void {
    if (this.visible || this.keptSpace === null || this.keptSpace === spaceId) return;
    this.keptSpace = null;
    if (!this.palette.isDestroyed()) this.palette.webContents.send('palette:closed', { keep: false });
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Whether the chrome window is taking the keyboard back from the palette that just hid: a page's focus then is not the user's choice. */
  isHandingBack(): boolean {
    return this.handingBack !== null;
  }

  /** Whether the palette has the keyboard (its window is key). */
  isFocused(): boolean {
    return this.visible && !this.palette.isDestroyed() && this.palette.isFocused();
  }

  /** Whether the palette is shown, opened in this mode. */
  showing(mode: PaletteMode): boolean {
    return this.visible && this.mode === mode;
  }

  destroy(): void {
    this.visible = false;
    if (!this.palette.isDestroyed()) this.palette.destroy();
  }
}
