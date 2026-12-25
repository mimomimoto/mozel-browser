// Watches the pointer over a view for the window's edge (shared/edge-reach.ts): resting in the band beside an edge, or
// flung past the view's edge, means that side's sidebar, as the chrome page's own edge strip does, which a view covers.
// Never while a button is held (dragging a selection).

import { screen, type BrowserWindow, type MouseInputEvent, type Rectangle } from 'electron';
import { bandOf, cursorAtEdge, EDGE_DWELL_MS, EDGE_FLING_MS, flungAt, type EdgeMove, type EdgeSide } from '../shared/edge-reach.ts';

interface EdgeWatchDeps {
  /** The view's window and its box in it; null while it stands in none. Asked at every move: it must be cheap. */
  where: () => { win: BrowserWindow; box: Rectangle } | null;
  /** The pointer meant this edge. */
  reached: (side: EdgeSide) => void;
}

export class EdgeWatch {
  private readonly deps: EdgeWatchDeps;
  private moves: EdgeMove[] = [];
  private held = false;
  private dwell: NodeJS.Timeout | null = null;
  private dwellSide: EdgeSide | null = null;

  constructor(deps: EdgeWatchDeps) {
    this.deps = deps;
  }

  /** What `before-mouse-event` says of the view. */
  mouse(mouse: MouseInputEvent): void {
    const at = this.deps.where();
    // A view outside the window (a picture fills its pane) is not under the pointer.
    if (!at || at.win.isDestroyed() || at.box.x + at.box.width <= 0) return;
    if (mouse.type === 'mouseDown') {
      this.held = true;
      this.moves = [];
      return this.stop();
    }
    if (mouse.type === 'mouseUp') {
      this.held = false;
      return;
    }
    const { width } = at.win.getContentBounds();
    if (mouse.type === 'mouseMove') this.moved(at.win, at.box.x + mouse.x, width, (mouse.modifiers ?? []).some((one) => /buttondown$/i.test(one)));
    else if (mouse.type === 'mouseLeave') this.left(at.win, width);
  }

  dispose(): void {
    this.stop();
  }

  private stop(): void {
    if (this.dwell) clearTimeout(this.dwell);
    this.dwell = null;
    this.dwellSide = null;
  }

  private moved(win: BrowserWindow, x: number, width: number, held: boolean): void {
    if (this.held || held) {
      this.moves = [];
      return this.stop();
    }
    const now = Date.now();
    this.moves.push({ t: now, x });
    while (this.moves.length > 2 && now - this.moves[0]!.t > EDGE_FLING_MS * 2) this.moves.shift();
    const side = bandOf(x, width);
    if (side === null) return this.stop();
    if (this.dwellSide === side) return;
    this.stop();
    this.dwellSide = side;
    this.dwell = setTimeout(() => {
      this.dwell = null;
      this.dwellSide = null;
      const last = this.moves.at(-1);
      if (!this.held && last && bandOf(last.x, width) === side && !win.isDestroyed()) this.deps.reached(side);
    }, EDGE_DWELL_MS);
  }

  /**
   * Flung past the view: the pointer's current position (the gap beside the stage, or past a display edge) tells whether
   * it reached the edge. Looked at again while it may still be moving.
   */
  private left(win: BrowserWindow, width: number): void {
    this.stop();
    const moves = this.moves;
    this.moves = [];
    const last = moves.at(-1);
    if (this.held || !last || Date.now() - last.t > EDGE_FLING_MS) return;
    const toward = flungAt(moves, width);
    if (toward === null) return;
    const look = (tries: number): void => {
      if (win.isDestroyed()) return;
      const content = win.getContentBounds();
      const display = screen.getDisplayMatching(content).bounds;
      const at = screen.getCursorScreenPoint();
      const inRows = at.y >= content.y && at.y <= content.y + content.height;
      const side = inRows ? cursorAtEdge(at.x - content.x, content.width, { left: content.x <= display.x, right: content.x + content.width >= display.x + display.width }) : null;
      if (side === toward) this.deps.reached(side);
      else if (tries > 0) setTimeout(() => look(tries - 1), 40);
    };
    look(2);
  }
}
