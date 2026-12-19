// A two-finger sideways swipe over a page goes back or forward, with a chevron at the page's edge
// while it happens.
//
// The main process learns only that a wheel event reached a page: Electron's `input-event` gives
// the event type and modifiers, no distances (measured). Whether a swipe is the page's own (a wide
// table that scrolls sideways, a map that takes the wheel) is known only inside the page. So a small
// script runs in every page, in an isolated world the page's scripts cannot reach. It classifies
// each run of wheel events and keeps the answer until asked; the main process asks shortly after
// each wheel event while the run is undecided.
//
// The script cannot send anything. It answers with six numbers (`readSwipeLook`): the direction of
// a swipe that leaves the page (-1 back: the fingers went right; 1 forward; 0 none), the distance
// sideways and vertically, which ways something under the pointer can still scroll, whether the
// page took the wheel, and whether the run is decided.

/** Sideways distance (px), how many times larger than the vertical distance, and the pause (ms) that ends a run. */
export const PAGE_SWIPE = { distance: 110, dominance: 2.5, pause: 180 } as const;

/** The isolated world the script runs in (0 is the page's world). */
export const PAGE_SWIPE_WORLD = 7168;

/**
 * Delay (ms) before asking the script after a wheel event, repeated while the run is undecided: two
 * frames, so the cue follows the fingers. One ask costs about 0.1 ms round trip (measured). A decided
 * run is not asked again; a vertical scroll is decided after 55 px.
 */
export const PAGE_SWIPE_ASK_MS = 32;

/** Sideways distance (px) from which the cue shows, so the drift of a vertical scroll shows nothing. */
export const PAGE_SWIPE_CUE_FROM = 16;

/**
 * Installed once per document. A run of wheel events starts after a pause; at its first event the
 * script notes whether anything under the pointer can still scroll sideways. One run gives at most one
 * answer, however long momentum lasts, and an unasked answer is dropped when the next run starts (the
 * tail of a swipe that reaches the next page is a run of its own there). A page that calls
 * preventDefault on a wheel event has taken the wheel: this is read after every listener has run,
 * since the page's own may come later. Synthetic wheel events and pinches (Control held) are ignored.
 */
export const PAGE_SWIPE_SCRIPT = `(() => {
  if (globalThis.__mozelSwipe) return;
  const DISTANCE = ${PAGE_SWIPE.distance};
  const DOMINANCE = ${PAGE_SWIPE.dominance};
  const PAUSE = ${PAGE_SWIPE.pause};
  const run = { at: -1e9, x: 0, y: 0, left: false, right: false, refused: false, held: false, said: 0 };
  let pending = 0;
  const room = (event) => {
    let left = false;
    let right = false;
    for (const node of typeof event.composedPath === 'function' ? event.composedPath() : []) {
      if (!(node instanceof Element)) continue;
      const root = node === document.scrollingElement;
      if (!root && !/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowX)) continue;
      const most = node.scrollWidth - node.clientWidth;
      if (most <= 1) continue;
      const at = Math.abs(node.scrollLeft);
      if (at > 1) left = true;
      if (at < most - 1) right = true;
    }
    return { left, right };
  };
  addEventListener('wheel', (event) => {
    if (event.ctrlKey || !event.isTrusted) return;
    const now = performance.now();
    if (now - run.at > PAUSE) {
      Object.assign(run, room(event), { x: 0, y: 0, refused: false, held: false, said: 0 });
      pending = 0;
    }
    run.at = now;
    setTimeout(() => { if (event.defaultPrevented) run.refused = true; }, 0);
    if (run.said || run.held) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerWidth : 1;
    run.x += event.deltaX * unit;
    run.y += event.deltaY * unit;
    const across = Math.abs(run.x);
    const along = Math.abs(run.y);
    if (along >= DISTANCE / 2 && along > across) { run.said = 1; return; }
    if (across < DISTANCE || across < DOMINANCE * along) return;
    run.held = true;
    const way = run.x > 0 ? 1 : -1;
    setTimeout(() => {
      run.said = 2;
      if (!run.refused && !(way < 0 ? run.left : run.right)) pending = way;
    }, 0);
  }, { passive: true });
  const take = () => { const way = pending; pending = 0; return way; };
  globalThis.__mozelSwipe = take;
  globalThis.__mozelSwipeLook = () => [take(), Math.round(run.x), Math.round(run.y), (run.left ? 1 : 0) | (run.right ? 2 : 0), run.refused ? 1 : 0, run.said];
})()`;

/** Script the main process runs to ask for the state (read with `readSwipeLook`). A reported direction is cleared once told. */
export const PAGE_SWIPE_ASK = `typeof globalThis.__mozelSwipeLook === 'function' ? globalThis.__mozelSwipeLook() : null`;

