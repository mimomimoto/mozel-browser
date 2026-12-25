// How a list goes from what it showed to what it shows. What stands under a change moves, as one sheet, and nothing
// else does: down off what an unfolded head shows, whose rows appear from the head on, each where it will stand; up over
// what a folded one held, whose rows go from the far end on. A row that was closed goes where it stood before the rest
// closes up, and a new one appears where the rest made room; one that was put elsewhere does both. Words are never seen
// over other words.
//
// Worked out from places alone, without a page (tests/list-glide.test.ts); renderer/lib/list-glide.ts draws it. The
// movement is a spring without a bounce: it starts softly, is quick in the middle and settles slowly, and it can be
// taken over at the speed it has when the list changes again on the way.

/** A row, a head or a rule of the list, where it is seen (a movement under way included). */
export interface Unit {
  key: string;
  top: number;
  height: number;
  /** A head: whether it shows what it holds. Null: it holds nothing. */
  open: boolean | null;
  /** It stands under the list, the last of the units: it goes with the list's end, and no lower than the list can reach. */
  foot?: boolean;
  /** How fast it moves already, in px per ms. */
  speed?: number;
  /** How much of it is seen already (0 to 1), when a movement under way was bringing it out or taking it away. */
  seen?: number;
  /** A head that was being folded or unfolded: how far under its top what it holds is cut off (`Track.floor`). */
  floor?: number;
}

/** What of the list can be seen, in the units' own measure. */
export interface View {
  top: number;
  bottom: number;
}

/**
 * What becomes of a unit: it stays; it is new, or shown by the head above it; it was closed, or folded into that head.
 * One that was put elsewhere has two tracks: it goes and it comes.
 */
export type Part = 'stays' | 'comes' | 'unfolds' | 'goes' | 'folds';

export interface Track {
  key: string;
  part: Part;
  /** At each step, px from where it stands now (one that leaves: from where it stood). What moves as one shares one list. */
  y: number[];
  /** At each step, how much of it is seen (0 to 1). Null: all of it, all the way. */
  seen: number[] | null;
  /**
   * A head that is folded, unfolded, new or closed: at each step, how far under its top what it holds is cut off by what
   * closes up over it. Null: nothing it holds comes or goes with it.
   */
  floor: number[] | null;
}

export interface Glide {
  /** How long all of it takes, and how far apart the steps are, in ms. */
  ms: number;
  step: number;
  /** How much of the way is done at each step (0 to 1), for what has to keep pace with the rows. */
  done: number[];
  /** What changes within what can be seen; a unit without a track is at its place at once. */
  tracks: Track[];
}

/** How far the spring has come to rest at its end: 98 % of the way is done after three quarters of the time. */
const REST = 7.5;
/**
 * One row's height takes 180 ms, a folder of four 275, a long one 320. Not longer for one row: a second press on the ×
 * at the same place, 100 ms after the first, is to find the next row's × there.
 */
const SHORTEST = 150;
const LONGEST = 320;
const PER_PX = 1;
/** A closed row begins to go before the rows under it move up. */
const LEAD = 30;
/** How long a closed row takes to go, a folded one, and a new one to appear once there is room for it. */
const GONE_IN = 80;
const FOLDED_IN = 90;
const NEW_IN = 120;
/** What a head holds comes out of it, or goes into it, by this much at the most. */
const DRIFT = 4;
/** Of a row at the edge of the list, less than this shows no word of it. */
const SLIVER = 16;
/** A frame of a display at 120 Hz. */
const STEP = 8;

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
const soft = (n: number): number => 1 - (1 - clamp(n)) ** 2;

/** Where a unit is, `t` ms into a movement of `ms` from `from` px off its place, begun at `speed`. */
export function offsetAt(from: number, speed: number, ms: number, t: number): number {
  if (t <= 0) return from;
  if (t >= ms) return 0;
  const w = REST / ms;
  const push = speed + w * from;
  const at = (time: number): number => (from + push * time) * Math.exp(-w * time);
  // What is left at the end, of the way and of the speed, is taken off little by little: it comes to rest there.
  const left = at(ms);
  const pace = (push * Math.exp(-w * ms) - w * left) * ms;
  const u = t / ms;
  return at(t) - ((3 * left - pace) * u ** 2 + (pace - 2 * left) * u ** 3);
}

