// Draws how a sidebar's list goes from what it showed to what it shows (shared/list-glide.ts works it out). The list is
// built anew at every change, so the way is: `before` notes where everything is seen, the list is drawn, `after` sets
// everything off from there. What stands in the list moves itself (rows, heads, rules, the + under the list, the mark
// of what is in front); what has left it is shown on by its old elements, in a closed shadow tree beside the list, where
// no selector, pointer or reader finds them.
//
// The list is also drawn anew for reasons of its own while it moves (a conversation says something). Then the movement
// goes on where it was; and when the change is another one, everything sets off from where it is seen, at the speed it
// has.

import { at, glide, speedAt, type Glide, type Track, type Unit } from '../../shared/list-glide.ts';
import { DURATION, EASE_OUT, placeIndicator, prefersReducedMotion } from './motion.ts';
import { pageStyles } from './picture.ts';

/** The parts of a list that hold rows. Everything else in it is one unit: a row, a head, a rule. */
const HOLDERS = '.tab-group, .bookmarks-section, .list.pinned, .pb-pins, .pb-pin, .agent-nest';
/** What the mark of what is in front stands on: a row, a pane's cell, or the head of the folder it is folded in. */
const FRONT = '.item.active, .pane-cell.active, .bmk.active, .ptray-day.holds-front, .tab-group-head.holds-front';
/** Under reduced motion nothing moves; what is new fades in. */
const FADE_MS = 100;
/** The room under the last row (`.list` in app.css). */
const ROOM = 6;
/**
 * The list is taller by this until the rows are nearly there. Taking it back lays the list out, and only then does
 * Chromium look again at what lies under a pointer that rests: the row that came there shows its ×.
 */
const HAIR = 0.03;
const NEARLY = 0.55;
/**
 * Of the line beside what a folder or a nest holds: how far under the holder's top it begins, and how far above its end
 * it stops (`::before` of both in app.css).
 */
const LINE = { folder: 31, nest: 0, end: 6 } as const;

interface Placed extends Unit {
  el: HTMLElement;
  left: number;
  width: number;
}

/** The line beside what a folder or a nest holds. */
interface Line {
  /** The folder or the nest, and where that is seen. */
  el: HTMLElement;
  box: { left: number; top: number; width: number; height: number };
  /** How far under its head's top the line begins. */
  start: number;
  /** 0: nothing is shown in it. */
  length: number;
}

/** What the list looked like before it was drawn anew. */
interface Before {
  units: Placed[];
  /** The lines, by the head each of them starts under. */
  lines: Map<string, Line>;
  /** Where the mark of what is in front was seen, and the unit it stood on; null when it was not. */
  mark: DOMRect | null;
  markOn: string | null;
  box: DOMRect;
  /** What left the list looks as it did: under the pointer, and in front. */
  hovered: HTMLElement | null;
  look: Array<[string, string]>;
  /** The movement that was under way, and how far it was. */
  flight: Flight | null;
  t: number;
  /** The mark was on a way of its own. */
  sliding: boolean;
}

interface Flight {
  plan: Glide;
  /** Of what stands in the list. */
  tracks: Map<string, Track>;
  /** Where each unit is going to. */
  places: Map<string, number>;
  /** All of them last as long as the movement does: the first one's time is the movement's. */
  running: Animation[];
  /** How long each line was. */
  lines: Map<string, number>;
  mark: MarkWay | null;
  /** What the mark goes to. */
  markTo: string | null;
  /** How much taller than its content the list is kept, so that rows still under its new end are seen. */
  spare: number;
}

interface MarkWay {
  x: number;
  y: readonly number[];
  /** Where it was not seen before: how much of it is seen at each step. */
  seen: readonly number[] | null;
  size: { width: [number, number]; height: [number, number] } | null;
}

/** What has left the list and is still seen. */
interface Leaving {
  host: HTMLElement;
  rows: Map<string, { el: HTMLElement; seen: readonly number[] }>;
  lines: Map<string, HTMLElement>;
  step: number;
  running: Animation[];
}

interface ListParts {
  list: HTMLElement;
  /** The sidebar: rows that left are shown on beside the list, in here. */
  side: HTMLElement;
  /** The mark of what is in front. */
  mark: HTMLElement;
  /** What stands under the list and moves with its end. */
  under: HTMLElement;
}

/** What the row in front has of its own: the materials give it other inks (material.css). */
const LOOK = ['--fg', '--fg-strong', '--fg-muted', '--fg-faint', 'background-color', 'background-image', 'box-shadow'];

