// A sidebar that peeks (the pointer reached the window's edge) is drawn in a frameless child window of the chrome window,
// one per side: `sheet.html` boots the sidebar's own component in it, fed the chrome page's store and handing its actions
// back (renderer/sheet.ts). It is the pinned sidebar as it looks every day, brought over the page: against the window's
// edge, the whole height of the window, on the same glass as the chrome window with the sidebar's own layers over it
// (styles/material.css), so what is under it shows as it shows under the pinned one. (A clear window that let the page
// through sharply, as "Shows through" says, was too transparent; a floating card inset from the edge was not the sidebar
// the user knows.) Nothing under the sheet is pictured, moved or resized: the page keeps playing.
//
// A child window is not clipped by its parent, so the sheet does not slide in from outside the window: its window stands
// at its place and widens from the window's edge, while its page keeps the sidebar at full width against the far side. The
// visible part is the sheet's leading edge first, as if it slid in from under the window's edge. It goes by fading out
// where it stands. Both are moved from here a frame at a time (`animate`), on `--ease-out`, in PEEK_IN_MS and PEEK_OUT_MS:
// macOS's own frame animation (`setBounds(rect, true)`) took about 310 ms for a sidebar on its own curve, and held the
// main process for all of it.
//
// The page is a view of the sidebar's full width inside the window, never resized by a slide: the window shows more or
// less of it. A page resized at every step showed, for the first frame of a slide, its last picture stretched (the one
// it drew one point wide). Folding by narrowing the window was filmed too: a window that changes its place and its
// size in one step (the right sheet) shows its new content a frame before its new frame, so the glass stood without the
// page at its outer edge for two frames. A fade changes neither.
//
// Whether the pointer left the sheet is read here, from the system's pointer, while a sheet is out: the sheet's window,
// the pages under it and the chrome page each see only their own part of the pointer's way. Having the keyboard does not
// keep a sheet out (a press on a row gives it the keyboard, and the row's board or terminal may not take it back); typing
// in one of its fields does (`field`), and so does a menu opened from it (`menuOptions`). A sheet that was asked for, by
// a key or the menu in a window too narrow for its sidebar, stays wherever the pointer is until the pointer has been on
// it, or something else in the window is pressed (`staying`, `pressedBeside`).

import { BaseWindow, WebContentsView, screen, type BrowserWindow, type Rectangle, type Session } from 'electron';
import { onCoveredEdge, pointerWithSheet, sheetRect, sheetRectAt, type SheetSide } from '../shared/sheet-geometry.ts';
import { easeOut, PEEK_IN_MS, PEEK_OUT_MS } from '../shared/sidebar-motion.ts';
import { BEHIND_WINDOW } from '../shared/material.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';

export type { SheetSide } from '../shared/sheet-geometry.ts';

/** A step of a slide: about a frame of a 120 Hz display (each step works out the width for the time it runs at). */
const STEP_MS = 8;
/** While a sheet slides in, and a moment after, the pointer leaving does not count. */
const ARRIVING_MS = PEEK_IN_MS + 100;
/** How often the pointer is read while a sheet is out: about a frame. */
const POINTER_MS = 16;
/** Reads outside the sheet in a row before it goes (about 40 ms: a pointer crossing a corner is not leaving). */
const AWAY_READS = 3;
/** How soon the sheet of a sidebar just folded away is made. */
const READY_MS = 500;
/** How long the sheet of a pinned sidebar is kept. */
const UNUSED_MS = 60_000;
/** A menu whose close is never heard holds the sheet no longer than this. */
const MENU_HOLD_MS = 60_000;

