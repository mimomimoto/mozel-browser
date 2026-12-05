// Two fingers moved sideways over a page take it back or forward, as in other browsers,
// and a thin chevron at the page's edge shows it while it happens.
//
// The main process hears that a wheel event went to a page, and nothing of how far it went
// (`input-event` names the kind of event and its modifiers; measured). What a swipe is, and
// whether it was the page's own business, is known inside the page only: something under the
// pointer may scroll sideways (a wide table, a row of cards), or the page may take the wheel
// for itself (a map, a drawing). So a small script stands in every page, in a world of its own
// that the page's scripts cannot reach. It tells a sideways swipe from the page's wheel events
// and keeps the answer until it is asked for; the main process asks while a run of wheel events
// is undecided, a moment after each wheel event it hears of.
//
// The script reads wheel events and how far things can scroll. It has no way to send anything:
// it is asked, and answers with six numbers (`readSwipeLook`): the way a swipe went that may
// leave the page (-1 towards the page before: the fingers went right; 1 towards the next; 0),
// how far the run has gone sideways and up or down, which ways something under the pointer can
// still scroll, whether the page took the wheel, and whether the run is decided.


/** How far sideways (px), how many times farther than up or down, and the silence (ms) that ends a run of wheel events. */
export const PAGE_SWIPE = { distance: 110, dominance: 2.5, pause: 180 } as const;

/** The isolated world the script lives in (any number of Mozel's own; 0 is the page's world). */
export const PAGE_SWIPE_WORLD = 7168;

/**
 * How long after a wheel event the script is asked (ms), and again as long as the run is undecided: two
 * frames, so that the cue follows the fingers. An ask costs about 0.1 ms there and back (measured), and a
 * run is asked no more once it is decided: a scroll up or down is decided after 55 px.
 */
export const PAGE_SWIPE_ASK_MS = 32;

/** A run shows the cue from this far sideways (px): the drift of a scroll shows nothing. */
export const PAGE_SWIPE_CUE_FROM = 16;

/**
 * Stands in the page's document once. A run of wheel events begins after a pause; at its first
 * event the script notes whether anything under the pointer can still scroll left or right.
 * One run gives one answer at most, however long the system's momentum keeps it going, and an
 * answer that was not asked for is forgotten when the next run begins (the tail of a swipe that
 * reached the page it led to is a run of its own there). A page that refuses a wheel event its
 * default has taken the wheel for itself: read after the event has been to every listener, since
 * the page's own may come after this one. Wheel events that the page made up itself are not
 * counted (a pinch, which comes with Control, neither).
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

/** What the main process asks the script (read with `readSwipeLook`). The way it names is forgotten once told. */
export const PAGE_SWIPE_ASK = `typeof globalThis.__mozelSwipeLook === 'function' ? globalThis.__mozelSwipeLook() : null`;

/** Where a run of wheel events stands, as the page's script tells it. */
export interface SwipeLook {
  /** A swipe that leaves the page: -1 back, 1 forward; 0 none (yet). Told once. */
  way: -1 | 0 | 1;
  /** How far the run went sideways (px; positive: the fingers went left, towards the next page) and up or down. */
  x: number;
  y: number;
  /** Something under the pointer can still scroll that way: a swipe that way is the page's own. */
  roomBack: boolean;
  roomForward: boolean;
  /** The page took the wheel for itself (a map, a drawing). */
  refused: boolean;
  /** 'open': undecided; 'along': a scroll up or down; 'across': decided sideways (gone, or the page's own). */
  phase: 'open' | 'along' | 'across';
}

const PHASES = ['open', 'along', 'across'] as const;
/** More than any run of a trackpad's: an answer beyond it is not a page's script speaking. */
const MOST_PX = 1_000_000;

/** The script's answer, read as data: anything that is not six numbers of the right kinds says nothing. */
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

/** What the cue's page is told by the main process (main/swipe-cue.ts, renderer/swipe-cue.ts). */
export type CueMessage =
  | { state: 'track'; side: CueSide; progress: number; blocked: boolean; fresh: boolean }
  | { state: 'armed'; side: CueSide }
  | { state: 'went' }
  | { state: 'fall' }
  | { state: 'reset' };

/** What the cue at the page's edge shows while a run goes on. */
export interface SwipeCue {
  side: CueSide;
  /** How much of the distance the fingers have gone, 0 to 1. */
  progress: number;
  /** There is no page that way: the cue says so, and never arms. */
  blocked: boolean;
}

/**
 * The cue a run shows, or none: none while it is a scroll up or down (or not yet sideways enough), while
 * something under the pointer can still scroll that way, or once the page took the wheel. A way with no
 * page to go to shows a blocked cue: the swipe was heard, and nothing is there.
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

/**
 * The cue's view (px): the chevron (20 × 28) at its place 14 from the page's edge, in the middle of the height, and
 * room around it for its round ends (a view cuts off what reaches its edge).
 */
export const CUE_BOX = { width: 48, height: 64 } as const;
/** Kept between the pointer and the cue's box (px). */
const POINTER_ROOM = 12;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the cue's view stands in the window: inside the page's own box (a split's other panes never see
 * it), at its left edge for back and its right edge for forward, in the middle of its height. Never under
 * the pointer, since a view takes the pointer's events in its box: it moves below the pointer, or above,
 * and when neither fits, or the page is too small to hold it, there is no cue (null).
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

/** How far a blocked cue comes out at most (of its travel). */
export const BLOCKED_REACH = 0.5;

/** The mark's travel (0 at the page's edge, 1 at its place) for a progress: a blocked cue gives less and less, to half. */
export function cueTravel(progress: number, blocked: boolean): number {
  const p = Math.min(1, Math.max(0, progress));
  return blocked ? BLOCKED_REACH * (1 - (1 - p) * (1 - p)) : p;
}