/** Whether a head shows what it holds; null for what holds nothing. */
function openOf(el: HTMLElement): boolean | null {
  if (el.matches('.bmk-folder')) return !el.classList.contains('collapsed');
  const sign = el.querySelector('[aria-expanded]:not([aria-haspopup])');
  return sign ? sign.getAttribute('aria-expanded') === 'true' : null;
}

/** A name for each unit that it keeps when the list is drawn again. */
function namesOf(units: readonly HTMLElement[]): string[] {
  const given = new Map<string, number>();
  return units.map((el) => {
    const own = el.dataset;
    const holder = el.parentElement?.dataset;
    const name = el.matches('.tab-group-head') ? (own['flip'] ?? holder?.['tray'] ?? holder?.['group']) : (own['id'] ?? own['split'] ?? own['path'] ?? (own['day'] ? `${own['group']}/${own['day']}` : own['section']));
    const base = `${el.classList[0] ?? ''}:${name ?? ''}`;
    const nth = given.get(base) ?? 0;
    given.set(base, nth + 1);
    return nth === 0 ? base : `${base}#${nth}`;
  });
}

const unitOf = (units: readonly Placed[], el: HTMLElement | null): Placed | undefined => (el ? units.find((unit) => unit.el === el || unit.el.contains(el)) : undefined);
/** How far a movement is, by its first animation. */
const timeOf = ([first]: readonly Animation[]): number => Number(first?.currentTime ?? 0);
const px = (n: number): string => `${Math.round(n * 100) / 100}px`;

const leaves = ({ part }: Track): boolean => part === 'goes' || part === 'folds';

/** The way of a unit as an animation's frames. */
const framesOf = ({ y, seen }: Track): Keyframe[] => y.map((off, i) => ({ transform: `translateY(${px(off)})`, ...(seen ? { opacity: seen[i]! } : {}) }));

/** How long a line is at each step, where what its head holds is cut off. */
const lineLengths = ({ start, length }: Line, head: Track | undefined): number[] | undefined => head?.floor?.map((at) => Math.max(0, Math.min(length, at - start - LINE.end)));

export class ListGlide {
  private readonly parts: ListParts;
  private flight: Flight | null = null;
  private readonly leaving = new Set<Leaving>();
  /** The mark on its way by itself, to a row that came to the front. */
  private slide: Animation | null = null;
  private hair = 0;

  constructor(parts: ListParts) {
    this.parts = parts;
    // Copying the page's rules takes some ms, once: not in the first frame of the first folder that is folded.
    requestIdleCallback(() => pageStyles());
  }

  /** Where everything is seen now. The list is drawn anew right after, and then `after` is called. */
  before(): Before {
    const { list, mark } = this.parts;
    const flight = this.flight;
    const t = flight ? timeOf(flight.running) : 0;
    const laidOut = list.getClientRects().length > 0;
    const units = laidOut ? this.placed(this.units()) : [];
    if (flight) {
      const { step } = flight.plan;
      for (const unit of units) {
        const track = flight.tracks.get(unit.key);
        if (!track) continue;
        unit.speed = speedAt(track.y, step, t);
        if (track.seen) unit.seen = at(track.seen, step, t);
        if (track.floor) unit.floor = at(track.floor, step, t);
      }
    }
    const front = laidOut ? list.querySelector<HTMLElement>(FRONT) : null;
    const style = front ? getComputedStyle(front) : null;
    const seen = laidOut && mark.style.opacity === '1';
    const before: Before = {
      units,
      lines: this.lines(units),
      mark: seen ? mark.getBoundingClientRect() : null,
      markOn: seen ? (unitOf(units, front)?.key ?? null) : null,
      box: list.getBoundingClientRect(),
      hovered: laidOut ? list.querySelector<HTMLElement>('.item:hover, .bmk:hover, .panes-row:hover, .tab-group-head:hover') : null,
      look: style ? LOOK.map((name) => [name, style.getPropertyValue(name)]) : [],
      flight,
      t,
      sliding: this.slide?.playState === 'running',
    };
    // Everything is measured at its place from here on; `after` sets it off again.
    if (flight) this.rest(flight);
    this.slide?.cancel();
    this.slide = null;
    return before;
  }