export class SheetWindow {
  /** Made once the chrome page has loaded (`prewarm`) or when first shown: never while the app starts. */
  private made: BaseWindow | null = null;
  /** The sheet's page, at the sidebar's full width inside the window (`frame`). */
  private madeView: WebContentsView | null = null;
  readonly side: SheetSide;
  private readonly parent: BrowserWindow;
  private shown = false;
  private width = 280;
  private arriving = 0;
  /** The next step of a slide or a fade under way (`animate`). */
  private slideTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerTimer: ReturnType<typeof setInterval> | null = null;
  private awayReads = 0;
  /** It was asked for, and the pointer has not been on it yet. */
  private staying = false;
  /** Reasons the sheet stays out whatever the pointer does (a menu or a question opened from it). */
  private readonly holds = new Set<string>();
  private menus = 0;
  /**
   * A field of the sheet's page has the page's focus (its search, a rename), as its page says. With the window's keyboard,
   * read from macOS when it matters, that is typing; the page's own word for the window's focus is not used (it never
   * comes to a page whose focus is emulated, and a field keeps the page's focus after the window loses the keyboard).
   */
  private fieldFocused = false;
  /** The sheet lets the pointer through to the chrome window, the pointer being on the window's resize band (`readPointer`). */
  private passing = false;
  private readonly onAway: () => void;
  private readonly handBack: () => void;
  private readonly options: { chromeSession: Session; preloadPath: string; bootArguments: () => string[]; onMade: (webContentsId: number) => void; onGone: (webContentsId: number) => void };
  /** Makes the sheet soon, or lets it go after a while (`expect`). */
  private idle: NodeJS.Timeout | null = null;
  private clear: boolean;

  /**
   * `onAway`: the pointer left the sheet (the chrome page folds the sidebar). `handBack`: the sheet had the keyboard and
   * went; the keyboard goes back to what is in front of the chrome window.
   */
  constructor(options: { parent: BrowserWindow; side: SheetSide; chromeSession: Session; preloadPath: string; bootArguments: () => string[]; clear: boolean; onAway: () => void; handBack: () => void; onMade: (webContentsId: number) => void; onGone: (webContentsId: number) => void }) {
    this.parent = options.parent;
    this.side = options.side;
    this.onAway = options.onAway;
    this.handBack = options.handBack;
    this.options = options;
    this.clear = options.clear;
    // The chrome window moving, resizing or changing its state takes the sheet with it, or away. The chrome page is told, as
    // when the pointer leaves: a sidebar it takes for out would never peek again.
    for (const event of ['minimize', 'hide', 'enter-full-screen', 'leave-full-screen', 'will-move', 'will-resize'] as const) {
      this.parent.on(event as 'minimize', () => {
        if (!this.shown) return;
        this.hide(true);
        this.onAway();
      });
    }
    this.parent.once('closed', () => this.destroy());
  }

