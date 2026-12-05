// When the pointer means the window's edge, so that a hidden sidebar comes out. The chrome page sees the pointer only
// over its own 6 pt strip at each edge, never over a page (a native view), and a pointer flung at the edge may cross
// the 8 pt beside the stage between two of its moves, or go on past the window onto the next display. Main sees the
// pointer over the pages (`before-mouse-event`); these rules say what it means there. Pure, in window points.

export type EdgeSide = 'left' | 'right';

/** Between the window's edge and the stage when a sidebar is away (`.app.sidebar-hidden .content { padding: 8px }`). */
export const EDGE_GAP = 8;
/** From the window's edge, the band in which the pointer resting a moment brings the sheet: the gap and 6 pt of the page. */
export const EDGE_BAND = 14;
/** How long the pointer rests in the band, over a page, before the sheet comes (no button held). */
export const EDGE_DWELL_MS = 90;
/** A pointer flung at the edge: at least this fast towards it (points per millisecond, over its last moves)… */
export const EDGE_FLING_SPEED = 1;
/** …and at most this far from it at the last move the page saw. */
export const EDGE_FLING_REACH = 96;
/** The moves a speed is read from. */
export const EDGE_FLING_MS = 80;

/** A move of the pointer over a page: when (ms) and where across the window (points from its left edge). */
export interface EdgeMove {
  t: number;
  x: number;
}

/** The edge whose band `x` stands in, in a window `width` wide; null in between. */
export function bandOf(x: number, width: number): EdgeSide | null {
  if (x <= EDGE_BAND) return 'left';
  if (x >= width - EDGE_BAND) return 'right';
  return null;
}

/**
 * The edge the pointer was flung at, from its last moves (oldest first): within reach of it at the last one, and going
 * towards it at least `EDGE_FLING_SPEED` over the moves of the last `EDGE_FLING_MS`. Null when it was not.
 */
export function flungAt(moves: readonly EdgeMove[], width: number): EdgeSide | null {
  const last = moves.at(-1);
  if (!last) return null;
  const from = moves.find((one) => last.t - one.t <= EDGE_FLING_MS) ?? last;
  const ms = last.t - from.t;
  if (ms <= 0) return null;
  const speed = (last.x - from.x) / ms;
  if (last.x <= EDGE_FLING_REACH && speed <= -EDGE_FLING_SPEED) return 'left';
  if (last.x >= width - EDGE_FLING_REACH && speed >= EDGE_FLING_SPEED) return 'right';
  return null;
}

/**
 * Where the pointer really is (`x` across the window, which may lie past either edge), said as an edge: in the gap beside
 * the stage, or past the window's edge where that edge is the display's own (full screen, or a window against it: the
 * pointer went on to the next display). Past an edge with the desktop beyond it, it simply left the window.
 */
export function cursorAtEdge(x: number, width: number, screenEdge: { left: boolean; right: boolean }): EdgeSide | null {
  if (x <= EDGE_GAP && (x >= 0 || screenEdge.left)) return 'left';
  if (x >= width - EDGE_GAP && (x <= width || screenEdge.right)) return 'right';
  return null;
}
