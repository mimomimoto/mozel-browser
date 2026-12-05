// shared/page-swipe.ts: what the page's script answers, the cue a run shows, where the cue stands, and the
// script itself, run against made-up wheel events in a world of its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { BLOCKED_REACH, CUE_BOX, cueBox, cueFor, cueTravel, PAGE_SWIPE, PAGE_SWIPE_ASK, PAGE_SWIPE_CUE_FROM, PAGE_SWIPE_SCRIPT, readSwipeLook, type SwipeLook } from '../src/shared/page-swipe.ts';

const look = (over: Partial<SwipeLook>): SwipeLook => ({ way: 0, x: 0, y: 0, roomBack: false, roomForward: false, refused: false, phase: 'open', ...over });
const both = { back: true, forward: true };

test('the answer is taken only when it is six numbers of the right kinds', () => {
  assert.deepEqual(readSwipeLook([-1, -120, 4, 2, 0, 2]), { way: -1, x: -120, y: 4, roomBack: false, roomForward: true, refused: false, phase: 'across' });
  assert.deepEqual(readSwipeLook([0, 30, -2, 1, 1, 0]), { way: 0, x: 30, y: -2, roomBack: true, roomForward: false, refused: true, phase: 'open' });
  assert.deepEqual(readSwipeLook([0, 0, 80, 0, 0, 1])?.phase, 'along');
  // A page's process can make the script answer anything.
  for (const bad of [null, undefined, 'x', 7, {}, [], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 0, 0, 0], ['1', 0, 0, 0, 0, 0], [0, NaN, 0, 0, 0, 0], [0, 0, Infinity, 0, 0, 0], [0, 2e6, 0, 0, 0, 0], [0, '5', 0, 0, 0, 0], [0, 0, 0, 4, 0, 0], [0, 0, 0, 1.5, 0, 0], [0, 0, 0, 0, true, 0], [0, 0, 0, 0, 0, 3], [0, 0, 0, 0, 0, -1]]) {
    assert.equal(readSwipeLook(bad), null, JSON.stringify(bad));
  }
});

test('a sideways run shows the cue on the side the fingers move away from, its progress the share of the distance', () => {
  // Fingers to the right: the page scrolls left (negative), the page before; the cue at the left edge.
  assert.deepEqual(cueFor(look({ x: -55 }), both), { side: 'back', progress: 0.5, blocked: false });
  assert.deepEqual(cueFor(look({ x: 33, y: 4 }), both), { side: 'forward', progress: 0.3, blocked: false });
  // At and past the distance it is whole; it never goes beyond.
  assert.equal(cueFor(look({ x: -PAGE_SWIPE.distance }), both)?.progress, 1);
  assert.equal(cueFor(look({ x: 400 }), both)?.progress, 1);
  // From the first 16 px: the drift of a scroll shows nothing.
  assert.equal(cueFor(look({ x: -(PAGE_SWIPE_CUE_FROM - 1) }), both), null);
  assert.equal(cueFor(look({ x: -PAGE_SWIPE_CUE_FROM }), both)?.side, 'back');
});

test('no cue while the run is the page\'s own business or not a swipe', () => {
  // Not two and a half times farther sideways than up or down.
  assert.equal(cueFor(look({ x: -60, y: 25 }), both), null);
  assert.equal(cueFor(look({ x: -60, y: 23 }), both)?.side, 'back');
  // Something under the pointer can still scroll that way (only that way).
  assert.equal(cueFor(look({ x: -60, roomBack: true }), both), null);
  assert.equal(cueFor(look({ x: 60, roomBack: true }), both)?.side, 'forward');
  assert.equal(cueFor(look({ x: 60, roomForward: true }), both), null);
  // The page took the wheel; the run is decided (a scroll, or a swipe already told).
  assert.equal(cueFor(look({ x: -60, refused: true }), both), null);
  assert.equal(cueFor(look({ x: -60, phase: 'along' }), both), null);
  assert.equal(cueFor(look({ x: -120, phase: 'across' }), both), null);
});