  /** Another row came to the front and the list stands as it was drawn: only the mark goes. */
  point(front: HTMLElement | null, still: boolean): void {
    const { mark } = this.parts;
    const { flight } = this;
    const from = !still && (flight?.mark || this.slide?.playState === 'running') ? mark.getBoundingClientRect() : null;
    if (flight?.mark) {
      flight.mark = null;
      for (const one of mark.getAnimations()) if (flight.running.includes(one)) one.cancel();
    }
    this.slide?.cancel();
    this.slide = null;
    placeIndicator(mark, front, still || from !== null);
    this.slideMark(from);
  }

  /** The list is drawn: everything goes from where it was seen to where it stands. `still`: at once (a key, another space). */
  after(before: Before, front: HTMLElement | null, still: boolean): void {
    const { list, mark } = this.parts;
    if (still || before.units.length === 0 || list.getClientRects().length === 0) {
      this.stop();
      return placeIndicator(mark, front, true);
    }
    const els = this.units();
    const names = namesOf(els);
    const opens = els.map(openOf);
    const same = names.length === before.units.length && names.every((name, i) => name === before.units[i]!.key && opens[i] === before.units[i]!.open);
    // The same rows, at rest: only the mark may have somewhere to go, by itself.
    if (same && !before.flight) {
      placeIndicator(mark, front, before.sliding);
      return this.slideMark(before.sliding ? before.mark : null);
    }
    const known = new Set(before.units.map((unit) => unit.key));
    if (prefersReducedMotion()) {
      this.stop();
      els.forEach((el, i) => {
        if (!known.has(names[i]!)) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' });
      });
      return placeIndicator(mark, front, true);
    }
    const now = this.placed(els, names, opens);
    const on = unitOf(now, front);
    const markTo = front && on ? `${on.key} ${front.dataset['id'] ?? ''}` : null;
    const last = before.flight;
    if (last && same && now.every((unit) => Math.abs((last.places.get(unit.key) ?? Infinity) - unit.top) < 0.5)) {
      placeIndicator(mark, front, true);
      if (markTo !== last.markTo) {
        last.markTo = markTo;
        last.mark = null;
      }
      if (!last.mark) this.slideMark(before.mark);
      return this.fly(last, now, before.t);
    }
    for (const unit of now) if (!known.has(unit.key)) unit.seen = this.stillSeen(unit.key);
    const box = list.getBoundingClientRect();
    const plan = glide(before.units, now, { top: Math.min(before.box.top, box.top), bottom: Math.max(before.box.bottom, box.bottom) });
    placeIndicator(mark, front, plan !== null);
    if (!plan) return;
    const tracks = new Map(plan.tracks.flatMap((track) => (leaves(track) ? [] : [[track.key, track]])));
    const gone = new Map(plan.tracks.flatMap((track) => (leaves(track) ? [[track.key, track]] : [])));
    // The row that was in front leaves: the mark goes with it, and comes with the row that is in front now. On a way of
    // its own it would lie on rows that are not in front, or be there before the words of the next one.
    const parts = before.mark !== null && (!front || (before.markOn !== null && (gone.has(before.markOn) || !now.some((unit) => unit.key === before.markOn))));
    const flight: Flight = {
      plan,
      tracks,
      places: new Map(now.map((unit) => [unit.key, unit.top])),
      running: [],
      lines: new Map([...before.lines].map(([head, { length }]) => [head, length])),
      mark: front ? this.markWay(parts ? null : before.mark, plan, on && tracks.get(on.key)) : null,
      markTo,
      spare: Math.max(0, before.box.bottom - box.bottom),
    };
    this.showLeaving(before, now, plan, tracks, gone, parts);
    this.fly(flight, now, 0);
    this.turnSigns(before, now);
  }

  /** Everything is at its place at once. */
  stop(): void {
    if (this.flight) this.rest(this.flight);
    for (const one of [...this.leaving]) this.drop(one);
  }

  // ----- the list, measured ------------------------------------------------------------

  private units(): HTMLElement[] {
    const { list, mark, under } = this.parts;
    const out: HTMLElement[] = [];
    const walk = (parent: HTMLElement): void => {
      for (const el of parent.children) {
        if (!(el instanceof HTMLElement) || el === mark || el.hidden) continue;
        if (el.matches(HOLDERS)) walk(el);
        else out.push(el);
      }
    };
    walk(list);
    out.push(under);
    return out;
  }

  private placed(els: HTMLElement[], names = namesOf(els), opens = els.map(openOf)): Placed[] {
    return els.map((el, i) => {
      const box = el.getBoundingClientRect();
      return { el, key: names[i]!, open: opens[i]!, foot: el === this.parts.under, top: box.top, height: box.height, left: box.left, width: box.width };
    });
  }

