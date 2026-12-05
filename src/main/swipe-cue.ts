// The cue of a page swipe: a thin chevron at the edge of the page the fingers move over, drawn in a small
// transparent view of its own, since native views paint over the chrome page.
//
// The view is Mozel's own page (mozel://app/swipe-cue.html) without a preload: it has no bridge and sends
// nothing. Main draws it by running one call in it (`executeJavaScript`, which its CSP does not stop).
// It is made at the first swipe, loaded before it is put into a window, and kept, hidden, after: a view that
// loads inside a window takes the keyboard from the page that has it (just after `loadURL`); one loaded
// outside a window and added after takes nothing, and neither does moving it between windows.
//
// It stands right above the page it is about, inside that page's box (shared/page-swipe.ts, `cueBox`): the
// other panes of a split never see it, and a video in its own window is another window. A view takes the
// pointer's events in its box, so it is never placed under the pointer, and it goes at once when the pointer
// reaches it or it is ever given the keyboard (which then goes back to the page).

import { screen, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import { cueBox, type CueMessage, type CueSide, type SwipeCue } from '../shared/page-swipe.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import type { CueSink } from './swipe-run.ts';

/** Its step up is seen this long (ms) before it goes: quick, nothing that lingers. */
const ARMED_HOLD_MS = 90;
/** How long the cue's exits last before the view is hidden (ms; the page's own last 120 at most). */
const EXIT_MS = 160;
/** A hide waits for the page to have drawn nothing this long at most (ms): a window out of sight draws no frames. */
const RESET_WAIT_MS = 120;

export interface CueTarget {
  win: BrowserWindow;
  page: WebContentsView;
}

export interface SwipeCueDeps {
  chromeSession: Session;
}

export class SwipeCueView {
  private readonly deps: SwipeCueDeps;
  private view: WebContentsView | null = null;
  private loaded = false;
  /** The window the view stands in. */
  private host: BrowserWindow | null = null;
  private readonly watched = new WeakSet<BrowserWindow>();
  /** The page (its webContents id) whose swipe the cue shows, and where it stands. */
  private owner: number | null = null;
  private target: CueTarget | null = null;
  private side: CueSide = 'back';
  /** The view is on screen. */
  private up = false;
  /** What to show once the page has loaded (the first swipe comes before it). */
  private waiting: CueMessage | null = null;
  private armedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Counts shows and hides: a hide that finishes after a later show leaves the view up. */
  private turn = 0;

  constructor(deps: SwipeCueDeps) {
    this.deps = deps;
  }

  /** What one page's swipe tells the cue. Whatever comes from a page that no longer owns it is not heard. */
  sinkFor(owner: number, target: () => CueTarget | null): CueSink {
    return {
      track: (cue, fresh) => this.track(owner, target(), cue, fresh),
      armed: (side) => {
        if (this.owner === owner) this.armed(side);
      },
      went: () => {
        if (this.owner === owner) this.went();
      },
      fall: () => {
        if (this.owner === owner) this.fall();
      },
    };
  }

  /** The page the cue is about left the screen (another tab, a panel over the pages): the cue goes with it. */
  leave(owner: number): void {
    if (this.owner === owner) this.hideNow();
  }

  /** The cue's own page, once it is made (tests look at it). */
  get contents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
  }

  destroy(): void {
    this.clearTimer();
    const contents = this.contents;
    if (this.view && this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(this.view);
    this.view = null;
    this.host = null;
    this.up = false;
    if (contents) contents.close();
  }

  private track(owner: number, target: CueTarget | null, cue: SwipeCue, fresh: boolean): void {
    if (!target || target.win.isDestroyed() || target.page.webContents.isDestroyed() || !target.page.getVisible()) {
      if (this.owner === owner) this.hideNow();
      return;
    }
    const again = fresh || this.owner !== owner || this.side !== cue.side;
    if (again) {
      const content = target.win.getContentBounds();
      const at = screen.getCursorScreenPoint();
      const box = cueBox(target.page.getBounds(), cue.side, { x: at.x - content.x, y: at.y - content.y });
      if (!box) {
        if (this.owner !== null) this.hideNow();
        return;
      }
      this.owner = owner;
      this.target = target;
      this.side = cue.side;
      this.ensure().setBounds(box);
    }
    this.clearTimer();
    this.show({ state: 'track', side: cue.side, progress: cue.progress, blocked: cue.blocked, fresh: again });
  }

  private armed(side: CueSide): void {
    this.clearTimer();
    this.armedAt = Date.now();
    this.show({ state: 'armed', side });
  }

  private went(): void {
    if (!this.up) {
      this.forget();
      return;
    }
    this.clearTimer();
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.send({ state: 'went' });
        this.hideLater();
      },
      Math.max(0, ARMED_HOLD_MS - (Date.now() - this.armedAt)),
    );
  }

  private fall(): void {
    if (!this.up) {
      this.forget();
      return;
    }
    this.clearTimer();
    void this.send({ state: 'fall' });
    this.hideLater();
  }

  /** Puts the message on screen: at once once the page has loaded, else when it has. */
  private show(message: CueMessage): void {
    const view = this.ensure();
    if (!this.loaded || !this.target) {
      this.waiting = message;
      return;
    }
    this.waiting = null;
    this.turn += 1;
    this.attach(view, this.target);
    void this.send(message);
    if (!this.up) {
      this.up = true;
      view.setVisible(true);
    }
  }

  private hideLater(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.hideNow();
    }, EXIT_MS);
  }

  /** Hidden at once. The page draws nothing first, so that the next show does not begin with the old picture. */
  private hideNow(): void {
    this.clearTimer();
    const view = this.view;
    const wasUp = this.up;
    this.forget();
    if (!view || !wasUp) return;
    const turn = (this.turn += 1);
    const drawn = this.send({ state: 'reset' });
    const late = new Promise((resolve) => setTimeout(resolve, RESET_WAIT_MS));
    void Promise.race([drawn, late]).then(() => {
      if (turn !== this.turn || this.view !== view) return;
      this.up = false;
      view.setVisible(false);
    });
  }

  private forget(): void {
    this.owner = null;
    this.target = null;
    this.waiting = null;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private send(message: CueMessage): Promise<unknown> {
    const contents = this.contents;
    if (!contents || !this.loaded) return Promise.resolve();
    return contents.executeJavaScript(`globalThis.__swipeCue?.(${JSON.stringify(message)})`).catch(() => undefined);
  }

  /** Right above the page it is about: below a question's card or the palette, which stand above every page. */
  private attach(view: WebContentsView, target: CueTarget): void {
    if (this.host !== target.win) {
      if (this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(view);
      this.host = target.win;
      this.up = false;
      if (!this.watched.has(target.win)) {
        this.watched.add(target.win);
        target.win.once('closed', () => {
          if (this.host !== target.win) return;
          this.host = null;
          this.up = false;
          this.forget();
        });
      }
    }
    const children = target.win.contentView.children;
    const pageAt = children.indexOf(target.page);
    if (pageAt < 0 || children[pageAt + 1] === view) return;
    if (children.includes(view)) target.win.contentView.removeChildView(view);
    target.win.contentView.addChildView(view, target.win.contentView.children.indexOf(target.page) + 1);
  }

  private ensure(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.deps.chromeSession }) });
    this.view = view;
    this.loaded = false;
    this.host = null;
    this.up = false;
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const contents = view.webContents;
    // A page of Mozel's own like the others: it never navigates and opens nothing.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    // Never the keyboard: whatever gives it to the cue (a press on it) gives it back to the page.
    contents.on('focus', () => {
      const page = this.target?.page.webContents;
      this.hideNow();
      if (page && !page.isDestroyed()) page.focus();
    });
    // Never the pointer: it is placed where the pointer is not, and goes the moment the pointer comes.
    contents.on('input-event', (_event, input) => {
      if (/^(mouse|gesture|contextMenu|pointer|touch)/.test(input.type ?? '')) this.hideNow();
    });
    // A page that died is made again at the next swipe (loaded outside the window, as at first).
    contents.on('render-process-gone', () => {
      if (this.view !== view) return;
      this.destroy();
    });
    void contents
      .loadURL(`${CHROME_ORIGIN}/swipe-cue.html`)
      .then(() => {
        if (this.view !== view) return;
        this.loaded = true;
        const waiting = this.waiting;
        if (waiting && this.target) this.show(waiting);
      })
      .catch(() => undefined);
    return view;
  }
}
