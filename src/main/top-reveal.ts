// Focus mode, per window: while it is on, main reads the system's pointer and tells the chrome page when the window's
// top row should come back (the pointer at the window's top edge) and when it should go (the pointer left it). As for
// the sidebars' sheets (main/sheet-window.ts), main alone decides: the chrome page sees the pointer only over its own
// parts, never over a page. A menu opened from the row, the palette, or a reason the chrome page names hold it out.

import { screen, type BrowserWindow } from 'electron';
import { atTopEdge, withTopRow } from '../shared/top-reveal.ts';

/** How often the pointer is read while focus mode is on. */
const READ_MS = 40;
/** Reads at the edge before the row comes (about 80 ms: a pointer passing the top on its way elsewhere does not bring it). */
const NEAR_READS = 2;
/** Reads away from the row before it goes. */
const AWAY_READS = 2;
/** A menu whose close is never heard holds the row no longer than this. */
const MENU_HOLD_MS = 60_000;

export class TopReveal {
  private on = false;
  private out = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private near = 0;
  private away = 0;
  private menus = 0;
  private readonly holds = new Set<string>();
  private readonly win: BrowserWindow;
  private readonly send: (out: boolean) => void;
  private readonly busy: () => boolean;

  /** `send(out)`: the row comes (true) or goes. `busy()`: something of the window's own is up over the row (the palette). */
  constructor(win: BrowserWindow, send: (out: boolean) => void, busy: () => boolean) {
    this.win = win;
    this.send = send;
    this.busy = busy;
    win.once('closed', () => this.stop());
  }

  /** Focus mode on or off for this window. Off, the row is the window's again (the chrome page lays it out). */
  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.out = false;
    this.near = 0;
    this.away = 0;
    this.holds.clear();
    if (on) this.timer ??= setInterval(() => this.read(), READ_MS);
    else this.stop();
  }

  /**
   * The chrome page holds the row out for a reason of its own (the find bar in it is open), or lets it go. Held while
   * away, the row comes.
   */
  hold(reason: string, on: boolean): void {
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.away = 0;
    if (on && this.on && !this.out && !reason.startsWith('menu-')) {
      this.out = true;
      this.send(true);
    }
  }

  /** Options for a native menu of this window: it holds the row out until it closes (the menu lies below the row). */
  menuCallback(): () => void {
    const reason = `menu-${++this.menus}`;
    this.hold(reason, true);
    const cap = setTimeout(() => this.hold(reason, false), MENU_HOLD_MS);
    return () => {
      clearTimeout(cap);
      this.hold(reason, false);
    };
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private read(): void {
    if (!this.on || this.win.isDestroyed()) return this.stop();
    if (!this.win.isVisible() || this.win.isMinimized()) return;
    const at = screen.getCursorScreenPoint();
    const content = this.win.getContentBounds();
    if (!this.out) {
      this.near = atTopEdge(at, content) ? this.near + 1 : 0;
      if (this.near < NEAR_READS) return;
      this.near = 0;
      this.out = true;
      this.send(true);
      return;
    }
    if (this.holds.size > 0 || this.busy() || withTopRow(at, content)) {
      this.away = 0;
      return;
    }
    this.away += 1;
    if (this.away < AWAY_READS) return;
    this.away = 0;
    this.out = false;
    this.send(false);
  }
}