  /** The lines of the list, by the head each of them starts under. */
  private lines(units: readonly Placed[]): Map<string, Line> {
    const heads = new Map<Element | null, Placed>(units.map((unit) => [unit.el, unit]));
    const out = new Map<string, Line>();
    if (units.length === 0) return out;
    for (const el of this.parts.list.querySelectorAll<HTMLElement>('.tab-group, .agent-nest')) {
      // A folder's head is in it, a nest's right above it.
      const nest = el.matches('.agent-nest');
      const head = heads.get(nest ? el.previousElementSibling : el.firstElementChild);
      if (!head) continue;
      const under = nest ? el.offsetTop - head.el.offsetTop : 0;
      const inset = nest ? LINE.nest : LINE.folder;
      const height = el.offsetHeight;
      out.set(head.key, { el, box: { left: el.getBoundingClientRect().left, top: head.top + under, width: el.offsetWidth, height }, start: under + inset, length: el.matches('.collapsed, .empty') ? 0 : Math.max(0, height - inset - LINE.end) });
    }
    return out;
  }

  // ----- setting off -------------------------------------------------------------------

  /** Sets what stands in the list off, `t` ms into the movement. */
  private fly(flight: Flight, now: readonly Placed[], t: number): void {
    const { list, mark } = this.parts;
    const { plan, tracks } = flight;
    const run = (el: Element, frames: Keyframe[], more: KeyframeAnimationOptions = {}): void => {
      const animation = el.animate(frames, { duration: plan.ms, ...more });
      if (t > 0) animation.currentTime = t;
      flight.running.push(animation);
    };
    this.flight = flight;
    const taller = (by: number): void => {
      list.style.paddingBottom = px(ROOM + by);
      list.style.marginBottom = px(-by);
    };
    taller(flight.spare + HAIR);
    window.clearTimeout(this.hair);
    this.hair = window.setTimeout(() => taller(flight.spare), Math.max(0, plan.ms * NEARLY - t));
    // (Rows that move as one have the same frames: made once.)
    const sheets = new Map<readonly number[], Keyframe[]>();
    for (const unit of now) {
      const track = tracks.get(unit.key);
      if (!track || (!track.seen && track.y.every((off) => off === 0))) continue;
      const frames = (track.seen ? undefined : sheets.get(track.y)) ?? framesOf(track);
      if (!track.seen) sheets.set(track.y, frames);
      run(unit.el, frames);
    }
    for (const [head, line] of this.lines(now)) {
      const track = tracks.get(head);
      const was = flight.lines.get(head) ?? 0;
      // It ends where what the folder holds is cut off; in one that only got or lost a row it grows or shortens with it.
      const long = lineLengths(line, track) ?? plan.done.map((done) => was + (line.length - was) * done);
      if (line.length === 0 || (!track && long.every((one) => Math.abs(one - line.length) < 0.5))) continue;
      run(line.el, long.map((one, i) => ({ transform: `translateY(${px(track?.y[i] ?? 0)}) scaleY(${one / line.length})`, ...(track?.seen ? { opacity: track.seen[i]! } : {}) })), { pseudoElement: '::before' });
    }
    if (flight.mark) {
      const { x, y, seen, size } = flight.mark;
      const between = ([from, to]: [number, number], done: number): string => px(from + (to - from) * done);
      const place = mark.style.transform;
      if (seen || Math.abs(x) >= 0.5 || y.some((off) => Math.abs(off) >= 0.5)) run(mark, plan.done.map((done, i) => ({ transform: `${place} translate(${px(x * (1 - done))}, ${px(y[i]!)})`, ...(seen ? { opacity: seen[i]! } : {}) })));
      if (size) run(mark, plan.done.map((done) => ({ width: between(size.width, done), height: between(size.height, done) })));
    }
    const [first] = flight.running;
    if (!first) return this.rest(flight);
    first.finished.then(
      () => {
        if (flight.running[0] === first) this.rest(flight);
      },
      () => undefined,
    );
  }

  /** The movement ends here: everything that stands in the list is at its place. */
  private rest(flight: Flight): void {
    const { list } = this.parts;
    window.clearTimeout(this.hair);
    for (const animation of flight.running) animation.cancel();
    flight.running = [];
    list.style.paddingBottom = '';
    list.style.marginBottom = '';
    if (this.flight === flight) this.flight = null;
  }

