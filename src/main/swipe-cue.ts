// The page-swipe cue: a thin chevron at the edge of the page, drawn in a small transparent view because native
// views paint over the chrome page.
//
// The view loads mozel://app/swipe-cue.html with no preload, so it has no bridge and sends nothing. Main draws it
// with `executeJavaScript`, which its CSP allows. It is created at the first swipe, loaded before it is added to a
// window, and kept hidden afterwards: a view that loads inside a window takes the keyboard from the focused page
// right after `loadURL`, while one loaded outside and added later does not.
//
// It sits right above its page, inside that page's box (`cueBox`), so other panes of a split never see it. A view
// receives pointer events in its box, so it is never placed under the pointer, and it hides at once when the
// pointer reaches it or it receives focus (focus then returns to the page).

import { screen, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import { cueBox, type CueMessage, type CueSide, type SwipeCue } from '../shared/page-swipe.ts';
import { CHROME_ORIGIN } from './protocol.ts';
import { secureWebPreferences } from './security.ts';
import type { CueSink } from './swipe-run.ts';

/** How long the armed state shows before the cue hides (ms). */
const ARMED_HOLD_MS = 90;
/** How long the exit animation runs before the view is hidden (ms). */
const EXIT_MS = 160;
/** The longest a hide waits for the page to clear its drawing (ms). A window out of sight draws no frames. */
const RESET_WAIT_MS = 120;

export interface CueTarget {
  win: BrowserWindow;
  page: WebContentsView;
}

interface SwipeCueDeps {
  chromeSession: Session;
}

export class SwipeCueView {
  private readonly deps: SwipeCueDeps;
  private view: WebContentsView | null = null;
  private loaded = false;
  private host: BrowserWindow | null = null;
  private readonly watched = new WeakSet<BrowserWindow>();
  /** The page (webContents id) whose swipe the cue shows, and where it sits. */
  private owner: number | null = null;
  private target: CueTarget | null = null;
  private side: CueSide = 'back';
  private up = false;
  /** The message to show once the page has loaded (the first swipe arrives before that). */
  private waiting: CueMessage | null = null;
  private armedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Counts shows and hides, so a hide that finishes after a later show leaves the view up. */
  private turn = 0;

  constructor(deps: SwipeCueDeps) {
    this.deps = deps;
  }

  /** The sink for one page's swipes. Messages from a page that no longer owns the cue are ignored. */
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

  /** The cue's page left the screen (another tab, a panel over the pages), so the cue hides. */
  leave(owner: number): void {
    if (this.owner === owner) this.hideNow();
  }

  /** The cue's webContents once created (read by tests). */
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

  /** Shows the message now if the page has loaded, else when it does. */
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

  /** Hides at once. The page clears its drawing first so the next show does not start with the old frame. */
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

  /** Places the view right above its page, below a question's card or the palette. */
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
    // The cue page never navigates and opens nothing.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => details.preventDefault());
    contents.on('will-redirect', (details) => details.preventDefault());
    // The cue never keeps focus: if it receives it (a click), focus goes back to the page.
    contents.on('focus', () => {
      const page = this.target?.page.webContents;
      this.hideNow();
      if (page && !page.isDestroyed()) page.focus();
    });
    // The cue never takes pointer input: it hides as soon as the pointer reaches it.
    contents.on('input-event', (_event, input) => {
      if (/^(mouse|gesture|contextMenu|pointer|touch)/.test(input.type ?? '')) this.hideNow();
    });
    // A crashed cue page is recreated at the next swipe, loaded outside the window as at first.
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
