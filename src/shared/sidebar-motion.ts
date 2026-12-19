// How the sidebar moves between shapes. Pure: no DOM.
//
// Three shapes: pinned (the sidebar has its column, the stage beside it), hidden (the stage takes
// the window's width), and peeking (the hidden layout with the sidebar over the stage as a glass
// sheet; the stage keeps its box and nothing is laid out again). The stage's top is the same in all
// three: only the edge on the sidebar's side moves, and only between pinned and hidden.
//
// Pointer changes animate; a key (or a menu command) changes the shape at once. With Reduce Motion
// nothing travels: what comes in fades in, what goes disappears.

export type SidebarShape = 'pinned' | 'hidden' | 'peeking';

interface SidebarMotion {
  /** The sidebar's own motion: sliding in or out from its edge (pin, hide), a peek (a short slide with a fade), a fade (Reduce Motion), or none. */
  readonly side: 'in' | 'out' | 'peek-in' | 'peek-out' | 'fade' | 'none';
  /** The whole content sliding aside (a peek) or back; never when the layout itself changes. */
  readonly slide: 'in' | 'out' | 'none';
  /** The stage animates from its old box to its new one, its panes resizing on the way (pinned to or from hidden). */
  readonly glide: boolean;
  /** Duration in ms (0: instant). */
  readonly ms: number;
}

/** In 260 ms, out 220, on the sheet's curve. At 320 ms the curve reaches 90 % in 118 ms and creeps for 200 more; at 260 ms it lands 60 ms sooner. */
export const SIDEBAR_IN_MS = 260;
export const SIDEBAR_OUT_MS = 220;
/**
 * A peek's sheet: in 160 ms, its window widening from the window's edge, and out in 120 ms, fading where it stands; on
 * `--ease-out` (main/sheet-window.ts). It moves over a stage that stays still, so nothing has to keep pace. Wanted tens
 * of times a day: quick (the user found macOS's own slide, about 310 ms in and 630 ms out, slow).
 */
export const PEEK_IN_MS = 160;
export const PEEK_OUT_MS = 120;
/** Reduce Motion fade-in duration. */
export const SIDEBAR_FADE_MS = 120;
/** `--ease-sheet` in tokens.css. */
export const SIDEBAR_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** A CSS `cubic-bezier()` timing function: the progress (0 to 1) at a moment (0 to 1) of the time. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const along = (a: number, b: number, s: number): number => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // The curve's parameter where its time is `t` (time rises with it for x1 and x2 within 0 to 1).
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 32; i += 1) {
      const mid = (lo + hi) / 2;
      if (along(x1, x2, mid) < t) lo = mid;
      else hi = mid;
    }
    return along(y1, y2, (lo + hi) / 2);
  };
}

/** `--ease-out` in tokens.css: entering, leaving and settling. */
export const easeOut = cubicBezier(0.23, 1, 0.32, 1);

const NONE: SidebarMotion = { side: 'none', slide: 'none', glide: false, ms: 0 };

/** The shape the store's two flags describe. */
export function sidebarShape(visible: boolean, peek: boolean): SidebarShape {
  if (!visible) return 'hidden';
  return peek ? 'peeking' : 'pinned';
}

/** The motion from one shape to the next. */
export function sidebarMotion(from: SidebarShape, to: SidebarShape, options: { instant: boolean; reduced: boolean }): SidebarMotion {
  if (from === to || options.instant) return NONE;
  const comes = from === 'hidden';
  if (options.reduced) return comes ? { side: 'fade', slide: 'none', glide: false, ms: SIDEBAR_FADE_MS } : NONE;
  // A peek lays nothing out: the sheet moves over the stage.
  if (from === 'hidden' && to === 'peeking') return { side: 'peek-in', slide: 'none', glide: false, ms: PEEK_IN_MS };
  if (from === 'peeking' && to === 'hidden') return { side: 'peek-out', slide: 'none', glide: false, ms: PEEK_OUT_MS };
  // Pinned from a peek: the sheet is already in place; the stage's edge slides out from under it.
  if (from === 'peeking' && to === 'pinned') return { side: 'none', slide: 'none', glide: true, ms: SIDEBAR_IN_MS };
  if (from === 'pinned' && to === 'hidden') return { side: 'out', slide: 'none', glide: true, ms: SIDEBAR_OUT_MS };
  if (from === 'hidden' && to === 'pinned') return { side: 'in', slide: 'none', glide: true, ms: SIDEBAR_IN_MS };
  // Pinned to a peek does not happen (a peek starts from hidden); instant if it ever does.
  return NONE;
}