  /** The way of the mark from where it was seen (null: it was not): with its row where it stood on that, else by itself. */
  private markWay(from: DOMRect | null, plan: Glide, track: Track | undefined): MarkWay {
    if (!from) return { x: 0, y: track?.y ?? plan.done.map(() => 0), seen: track?.seen ?? plan.done.map((_, i) => Math.min(1, (i * plan.step) / DURATION.fast)), size: null };
    const box = this.parts.mark.getBoundingClientRect();
    const off = from.top - box.top;
    const { width, height } = from;
    return {
      x: from.left - box.left,
      y: track?.part === 'stays' && Math.abs(track.y[0]! - off) < 1 ? track.y : plan.done.map((done) => off * (1 - done)),
      seen: null,
      size: Math.abs(width - box.width) < 0.5 && Math.abs(height - box.height) < 0.5 ? null : { width: [width, box.width], height: [height, box.height] },
    };
  }

  /** The mark goes to its place from where it was seen, by itself. */
  private slideMark(from: DOMRect | null): void {
    const { mark } = this.parts;
    if (!from || mark.style.opacity !== '1') return;
    const box = mark.getBoundingClientRect();
    const place = mark.style.transform;
    this.slide = mark.animate([{ transform: `${place} translate(${px(from.left - box.left)}, ${px(from.top - box.top)})` }, { transform: place }], { duration: DURATION.base, easing: EASE_OUT });
  }

  /**
   * A head that was folded or unfolded turns its sign, and what a folded one shows of its conversations appears: the
   * head is a new element, so its style has nothing to turn from.
   */
  private turnSigns(before: Before, now: readonly Placed[]): void {
    const was = new Map(before.units.map((unit) => [unit.key, unit]));
    const turned = (open: boolean | null): Keyframe => ({ transform: `rotate(${open ? 90 : 0}deg)` });
    for (const unit of now) {
      const old = was.get(unit.key);
      if (!old || old.el === unit.el || old.open === null || old.open === unit.open) continue;
      unit.el.querySelector('.chev > svg, .nest-caret > svg')?.animate([turned(old.open), turned(unit.open)], { duration: DURATION.base, easing: EASE_OUT });
      unit.el.querySelector('.head-figs, .nest-minis')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
    }
  }

  // ----- what left the list ------------------------------------------------------------