export interface SwipeLook {
  /** A swipe that leaves the page: -1 back, 1 forward, 0 none yet. Reported once. */
  way: -1 | 0 | 1;
  /** Distance sideways (px; positive: the fingers went left, towards the next page) and vertically. */
  x: number;
  y: number;
  /** Something under the pointer can still scroll that way, so a swipe that way belongs to the page. */
  roomBack: boolean;
  roomForward: boolean;
  /** The page took the wheel for itself (a map, a drawing). */
  refused: boolean;
  /** 'open': undecided; 'along': a scroll up or down; 'across': decided sideways (gone, or the page's own). */
  phase: 'open' | 'along' | 'across';
}

const PHASES = ['open', 'along', 'across'] as const;
/** Larger than any real trackpad run: a value beyond it is not trusted. */
const MOST_PX = 1_000_000;

/** Validates the script's answer: anything but six numbers of the right kinds reads as nothing. */
export function readSwipeLook(value: unknown): SwipeLook | null {
  if (!Array.isArray(value) || value.length !== 6) return null;
  const [way, x, y, room, refused, said] = value as unknown[];
  if (way !== -1 && way !== 0 && way !== 1) return null;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MOST_PX || Math.abs(y) > MOST_PX) return null;
  if (room !== 0 && room !== 1 && room !== 2 && room !== 3) return null;
  if (refused !== 0 && refused !== 1) return null;
  if (said !== 0 && said !== 1 && said !== 2) return null;
  return { way, x, y, roomBack: (room & 1) !== 0, roomForward: (room & 2) !== 0, refused: refused === 1, phase: PHASES[said] };
}

export type CueSide = 'back' | 'forward';

/** Sent by the main process to the cue's page (main/swipe-cue.ts, renderer/swipe-cue.ts). */
export type CueMessage =
  | { state: 'track'; side: CueSide; progress: number; blocked: boolean; fresh: boolean }
  | { state: 'armed'; side: CueSide }
  | { state: 'went' }
  | { state: 'fall' }
  | { state: 'reset' };

export interface SwipeCue {
  side: CueSide;
  /** Progress of the fingers towards the threshold, 0 to 1. */
  progress: number;
  /** No page in that direction: the cue shows blocked and never arms. */
  blocked: boolean;
}

/**
 * The cue for a run, or null: none during a vertical scroll (or before enough sideways distance),
 * while something under the pointer can still scroll that way, or once the page took the wheel. A
 * direction with no page shows a blocked cue.
 */
export function cueFor(look: SwipeLook, history: { back: boolean; forward: boolean }): SwipeCue | null {
  if (look.refused || look.phase !== 'open') return null;
  const across = Math.abs(look.x);
  const along = Math.abs(look.y);
  if (across < PAGE_SWIPE_CUE_FROM || across < PAGE_SWIPE.dominance * along) return null;
  const side: CueSide = look.x < 0 ? 'back' : 'forward';
  if (side === 'back' ? look.roomBack : look.roomForward) return null;
  return { side, progress: Math.min(1, across / PAGE_SWIPE.distance), blocked: !(side === 'back' ? history.back : history.forward) };
}

/** The cue view's size (px): the 20 × 28 chevron 14 px from the page's edge, vertically centred, with room for its round ends (a view clips at its edge). */
export const CUE_BOX = { width: 48, height: 64 } as const;
/** Gap between the pointer and the cue's box (px). */
const POINTER_ROOM = 12;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the cue's view goes in the window: inside the page's own box (other split panes never see it),
 * at the left edge for back and the right edge for forward, vertically centred. Never under the pointer,
 * since a view takes pointer events in its box: it moves below or above the pointer, and when neither
 * fits, or the page is too small, there is no cue (null).
 */
export function cueBox(page: Box, side: CueSide, pointer: { x: number; y: number } | null): Box | null {
  const { width, height } = CUE_BOX;
  if (page.width < width * 3 || page.height < height + POINTER_ROOM * 2) return null;
  const x = side === 'back' ? page.x : page.x + page.width - width;
  let y = Math.round(page.y + (page.height - height) / 2);
  const near = (top: number): boolean =>
    pointer !== null && pointer.x >= x - POINTER_ROOM && pointer.x <= x + width + POINTER_ROOM && pointer.y >= top - POINTER_ROOM && pointer.y <= top + height + POINTER_ROOM;
  if (pointer && near(y)) {
    const below = Math.round(pointer.y + POINTER_ROOM + 1);
    const above = Math.round(pointer.y - POINTER_ROOM - 1 - height);
    if (below + height <= page.y + page.height) y = below;
    else if (above >= page.y) y = above;
    else return null;
  }
  return { x, y, width, height };
}

/** The farthest a blocked cue travels (fraction of full travel). */
export const BLOCKED_REACH = 0.5;

/** The mark's travel (0 at the page's edge, 1 in place) for a progress; a blocked cue slows down and stops at half. */
export function cueTravel(progress: number, blocked: boolean): number {
  const p = Math.min(1, Math.max(0, progress));
  return blocked ? BLOCKED_REACH * (1 - (1 - p) * (1 - p)) : p;
}