test('a way with no page to go to gives a blocked cue that comes out less and less, and never the whole way', () => {
  assert.deepEqual(cueFor(look({ x: -55 }), { back: false, forward: true }), { side: 'back', progress: 0.5, blocked: true });
  assert.equal(cueFor(look({ x: 55 }), { back: false, forward: true })?.blocked, false);
  assert.equal(cueFor(look({ x: 55 }), { back: true, forward: false })?.blocked, true);
  assert.equal(cueTravel(0.5, false), 0.5);
  assert.equal(cueTravel(1, false), 1);
  assert.equal(cueTravel(2, false), 1);
  assert.equal(cueTravel(-1, false), 0);
  let last = 0;
  for (let p = 0.05; p <= 1.0001; p += 0.05) {
    const travel = cueTravel(p, true);
    assert.ok(travel > last && travel <= BLOCKED_REACH, `${p}: ${travel}`);
    // Less and less for each step: it gives way, like an edge that holds.
    last = travel;
  }
  assert.equal(cueTravel(1, true), BLOCKED_REACH);
  assert.ok(cueTravel(0.5, true) - cueTravel(0.25, true) > cueTravel(1, true) - cueTravel(0.75, true));
});

test('the cue stands inside the page, at its left edge for back and its right edge for forward, never under the pointer', () => {
  const page = { x: 300, y: 72, width: 960, height: 700 };
  const middle = Math.round(72 + (700 - CUE_BOX.height) / 2);
  assert.deepEqual(cueBox(page, 'back', null), { x: 300, y: middle, width: CUE_BOX.width, height: CUE_BOX.height });
  assert.deepEqual(cueBox(page, 'forward', { x: 10, y: 10 }), { x: 300 + 960 - CUE_BOX.width, y: middle, width: CUE_BOX.width, height: CUE_BOX.height });
  // The pointer over where it would stand: below the pointer, or above it near the foot of the page.
  const below = cueBox(page, 'back', { x: 330, y: middle + 20 })!;
  assert.equal(below.y, middle + 20 + 13);
  // A short page with the pointer low on the box: no room below it.
  const short = { x: 300, y: 72, width: 960, height: 120 };
  assert.equal(cueBox(short, 'back', null)!.y, 100);
  const above = cueBox(short, 'back', { x: 330, y: 150 })!;
  assert.equal(above.y + above.height, 150 - 13);
  // Just beside the box is near enough to move it; farther is not.
  assert.notEqual(cueBox(page, 'back', { x: 300 + CUE_BOX.width + 12, y: middle + 50 })!.y, middle);
  assert.equal(cueBox(page, 'back', { x: 300 + CUE_BOX.width + 13, y: middle + 50 })!.y, middle);
  // Whatever the pointer, it stays inside the page.
  for (let py = 60; py < 800; py += 7) {
    for (const side of ['back', 'forward'] as const) {
      const box = cueBox(page, side, { x: side === 'back' ? 320 : 1240, y: py });
      if (!box) continue;
      assert.ok(box.x >= page.x && box.x + box.width <= page.x + page.width && box.y >= page.y && box.y + box.height <= page.y + page.height, `${side} ${py}`);
      assert.ok(py < box.y - 12 || py > box.y + box.height + 12, `${side} ${py}: under the pointer`);
    }
  }
  // A page too small to hold it beside its content has none, and a short one with the pointer in the way neither.
  assert.equal(cueBox({ x: 0, y: 0, width: CUE_BOX.width * 3 - 1, height: 700 }, 'back', null), null);
  assert.equal(cueBox({ x: 0, y: 0, width: 600, height: CUE_BOX.height + 23 }, 'back', null), null);
  assert.equal(cueBox({ x: 0, y: 0, width: 600, height: CUE_BOX.height + 40 }, 'back', { x: 20, y: 70 }), null);
});

