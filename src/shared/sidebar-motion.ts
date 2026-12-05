// How the sidebar goes from one shape to another. Pure: no DOM.
//
// Three shapes: pinned (the sidebar has its column and the stage stands beside it), hidden (nothing at the side; the
// stage takes the window's width), and peeking (the hidden layout, the sidebar over the stage as a sheet of glass: the
// stage keeps its box and nothing in it is resized or laid out again). The stage's top is the same
// in all three: only the edge on the sidebar's side moves, and only between pinned and hidden.
//
// Pointer changes travel; a key (or a menu command, which is a key's other face) changes the shape at once. Reduce
// Motion keeps no travel: what comes in fades in, what goes is gone.

export type SidebarShape = 'pinned' | 'hidden' | 'peeking';

export interface SidebarMotion {
  /**
   * The sidebar's own way: sliding in or out from its edge (pinning, hiding), coming out over the stage as a sheet or
   * going again (a peek: a short slide with a fade), fading in (Reduce Motion), or none.
   */
  readonly side: 'in' | 'out' | 'peek-in' | 'peek-out' | 'fade' | 'none';
  /** The whole content sliding aside (a peek) or back; never when the layout itself changes. */
  readonly slide: 'in' | 'out' | 'none';
  /** The stage travels from the box it had to the one it gets, its panes changing size on the way (pinned ↔ not). */
  readonly glide: boolean;
  /** How long it takes, in ms (0: at once). */
  readonly ms: number;
}

/**
 * In 260 ms, out 220, on the sheet's curve: brisk, not halting. Over 320 ms the curve reaches nine tenths of the way
 * in 118 ms and creeps for 200 more; over 260 ms it lands 60 ms sooner.
 */
export const SIDEBAR_IN_MS = 260;
export const SIDEBAR_OUT_MS = 220;
/**
 * A peek's sheet: in 200 ms, out 160, on `--ease-out`, a short, quick slide with a fade. It comes out over the stage,
 * which does not move, so nothing has to keep pace with it.
 */
export const PEEK_IN_MS = 200;
export const PEEK_OUT_MS = 160;
/** Reduce Motion: what comes in fades, this short. */
export const SIDEBAR_FADE_MS = 120;
/** `--ease-sheet` in tokens.css. */
export const SIDEBAR_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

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
  // A peek lays nothing out anew: the sheet comes out over the stage and goes again.
  if (from === 'hidden' && to === 'peeking') return { side: 'peek-in', slide: 'none', glide: false, ms: PEEK_IN_MS };
  if (from === 'peeking' && to === 'hidden') return { side: 'peek-out', slide: 'none', glide: false, ms: PEEK_OUT_MS };
  // Pinned from a peek: the sheet is where the sidebar will stay; the stage's edge glides out from under it.
  if (from === 'peeking' && to === 'pinned') return { side: 'none', slide: 'none', glide: true, ms: SIDEBAR_IN_MS };
  if (from === 'pinned' && to === 'hidden') return { side: 'out', slide: 'none', glide: true, ms: SIDEBAR_OUT_MS };
  if (from === 'hidden' && to === 'pinned') return { side: 'in', slide: 'none', glide: true, ms: SIDEBAR_IN_MS };
  // Pinned to a peek does not happen (a peek starts from hidden); at once if it ever does.
  return NONE;
}