  /**
   * Whether its sidebar may peek: then the sheet's window is made ahead of its first use, so that the first peek does not
   * wait for its page. Pinned, the sidebar has no use for it, and its process is let go after a while.
   */
  expect(peeks: boolean): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.parent.isDestroyed()) return;
    // (Made a moment after the fold, which glides meanwhile; a peek before that makes it at once.)
    if (peeks && !this.made) {
      this.idle = setTimeout(() => {
        this.idle = null;
        if (!this.parent.isDestroyed()) void this.win;
      }, READY_MS);
    } else if (!peeks && this.made) {
      this.idle = setTimeout(() => {
        this.idle = null;
        if (!this.shown) this.destroy();
      }, UNUSED_MS);
    }
    this.idle?.unref();
  }

  /** Whether the window was made (its page may call main). */
  isMade(): boolean {
    return this.made !== null && !this.made.isDestroyed();
  }

  get win(): BaseWindow {
    if (this.made) return this.made;
    this.fieldFocused = false;
    const options = this.options;
    this.made = new BaseWindow({
      parent: this.parent,
      show: false,
      width: 280,
      height: 400,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      hasShadow: true,
      roundedCorners: true,
      title: 'Mozel',
      // The first press on the sheet is a press on what is under the pointer, not only the one that makes the window key:
      // the sheet is shown without the keyboard, and a row or a button must answer at once.
      acceptFirstMouse: true,
      // The chrome window's glass behind it (setClear); where macOS draws none, the page paints the sidebar's ground.
      ...(process.platform === 'darwin' ? { visualEffectState: 'active' as const } : { transparent: true }),
      backgroundColor: '#00000000',
    });
    const win = this.made;
    win.excludedFromShownWindowsMenu = true;
    if (process.platform === 'darwin') win.setVibrancy(this.clear ? BEHIND_WINDOW : null);
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session: options.chromeSession, preload: options.preloadPath, arguments: options.bootArguments() }) });
    view.setBackgroundColor('#00000000');
    win.contentView.addChildView(view);
    this.madeView = view;
    const contents = view.webContents;
    contents.on('did-finish-load', () => (this.fieldFocused = false));
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    // Its renderer died: this sheet goes, and the next peek makes one anew.
    contents.on('render-process-gone', () =>
      setImmediate(() => {
        if (this.madeView !== view) return;
        const out = this.shown;
        this.destroy();
        if (out) this.onAway();
      }),
    );
    options.onMade(contents.id);
    void contents.loadURL(`${CHROME_ORIGIN}/sheet.html#${this.side}`);
    return win;
  }

  private get view(): WebContentsView {
    void this.win;
    return this.madeView!;
  }

  get webContents(): Electron.WebContents {
    return this.view.webContents;
  }

  /** The window `width` points wide against the window's edge on its side; its page at full width, its leading edge with the window's. */
  private frame(width: number): void {
    const rect = this.place();
    const at = sheetRectAt(rect, this.side, width);
    this.win.setBounds(at, false);
    // A left sheet's page moves with the window's moving (right) edge; a right sheet's stands at its moving (left) edge.
    this.view.setBounds({ x: this.side === 'left' ? at.width - rect.width : 0, y: 0, width: rect.width, height: rect.height });
  }

  /**
   * Whether the chrome window is clear (its glass on). The sheet's page reads it from the chrome page's root (`html.blur`)
   * and paints a solid ground when it is not; the window itself stays clear.
   */
  setClear(on: boolean): void {
    this.clear = on;
    if (this.isMade() && process.platform === 'darwin') this.win.setVibrancy(on ? BEHIND_WINDOW : null);
  }

  isShown(): boolean {
    return this.shown;
  }

  hasKeyboard(): boolean {
    return this.shown && this.isMade() && this.win.isFocused();
  }

  private place(): Rectangle {
    return sheetRect(this.parent.getContentBounds(), this.side, this.width);
  }

  /**
   * Brings the sheet out at the sidebar's width; `instant` without the slide (a key, or less motion); `stays` until the
   * pointer has been on it, wherever that is now.
   */
  show(width: number, instant: boolean, stays = false): void {
    if (this.win.isDestroyed() || this.parent.isDestroyed()) return;
    this.width = width;
    this.staying = stays;
    const rect = this.place();
    const visible = this.win.isVisible();
    this.shown = true;
    this.arriving = Date.now() + (instant ? 0 : ARRIVING_MS);
    this.awayReads = 0;
    this.webContents.send('sheet:shown', { shown: true });
    if (instant || process.platform !== 'darwin') {
      this.stopAnimation();
      this.frame(rect.width);
      this.win.setOpacity(1);
      if (!visible) this.win.showInactive();
    } else {
      // From the window's edge, or from where a fade under way has brought it (back to full).
      if (!visible) {
        this.win.setOpacity(1);
        this.frame(1);
        this.win.showInactive();
      }
      const fromWidth = this.win.getBounds().width;
      const fromOpacity = this.win.getOpacity();
      this.animate(
        PEEK_IN_MS,
        (p) => {
          // To the width the sidebar has now (it may change while the sheet comes).
          this.frame(fromWidth + (this.place().width - fromWidth) * p);
          this.win.setOpacity(fromOpacity + (1 - fromOpacity) * p);
        },
        () => undefined,
      );
    }
    this.watchPointer();
  }

  /** Folds the sheet back into the window's edge; `instant` hides it at once. */
  hide(instant = false): void {
    if (!this.shown) return;
    this.shown = false;
    this.holds.clear();
    this.stopWatching();
    if (!this.isMade()) return;
    const hadKeyboard = !this.win.isDestroyed() && this.win.isFocused();
    const done = (): void => {
      if (this.win.isDestroyed()) return;
      this.win.hide();
      this.win.setOpacity(1);
      this.webContents.send('sheet:shown', { shown: false });
      // The keyboard goes back to the chrome window; macOS would leave it nowhere.
      if (hadKeyboard && !this.parent.isDestroyed() && this.parent.isVisible()) {
        this.parent.focus();
        this.handBack();
      }
    };
    if (this.win.isDestroyed()) return;
    if (instant || process.platform !== 'darwin' || !this.win.isVisible()) {
      this.stopAnimation();
      done();
      return;
    }
    // Faded out where it stands (see the top of this file).
    const fromOpacity = this.win.getOpacity();
    this.animate(PEEK_OUT_MS, (p) => this.win.setOpacity(fromOpacity * (1 - p)), done);
  }

  /**
   * Runs `apply` with the progress (0 to 1, on `--ease-out`) of `ms`, a step at a time, then `done`. A new animation (or
   * a show or hide without one) takes over from where the window is, and the one it replaces never runs its `done`.
   */
  private animate(ms: number, apply: (progress: number) => void, done: () => void): void {
    this.stopAnimation();
    const start = Date.now();
    const step = (): void => {
      this.slideTimer = null;
      if (this.win.isDestroyed() || this.parent.isDestroyed()) return;
      const t = ms > 0 ? Math.min(1, (Date.now() - start) / ms) : 1;
      apply(easeOut(t));
      if (t < 1) this.slideTimer = setTimeout(step, STEP_MS);
      else done();
    };
    step();
  }

  private stopAnimation(): void {
    if (this.slideTimer) clearTimeout(this.slideTimer);
    this.slideTimer = null;
  }

  /** The chrome window was moved or resized by the app (not the user): the sheet follows. */
  follow(): void {
    if (this.shown && this.isMade() && !this.parent.isDestroyed() && !this.slideTimer) this.frame(this.width);
  }

  /** Something else in the window was pressed: a sheet that only stayed because it was asked for goes. */
  pressedBeside(): void {
    if (!this.shown || !this.staying) return;
    this.staying = false;
    this.onAway();
  }

  hold(reason: string, on: boolean): void {
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.awayReads = 0;
  }

  /**
   * A field of the sheet's page took the page's focus or lost it. Typing in it holds the sheet out (`readPointer`); a
   * field the page focuses while the sheet is out and its window is not the key window (a rename begun from a menu)
   * brings the keyboard to the window.
   */
  field(focused: boolean): void {
    this.fieldFocused = focused;
    this.awayReads = 0;
    if (focused && this.shown && this.isMade() && !this.win.isFocused()) {
      this.win.focus();
      this.webContents.focus();
    }
  }

  /**
   * Options for a menu opened from the sheet's page: it stands on the sheet's window (the page's points are the sheet's)
   * and holds the sheet out until it closes, the pointer on the menu being past the sheet's edge.
   */
  menuOptions(): { window: BaseWindow; callback: () => void } {
    const reason = `menu-${++this.menus}`;
    this.hold(reason, true);
    const cap = setTimeout(() => this.hold(reason, false), MENU_HOLD_MS);
    return {
      window: this.win,
      callback: () => {
        clearTimeout(cap);
        this.hold(reason, false);
      },
    };
  }

  private watchPointer(): void {
    if (this.pointerTimer) return;
    this.pointerTimer = setInterval(() => this.readPointer(), POINTER_MS);
  }

  /** Lets the pointer through the sheet to the chrome window beneath, or not. */
  private pass(on: boolean): void {
    if (on === this.passing || !this.isMade()) return;
    this.passing = on;
    this.win.setIgnoreMouseEvents(on);
  }

  private stopWatching(): void {
    this.pass(false);
    if (this.pointerTimer) clearInterval(this.pointerTimer);
    this.pointerTimer = null;
  }

  private readPointer(): void {
    if (!this.shown || !this.isMade() || this.parent.isDestroyed()) return this.stopWatching();
    const at = screen.getCursorScreenPoint();
    // On the chrome window's edge the sheet covers, the window is resized, not the sheet pressed: the sheet lets the
    // pointer through to the window (a resize folds the sheet: the window's `will-resize`).
    this.pass(onCoveredEdge(at, this.parent.getBounds(), this.side, this.win.getBounds().width));
    if (Date.now() < this.arriving || this.holds.size > 0 || (this.fieldFocused && this.win.isFocused())) {
      this.awayReads = 0;
      return;
    }
    const content = this.parent.getContentBounds();
    if (pointerWithSheet(at, this.place(), content, this.side)) {
      this.awayReads = 0;
      this.staying = false;
      return;
    }
    if (this.staying) return;
    this.awayReads += 1;
    if (this.awayReads >= AWAY_READS) {
      this.awayReads = 0;
      this.onAway();
    }
  }

  destroy(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.shown = false;
    this.holds.clear();
    this.stopWatching();
    this.stopAnimation();
    const [win, view] = [this.made, this.madeView];
    this.made = null;
    this.madeView = null;
    // A view's page is not closed with its window.
    if (view && !view.webContents.isDestroyed()) {
      this.options.onGone(view.webContents.id);
      view.webContents.close();
    }
    if (win && !win.isDestroyed()) win.destroy();
  }
}