/** The value of a track at `t` ms, between its steps. */
export function at(values: readonly number[], step: number, t: number): number {
  const i = Math.min(values.length - 1, Math.max(0, t / step));
  const low = Math.floor(i);
  return values[low]! + (values[Math.min(values.length - 1, low + 1)]! - values[low]!) * (i - low);
}

/** How fast the value of a track changes at `t` ms, per ms. */
export function speedAt(values: readonly number[], step: number, t: number): number {
  const low = Math.max(0, Math.floor(t / step));
  return low + 1 < values.length ? (values[low + 1]! - values[low]!) / step : 0;
}

interface Run {
  units: Unit[];
  above: Unit | null;
  below: Unit | null;
  /** The head above it was folded or unfolded. */
  head: boolean;
}

/** The units of `list` that `other` has not, in runs, each with its neighbours that both have. */
function runs(list: readonly Unit[], other: ReadonlyMap<string, Unit>): Run[] {
  const out: Run[] = [];
  let run: Run | null = null;
  let above: Unit | null = null;
  for (const unit of list) {
    if (other.has(unit.key)) {
      if (run) run.below = unit;
      run = null;
      above = unit;
    } else if (run) run.units.push(unit);
    else {
      const twin: Unit | undefined = above ? other.get(above.key) : undefined;
      run = { units: [unit], above, below: null, head: twin !== undefined && above !== null && above.open !== null && twin.open !== null && twin.open !== above.open };
      out.push(run);
    }
  }
  return out;
}

/** The units that stand in another order than before: as few as can be, all the others keep theirs. */
function elsewhere(was: readonly Unit[], now: readonly Unit[]): Set<string> {
  const places = new Map(was.map((unit, i) => [unit.key, i]));
  const both = now.flatMap(({ key }) => (places.has(key) ? [{ key, at: places.get(key)! }] : []));
  // The longest row of units whose old places still rise: `ends[n]` is the lowest that one of n + 1 units can end on.
  const ends: number[] = [];
  const previous: number[] = [];
  both.forEach(({ at }, i) => {
    let n = 0;
    for (let high = ends.length; n < high; ) {
      const middle = (n + high) >> 1;
      if (both[ends[middle]!]!.at < at) n = middle + 1;
      else high = middle;
    }
    previous[i] = ends[n - 1] ?? -1;
    ends[n] = i;
  });
  const kept = new Set<number>();
  for (let i = ends[ends.length - 1] ?? -1; i >= 0; i = previous[i]!) kept.add(i);
  return new Set(both.flatMap(({ key }, i) => (kept.has(i) ? [] : [key])));
}

/** Where a unit that stays begins and ends, in px from its new place, and how fast it is at the start. */
interface Way {
  from: number;
  to: number;
  speed: number;
}

/**
 * The way of each unit that stays. Units that move by the same amount are one sheet and share one way. A sheet that is
 * out of sight at one end of it begins or ends at the edge of what is seen: a long folder does not throw what stands
 * under it across the view.
 */
function waysOf(before: ReadonlyMap<string, Unit>, now: readonly Unit[], view: View): Map<string, Way> {
  const ways = new Map<string, Way>();
  const sheets: Array<{ shift: number; speed: number; units: Unit[] }> = [];
  for (const unit of now) {
    const old = before.get(unit.key);
    if (!old) continue;
    const shift = old.top - unit.top;
    const speed = old.speed ?? 0;
    const sheet = sheets[sheets.length - 1];
    if (unit.foot) ways.set(unit.key, { from: shift, to: 0, speed });
    else if (sheet && Math.abs(sheet.shift - shift) < 0.5) sheet.units.push(unit);
    else sheets.push({ shift, speed, units: [unit] });
  }
  for (const { shift, speed, units } of sheets) {
    const last = units[units.length - 1]!;
    /** How far all of the sheet is under what is seen, or above it (less than 0), when it is `off` px from its place. */
    const out = (off: number): number => Math.max(0, units[0]!.top + off - view.bottom) + Math.min(0, last.top + last.height + off - view.top);
    const way = out(shift) !== 0 && out(0) !== 0 ? { from: 0, to: 0, speed: 0 } : { from: shift - out(shift), to: 0 - out(0), speed };
    for (const unit of units) ways.set(unit.key, way);
  }
  return ways;
}