  /** `parts`: the mark leaves too, with the row it stood on. */
  private showLeaving(before: Before, now: readonly Placed[], plan: Glide, tracks: ReadonlyMap<string, Track>, gone: ReadonlyMap<string, Track>, parts: boolean): void {
    const { list, side, mark } = this.parts;
    const left = this.lines(now);
    // What is back in the list is not seen beside it any more.
    for (const { rows, lines } of this.leaving) {
      for (const { key } of now) rows.get(key)?.el.remove();
      for (const [head, { length }] of left) if (length > 0) lines.get(head)?.remove();
    }
    const shortened = [...before.lines].filter(([head, { length }]) => length > 0 && (gone.has(head) || (left.get(head)?.length ?? 0) === 0));
    const pill = parts ? before.mark : null;
    if (gone.size === 0 && shortened.length === 0 && !pill) return;

    const { box } = before;
    const outer = side.getBoundingClientRect();
    const host = document.createElement('div');
    host.className = 'rows-leaving';
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    Object.assign(host.style, { left: px(box.left - outer.left), top: px(box.top - outer.top), width: px(box.width), height: px(box.height) });
    const tree = host.attachShadow({ mode: 'closed' });
    tree.adoptedStyleSheets = [pageStyles()];
    /** An element of the list's own kind that lays nothing out: the rows in it are styled by what they stood in. */
    const shell = (of: Element): HTMLElement => {
      const el = of.cloneNode(false) as HTMLElement;
      el.removeAttribute('style');
      el.style.display = 'contents';
      return el;
    };
    const root = shell(list);
    tree.append(root);
    const put = (el: HTMLElement, into: HTMLElement, place: { left: number; top: number; width: number; height: number }): void => {
      Object.assign(el.style, { position: 'absolute', margin: '0', left: px(place.left - box.left), top: px(place.top - box.top), width: px(place.width), height: px(place.height) });
      into.append(el);
    };
    // In the page before it is set off: an animation finds a line (a `::before`) only where it is drawn.
    side.append(host);
    const one: Leaving = { host, rows: new Map(), lines: new Map(), step: plan.step, running: [] };
    const run = (el: HTMLElement, frames: Keyframe[], more: KeyframeAnimationOptions = {}): void => void one.running.push(el.animate(frames, { duration: plan.ms, fill: 'forwards', ...more }));
    /** The way of a unit that stays, from where it was. */
    const places = new Map(now.map((unit) => [unit.key, unit.top]));
    const olds = new Map(before.units.map((unit) => [unit.key, unit.top]));
    const wayFrom = (key: string | null): number[] => plan.done.map((_, i) => (key !== null && places.has(key) && olds.has(key) ? places.get(key)! + (tracks.get(key)?.y[i] ?? 0) - olds.get(key)! : 0));

    if (pill) {
      const copy = mark.cloneNode(false) as HTMLElement;
      const { background, boxShadow } = getComputedStyle(mark);
      Object.assign(copy.style, { transition: 'none', transform: 'none', opacity: '1', background, boxShadow });
      put(copy, root, pill);
      const own = gone.get(before.markOn ?? '');
      const y = own?.y ?? wayFrom(before.markOn);
      run(copy, y.map((off, i) => ({ transform: `translateY(${px(off)})`, opacity: own?.seen![i] ?? Math.max(0, 1 - (i * plan.step) / DURATION.fast) })));
    }
    const shells = new Map<Element, HTMLElement>();
    for (const unit of before.units) {
      const track = gone.get(unit.key);
      if (!track) continue;
      const holder = this.holderOf(unit.el);
      let into = root;
      if (holder) {
        into = shells.get(holder) ?? shell(holder);
        if (!shells.has(holder)) {
          into.classList.add('no-line');
          shells.set(holder, into);
          root.append(into);
        }
      }
      // Its own element where the list has let go of it, a copy where it is only hidden (a rule).
      const el = unit.el.isConnected ? (unit.el.cloneNode(true) as HTMLElement) : unit.el;
      el.hidden = false;
      if (unit.el === before.hovered) this.keepHovered(el);
      const front = el.matches('.active') ? el : el.querySelector<HTMLElement>('.active');
      if (front) for (const [name, value] of before.look) front.style.setProperty(name, value);
      put(el, into, unit);
      one.rows.set(unit.key, { el, seen: track.seen! });
      run(el, framesOf(track));
    }
    // The line of a folder that is folded shortens with what it held; the one of a folder that is gone goes with its head.
    for (const [head, line] of shortened) {
      const el = shell(line.el);
      put(el, root, line.box);
      el.style.display = 'block';
      one.lines.set(head, el);
      const own = gone.get(head);
      const y = own?.y ?? wayFrom(head);
      const long = lineLengths(line, own ?? tracks.get(head)) ?? plan.done.map((done) => line.length * (1 - done));
      run(el, long.map((length, i) => ({ transform: `translateY(${px(y[i]!)}) scaleY(${length / line.length})`, opacity: own?.seen![i] ?? 1 })), { pseudoElement: '::before' });
    }
    this.leaving.add(one);
    one.running[0]!.finished.then(
      () => this.drop(one),
      () => undefined,
    );
  }

  /** The pointer was on a row that leaves: it goes as it looked under it. */
  private keepHovered(el: HTMLElement): void {
    if (!el.classList.contains('active')) el.style.background = 'var(--bg-hover)';
    for (const part of el.querySelectorAll<HTMLElement>('.close, .actions, .lead > svg')) part.style.opacity = '1';
    for (const part of el.querySelectorAll<HTMLElement>('.lead > .ico')) part.style.opacity = '0';
  }

  /** What a row stood in: the folder, the nest or the section, also when the list has let go of it. */
  private holderOf(el: HTMLElement): Element | null {
    const holder = el.parentElement;
    if (holder?.matches(HOLDERS)) return holder;
    // Taken out of a part that stays (the bookmarks, the pinned rows): their rows need nothing of it but its class.
    return el.matches('.bmk, .bmk-folder') ? this.parts.list.querySelector('.bookmarks-section') : null;
  }

  /** How much is still seen of a unit that has left the list. */
  private stillSeen(key: string): number {
    for (const { rows, step, running } of this.leaving) {
      const row = rows.get(key);
      if (row?.el.isConnected) return at(row.seen, step, timeOf(running));
    }
    return 0;
  }

  private drop(one: Leaving): void {
    this.leaving.delete(one);
    one.host.remove();
  }
}