/** The page's script in a world of its own, fed made-up wheel events on a clock of the test's. */
function page(over: { scrollLeft?: number; scrollWidth?: number } = {}) {
  let now = 1000;
  const timers: Array<() => void> = [];
  const listeners: Array<(event: unknown) => void> = [];
  class Element {}
  const root = Object.assign(new Element(), { scrollLeft: over.scrollLeft ?? 0, scrollWidth: over.scrollWidth ?? 800, clientWidth: 800 });
  const world = vm.createContext({
    Element,
    document: { scrollingElement: root },
    innerWidth: 800,
    performance: { now: () => now },
    setTimeout: (run: () => void) => timers.push(run),
    getComputedStyle: () => ({ overflowX: 'visible' }),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === 'wheel') listeners.push(listener);
    },
  });
  vm.runInContext(PAGE_SWIPE_SCRIPT, world);
  vm.runInContext(PAGE_SWIPE_SCRIPT, world); // stands once, however often it is put in
  assert.equal(listeners.length, 1);
  return {
    /** One wheel event, 16 ms after the last; the page's own listeners may refuse it. */
    wheel(deltaX: number, deltaY = 0, more: { refuse?: boolean; trusted?: boolean; ctrlKey?: boolean; gap?: number } = {}) {
      now += more.gap ?? 16;
      const event = { deltaX, deltaY, deltaMode: 0, ctrlKey: more.ctrlKey ?? false, isTrusted: more.trusted ?? true, defaultPrevented: more.refuse ?? false, composedPath: () => [root] };
      for (const listener of listeners) listener(event);
      for (const run of timers.splice(0)) run();
    },
    ask: () => readSwipeLook(JSON.parse(JSON.stringify(vm.runInContext(PAGE_SWIPE_ASK, world)))),
  };
}

test('the script keeps how far the run has gone, tells a swipe once, and forgets it when the next run begins', () => {
  const p = page();
  for (let i = 0; i < 4; i += 1) p.wheel(-20, 1);
  assert.deepEqual(p.ask(), { way: 0, x: -80, y: 4, roomBack: false, roomForward: false, refused: false, phase: 'open' });
  p.wheel(-20);
  assert.equal(p.ask()?.x, -100);
  p.wheel(-20);
  // 120 px: a swipe back, told once; what comes after in the run is not counted.
  assert.deepEqual(p.ask(), { way: -1, x: -120, y: 4, roomBack: false, roomForward: false, refused: false, phase: 'across' });
  p.wheel(-20);
  assert.deepEqual([p.ask()?.way, p.ask()?.x, p.ask()?.phase], [0, -120, 'across']);
  // A run that went its distance and was not asked about: the next run begins without its answer.
  const q = page();
  for (let i = 0; i < 6; i += 1) q.wheel(25);
  q.wheel(4, 0, { gap: PAGE_SWIPE.pause + 1 });
  assert.deepEqual([q.ask()?.way, q.ask()?.x, q.ask()?.phase], [0, 4, 'open']);
});

test('the script says a scroll up or down is one, and does not count what the page refused or made up', () => {
  const p = page();
  for (let i = 0; i < 3; i += 1) p.wheel(2, 20);
  assert.equal(p.ask()?.phase, 'along');
  for (let i = 0; i < 10; i += 1) p.wheel(-40);
  assert.deepEqual([p.ask()?.way, p.ask()?.x], [0, 6], 'the rest of a scroll is not a swipe');
  // A page that takes the wheel.
  const map = page();
  for (let i = 0; i < 8; i += 1) map.wheel(-30, 0, { refuse: true });
  assert.deepEqual([map.ask()?.refused, map.ask()?.way], [true, 0]);
  // Events the page made up, and a pinch.
  const made = page();
  for (let i = 0; i < 8; i += 1) made.wheel(-40, 0, { trusted: false });
  for (let i = 0; i < 8; i += 1) made.wheel(-40, 0, { ctrlKey: true });
  assert.deepEqual([made.ask()?.x, made.ask()?.way], [0, 0]);
});

test('the script notes which way the page can still scroll, and a swipe that way is the page\'s own', () => {
  // Scrolled to the middle of a wide page: room both ways.
  const middle = page({ scrollLeft: 400, scrollWidth: 2000 });
  for (let i = 0; i < 8; i += 1) middle.wheel(-30);
  assert.deepEqual([middle.ask()?.roomBack, middle.ask()?.roomForward, middle.ask()?.way, middle.ask()?.phase], [true, true, 0, 'across']);
  // At its left edge: back leaves the page, forward scrolls it.
  const edge = page({ scrollLeft: 0, scrollWidth: 2000 });
  for (let i = 0; i < 8; i += 1) edge.wheel(-30);
  const told = edge.ask();
  assert.deepEqual([told?.roomBack, told?.roomForward, told?.way], [false, true, -1]);
});