/** The movement from one list to the other; null when nothing came, went or moved. */
export function glide(was: readonly Unit[], now: readonly Unit[], view: View = { top: -Infinity, bottom: Infinity }): Glide | null {
  const moved = elsewhere(was, now);
  const staying = (units: readonly Unit[]): Map<string, Unit> => new Map(units.flatMap((unit) => (moved.has(unit.key) ? [] : [[unit.key, unit]])));
  const before = staying(was);
  const after = staying(now);
  const going = runs(was, after);
  const coming = runs(now, before);
  const sight = { top: view.top - SLIVER, bottom: view.bottom + SLIVER };
  const ways = waysOf(before, now, sight);
  let reach = 0;
  for (const { from, to } of ways.values()) reach = Math.max(reach, Math.abs(from), Math.abs(to));
  if (going.length === 0 && coming.length === 0 && reach < 1 && was.every((unit) => (unit.seen ?? 1) >= 1)) return null;

  // What is folded or put elsewhere answers at once; a row that was closed is seen to go first, unless the list still moves.
  const moving = was.some((unit) => (unit.speed ?? 0) !== 0);
  const wait = going.length > 0 && moved.size === 0 && !moving && ![...going, ...coming].some((run) => run.head) ? LEAD : 0;
  const move = Math.round(Math.min(LONGEST, SHORTEST + reach * PER_PX));
  const times = Array.from({ length: Math.ceil((wait + move + NEW_IN) / STEP) + 1 }, (_, i) => i * STEP);
  const done = times.map((t) => 1 - offsetAt(1, 0, move, t - wait));

  const drawn = new Map<Way, number[]>();
  /** The way of a unit that stays: px from its new place at each step. The units of a sheet get the same list. */
  const wayOf = (unit: Unit): number[] => {
    const way = ways.get(unit.key)!;
    const known = drawn.get(way);
    if (known) return known;
    const last = now[now.length - 2];
    const lastOld = was[was.length - 2];
    const y =
      unit.foot && last && lastOld && last.key === lastOld.key && before.has(last.key)
        ? underLast(unit, before.get(unit.key)!, last, lastOld)
        : times.map((t) => way.to + offsetAt(way.from - way.to, way.speed, move, t - wait));
    drawn.set(way, y);
    return y;
  };
  /** What stands under the list keeps to its last row; while that is out of sight, to the list's lowest place. */
  const underLast = (foot: Unit, old: Unit, last: Unit, lastOld: Unit): number[] => {
    const end = last.top + last.height;
    const room = Math.max(foot.top - end, old.top - lastOld.top - lastOld.height);
    return wayOf(last).map((y) => Math.min(Math.max(foot.top, old.top), end + y + room) - foot.top);
  };
  /** Whether a unit is within what can be seen at any moment of its way. */
  const sighted = (unit: Unit, y: readonly number[]): boolean => unit.top + Math.min(...y) < sight.bottom && unit.top + unit.height + Math.max(...y) > sight.top;

  const tracks: Track[] = [];
  /** The heads that stay and are folded or unfolded. */
  const floors = new Map<string, number[]>();
  const follow = (run: Run, goes: boolean): void => {
    /** Where a neighbour is, against its place in the list the run stands in. */
    const off = (unit: Unit): number[] => (goes ? wayOf(after.get(unit.key)!).map((y) => after.get(unit.key)!.top + y - unit.top) : wayOf(unit));
    const last = run.units[run.units.length - 1]!;
    const end = last.top + last.height;
    const roof = run.above ? run.above.top + run.above.height : run.units[0]!.top;
    const above = run.above ? off(run.above) : times.map(() => 0);
    /** As far as the run can be seen when all of it is open, and how far it is open at the start. */
    const whole = Math.min(end, sight.bottom);
    const held = run.above ? before.get(run.above.key)!.floor : undefined;
    const first = held === undefined ? (goes ? whole : roof) : Math.min(whole, run.above!.top + held);
    /** Where what stands under the run is. Null: it comes no nearer, at the end of a list that is taller than its rows. */
    const { below } = run;
    const under = below && !(below.foot && below.top > end + SLIVER) ? off(below).map((y) => below.top + y + (below.foot ? SLIVER : 0)) : null;
    const gap = under?.map((at, i) => at - above[i]!) ?? done;
    const way = gap[gap.length - 1]! - gap[0]!;
    /**
     * Where the run is closed off at each step: in step with what stands under it, and a little ahead, since that ends
     * some px under the head (a rule more than a row) and nothing of the run is to be left in between.
     */
    const edge = above.map((y, i) => Math.min(under?.[i] ?? Infinity, y + first + ((goes ? roof : whole) - first) * (Math.abs(way) < 1e-6 ? done[i]! : (gap[i]! - gap[0]!) / way)));
    /** How much of the run's place is closed at each step, and when it is open. */
    const shut = edge.map((at, i) => end + above[i]! - at);
    const open = shut[goes ? 0 : shut.length - 1]!;
    const drift = run.head ? Math.min(1, DRIFT / Math.max(1, whole - roof)) : 0;
    const y = above.map((one, i) => one - (shut[i]! - open) * drift);
    if (run.head) floors.set(run.above!.key, edge.map((at, i) => at - run.above!.top - above[i]!));
    for (const unit of run.units) {
      if (!sighted(unit, y)) continue;
      const floor = unit.open === null ? null : edge.map((at, i) => at - unit.top - y[i]!);
      /** Whether what stands under the run is so near at a step that its words would meet this unit's. */
      const covered = edge.map((at, i) => at - Math.max(unit.top + y[i]!, roof + above[i]!) < unit.height / 2);
      const start = unit.seen ?? (goes ? 1 : 0);
      if (goes) {
        const cover = covered.indexOf(true);
        const gone = Math.min(cover < 0 ? Infinity : cover * STEP, run.head ? wait + move : GONE_IN);
        const from = run.head ? Math.max(0, gone - FOLDED_IN) : 0;
        tracks.push({ key: unit.key, part: run.head ? 'folds' : 'goes', y, seen: times.map((t) => (t >= gone ? 0 : start * (1 - soft((t - from) / (gone - from))))), floor });
      } else {
        const free = (covered.lastIndexOf(true) + 1) * STEP;
        tracks.push({ key: unit.key, part: run.head ? 'unfolds' : 'comes', y, seen: times.map((t) => start + (1 - start) * soft((t - free) / NEW_IN)), floor });
      }
    }
  };
  for (const run of coming) follow(run, false);
  for (const run of going) follow(run, true);
  for (const unit of now) {
    const old = before.get(unit.key);
    if (!old) continue;
    const y = wayOf(unit);
    const start = old.seen ?? 1;
    const seen = start < 1 ? times.map((t) => start + (1 - start) * soft(t / NEW_IN)) : null;
    const floor = floors.get(unit.key) ?? null;
    if ((seen || floor || y.some((one) => Math.abs(one) >= 0.5)) && (unit.foot || sighted(unit, y))) tracks.push({ key: unit.key, part: 'stays', y, seen, floor });
  }

  // It lasts until everything stands at its place and everything new is seen.
  let last = Math.ceil((wait + move) / STEP);
  for (const { part, seen } of tracks) if (seen && part !== 'goes' && part !== 'folds') while (last < times.length - 1 && seen[last]! < 1) last += 1;
  const cuts = new Map<readonly number[], number[]>();
  const cut = (values: readonly number[]): number[] => {
    const known = cuts.get(values) ?? values.slice(0, last + 1);
    cuts.set(values, known);
    return known;
  };
  return { ms: last * STEP, step: STEP, done: cut(done), tracks: tracks.map(({ key, part, y, seen, floor }) => ({ key, part, y: cut(y), seen: seen && cut(seen), floor: floor && cut(floor) })) };
}
