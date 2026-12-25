// How a sidebar's list goes from what it showed to what it shows (src/shared/list-glide.ts): what stands under a change
// moves as one sheet, words are never seen over other words, and a change on the way takes over where everything is
// seen, at the speed it has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, glide, offsetAt, speedAt, type Glide, type Part, type Unit, type View } from '../src/shared/list-glide.ts';

type Entry = string | { folder: string; open: boolean; rows: string[] };

/** The room the list has at the most; the + stands under its last row, or at the end of that room. */
const ROOM = 600;
const VIEW: View = { top: 0, bottom: ROOM };

/** Where everything stands, as the sidebar lays it out: rows of 30 with a gap of 1, a folder with room above and under it. */
function laidOut(entries: readonly Entry[], tall = false): Unit[] {
  const units: Unit[] = [];
  let top = 0;
  const put = (key: string, height: number, open: boolean | null = null): void => {
    units.push({ key, top, height, open });
    top += height + 1;
  };
  for (const entry of entries) {
    if (typeof entry === 'string') {
      put(entry, 30);
      continue;
    }
    top += 2;
    put(entry.folder, 28, entry.open);
    if (entry.open) for (const row of entry.rows) put(row, 30);
    top += 4;
  }
  units.push({ key: '+', top: tall ? ROOM : Math.min(ROOM, top + 5), height: 30, open: null, foot: true });
  return units;
}

const trackOf = (plan: Glide, key: string, leaving = false) => plan.tracks.find((track) => track.key === key && (track.part === 'goes' || track.part === 'folds') === leaving);
const part = (plan: Glide, key: string, leaving = false): Part | undefined => trackOf(plan, key, leaving)?.part;
const rows = (name: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${name}${i + 1}`);

interface Seen {
  key: string;
  top: number;
  height: number;
  seen: number;
  leaving: boolean;
}

/** Everything that is seen `t` ms into a movement, in the list or on its way out of it. */
function seenAt(was: readonly Unit[], now: readonly Unit[], plan: Glide, t: number): Seen[] {
  const place = (unit: Unit, leaving: boolean): Seen[] => {
    const track = trackOf(plan, unit.key, leaving);
    if (!track && leaving) return [];
    return [{ key: unit.key, height: unit.height, leaving, top: unit.top + (track ? at(track.y, plan.step, t) : 0), seen: track?.seen ? at(track.seen, plan.step, t) : 1 }];
  };
  return [...now.flatMap((unit) => place(unit, false)), ...was.flatMap((unit) => place(unit, true))];
}

/** Two words on one place: the middle 14 px of a row are its words. The + has none, only its sign. */
function overlaps(all: readonly Seen[]): string[] {
  const words = all.filter((one) => one.seen > 0.12 && one.key !== '+' && one.top < ROOM - 8 && one.top + one.height > 0).sort((a, b) => a.top + a.height / 2 - (b.top + b.height / 2));
  return words.flatMap((one, i) => {
    const next = words[i + 1];
    return next && next.top + next.height / 2 - (one.top + one.height / 2) < 13.5 ? [`${one.key} (${one.top.toFixed(1)}, ${one.seen.toFixed(2)}) and ${next.key} (${next.top.toFixed(1)}, ${next.seen.toFixed(2)})`] : [];
  });
}

const throughout = (plan: Glide, look: (t: number) => void): void => {
  for (let t = 0; t <= plan.ms; t += plan.step / 2) look(t);
};

test('the spring starts where it is and at its speed, never passes its place from rest, and comes to rest there', () => {
  assert.equal(offsetAt(120, 0, 280, 0), 120);
  assert.equal(offsetAt(120, 0, 280, 280), 0);
  let last = 120;
  for (let t = 1; t <= 280; t += 1) {
    const here = offsetAt(120, 0, 280, t);
    assert.ok(here <= last && here >= 0, `${t} ms: ${here} after ${last}`);
    last = here;
  }
  // On a long way too: half a pixel at the most in the last frame of a display at 60 Hz.
  const step = offsetAt(800, 0, 320, 304);
  assert.ok(step > 0 && step < 0.5, `${step}`);
  // Taken over at a speed: the first ms goes on as fast.
  assert.ok(Math.abs(offsetAt(-80, 0.9, 280, 0.01) - -80 - 0.009) < 0.001);
});

test('a value between two steps, and how fast it changes there', () => {
  assert.equal(at([0, 10, 30], 8, 4), 5);
  assert.equal(at([0, 10, 30], 8, 99), 30);
  assert.equal(speedAt([0, 10, 30], 8, 12), 2.5);
  assert.equal(speedAt([0, 10, 30], 8, 16), 0);
});

test('nothing came, went or moved: no movement', () => {
  const list = laidOut(['a', { folder: 'F', open: true, rows: ['f1'] }, 'b']);
  assert.equal(glide(list, laidOut(['a', { folder: 'F', open: true, rows: ['f1'] }, 'b']), VIEW), null);
});

test('a folder is folded: what stands under it comes up as one sheet, what it held goes from the far end on', () => {
  const was = laidOut(['a', { folder: 'F', open: true, rows: rows('f', 4) }, 'b', 'c']);
  const now = laidOut(['a', { folder: 'F', open: false, rows: rows('f', 4) }, 'b', 'c']);
  const plan = glide(was, now, VIEW)!;
  assert.equal(trackOf(plan, 'a'), undefined);
  for (const key of ['c', '+']) trackOf(plan, key)!.y.forEach((y, i) => assert.ok(Math.abs(y - trackOf(plan, 'b')!.y[i]!) < 1e-9, `${key} at step ${i}`));
  assert.equal(trackOf(plan, 'b')!.y[0], 124);
  assert.equal(trackOf(plan, 'b')!.y.at(-1), 0);
  const goneAt = rows('f', 4).map((key) => {
    const track = trackOf(plan, key, true)!;
    assert.equal(track.part, 'folds');
    assert.equal(track.seen![0], 1);
    assert.equal(track.y[0], 0);
    return track.seen!.findIndex((seen) => seen === 0);
  });
  assert.ok(goneAt.every((step, i) => step > 0 && (i === 0 || step < goneAt[i - 1]!)), `the last row first: ${goneAt.join(', ')}`);
  // They hardly move: into the head by a few px.
  assert.ok(trackOf(plan, 'f1', true)!.y.every((y) => y <= 0 && y >= -4));
  throughout(plan, (t) => assert.deepEqual(overlaps(seenAt(was, now, plan, t)), [], `${t} ms`));
});

test('a folder is unfolded: its rows appear where they will stand, the first one first', () => {
  const was = laidOut(['a', { folder: 'F', open: false, rows: rows('f', 4) }, 'b']);
  const now = laidOut(['a', { folder: 'F', open: true, rows: rows('f', 4) }, 'b']);
  const plan = glide(was, now, VIEW)!;
  const from = rows('f', 4).map((key) => {
    const track = trackOf(plan, key)!;
    assert.equal(track.part, 'unfolds');
    assert.equal(track.seen![0], 0);
    assert.equal(track.seen!.at(-1), 1);
    assert.equal(track.y.at(-1), 0);
    return track.seen!.findIndex((seen) => seen > 0);
  });
  assert.ok(from.every((step, i) => i === 0 || step > from[i - 1]!), from.join(', '));
  throughout(plan, (t) => assert.deepEqual(overlaps(seenAt(was, now, plan, t)), [], `${t} ms`));
});

test('a row that is closed goes where it stood, then the rest closes up; a new one appears where the rest made room', () => {
  const three = laidOut(['a', 'b', 'c']);
  const two = laidOut(['a', 'c']);
  const closing = glide(three, two, VIEW)!;
  assert.equal(part(closing, 'b', true), 'goes');
  assert.ok(trackOf(closing, 'b', true)!.y.every((y) => y === 0));
  const c = trackOf(closing, 'c')!;
  assert.equal(c.part, 'stays');
  // The rest waits a moment, so that it is seen which row goes.
  assert.equal(at(c.y, closing.step, 24), 31);
  assert.ok(at(trackOf(closing, 'b', true)!.seen!, closing.step, 24) < 0.6);
  // And it is there soon: pressed again at the same place 100 ms later, the next row's × (20 px high) is under the pointer.
  assert.ok(Math.abs(at(c.y, closing.step, 100)) < 8, `${at(c.y, closing.step, 100)} px off after 100 ms`);
  const opening = glide(two, three, VIEW)!;
  assert.equal(part(opening, 'b'), 'comes');
  assert.equal(trackOf(opening, 'b')!.seen![0], 0);
  assert.ok(at(trackOf(opening, 'c')!.y, opening.step, 40) > -31);
  for (const [was, now, plan] of [[three, two, closing], [two, three, opening]] as const) throughout(plan, (t) => assert.deepEqual(overlaps(seenAt(was, now, plan, t)), [], `${t} ms`));
});

test('a head says how far down what it holds is cut off, for the line beside it', () => {
  const open = laidOut([{ folder: 'F', open: true, rows: rows('f', 4) }, 'b']);
  const shut = laidOut([{ folder: 'F', open: false, rows: rows('f', 4) }, 'b']);
  // The head's 28, a gap, four rows and the gaps between them.
  const all = 28 + 1 + 4 * 30 + 3;
  const folding = trackOf(glide(open, shut, VIEW)!, 'F')!;
  assert.equal(folding.floor![0], all);
  assert.equal(folding.floor!.at(-1), 28);
  const unfolding = trackOf(glide(shut, open, VIEW)!, 'F')!;
  assert.equal(unfolding.floor![0], 28);
  assert.equal(unfolding.floor!.at(-1), all);
  // A folder in a section that is folded: cut off where the section is, at its full length before that.
  const section = (isOpen: boolean): Unit[] => {
    const units = laidOut(isOpen ? [{ folder: 'F', open: true, rows: rows('f', 4) }, 'b', 'c'] : []);
    return [{ key: 'rule', top: -24, height: 20, open: isOpen }, ...units];
  };
  const inner = trackOf(glide(section(true), section(false), VIEW)!, 'F', true)!;
  assert.equal(inner.part, 'folds');
  assert.ok(inner.floor![0]! >= all && inner.floor!.at(-1)! < 28);
});

test('a long folder does not throw what stands under it across the view: it comes in at the edge, and the + waits for the last row', () => {
  const was = laidOut(['a', { folder: 'F', open: true, rows: rows('f', 40) }, 'b', 'c']);
  const now = laidOut(['a', { folder: 'F', open: false, rows: rows('f', 40) }, 'b', 'c']);
  const plan = glide(was, now, VIEW)!;
  const b = now.find((unit) => unit.key === 'b')!;
  const start = b.top + trackOf(plan, 'b')!.y[0]!;
  assert.ok(start >= ROOM && start <= ROOM + 20, `begins at ${start}`);
  assert.ok(plan.ms <= 330, `${plan.ms} ms`);
  // The rows of the folder that are out of sight have no way of their own.
  assert.equal(trackOf(plan, 'f40', true), undefined);
  const c = now.find((unit) => unit.key === 'c')!;
  const plus = now.find((unit) => unit.key === '+')!;
  for (let i = 0; i < plan.done.length; i += 1) {
    const end = c.top + c.height + trackOf(plan, 'c')!.y[i]!;
    const sign = plus.top + trackOf(plan, '+')!.y[i]!;
    assert.ok(Math.abs(sign - Math.min(ROOM, end + 6)) < 0.01, `step ${i}: + at ${sign}, the last row ends at ${end}`);
  }
  const back = glide(now, was, VIEW)!;
  const out = was.find((unit) => unit.key === 'b')!.top + trackOf(back, 'b')!.y.at(-1)!;
  assert.ok(out >= ROOM && out <= ROOM + 20, `leaves at ${out}`);
  for (const [from, to, way] of [[was, now, plan], [now, was, back]] as const) throughout(way, (t) => assert.deepEqual(overlaps(seenAt(from, to, way, t)), [], `${t} ms`));
});

test('what stands under a folder may keep room above itself (a rule does): nothing of the folder is left there', () => {
  const section = (isOpen: boolean): Unit[] => {
    const units = laidOut([{ folder: 'F', open: isOpen, rows: rows('f', 4) }]).filter((unit) => !unit.foot);
    const end = units.at(-1)!.top + units.at(-1)!.height;
    return [...units, { key: 'rule', top: end + 24, height: 20, open: true }, { key: 'b', top: end + 45, height: 30, open: null }, { key: '+', top: end + 81, height: 30, open: null, foot: true }];
  };
  const plan = glide(section(true), section(false), VIEW)!;
  const last = trackOf(plan, 'f1', true)!.seen!.findIndex((seen) => seen === 0) * plan.step;
  assert.ok(last > 0 && last < plan.ms * 0.6, `${last} of ${plan.ms} ms`);
});

test('at the end of a list that is taller than its rows nothing comes nearer: the rows go one after the other all the same', () => {
  const was = laidOut(['a', { folder: 'F', open: true, rows: rows('f', 3) }], true);
  const now = laidOut(['a', { folder: 'F', open: false, rows: rows('f', 3) }], true);
  const plan = glide(was, now, VIEW)!;
  assert.equal(trackOf(plan, '+'), undefined);
  const goneAt = rows('f', 3).map((key) => trackOf(plan, key, true)!.seen!.findIndex((seen) => seen === 0));
  assert.ok(goneAt[2]! < goneAt[1]! && goneAt[1]! < goneAt[0]! && goneAt[0]! * plan.step < 200, goneAt.join(', '));
});

test('a row that was put elsewhere goes and comes, and does not fly over the others; as few as can be count as moved', () => {
  const was = laidOut(['a', 'b', 'c', 'd', 'e']);
  const now = laidOut(['b', 'c', 'd', 'a', 'e']);
  const plan = glide(was, now, VIEW)!;
  assert.equal(part(plan, 'a', true), 'goes');
  assert.equal(part(plan, 'a'), 'comes');
  for (const key of ['b', 'c', 'd']) assert.equal(part(plan, key), 'stays');
  assert.equal(trackOf(plan, 'e'), undefined);
  // What was put somewhere by hand is not waited for.
  assert.ok(at(trackOf(plan, 'b')!.y, plan.step, 24) < 30.9);
  throughout(plan, (t) => assert.deepEqual(overlaps(seenAt(was, now, plan, t)), [], `${t} ms`));
  // A folder that jumps over one row: the row is what moved.
  const folder: Entry = { folder: 'F', open: true, rows: rows('f', 3) };
  const jump = glide(laidOut(['a', folder, 'b']), laidOut([folder, 'a', 'b']), VIEW)!;
  assert.equal(part(jump, 'a', true), 'goes');
  assert.equal(part(jump, 'f2'), 'stays');
});

/** The list as it is seen `t` ms into a movement: what `glide` is given when the next change comes then. */
function seenUnits(now: readonly Unit[], plan: Glide, t: number): Unit[] {
  return now.map((unit) => {
    const track = trackOf(plan, unit.key);
    if (!track) return { ...unit };
    return { ...unit, top: unit.top + at(track.y, plan.step, t), speed: speedAt(track.y, plan.step, t), ...(track.seen ? { seen: at(track.seen, plan.step, t) } : {}), ...(track.floor ? { floor: at(track.floor, plan.step, t) } : {}) };
  });
}

/** The list that is gone to, with how much is still seen of what had left it. */
function withGhosts(next: readonly Unit[], known: readonly Unit[], ghosts: readonly Seen[]): Unit[] {
  return next.map((unit) => (known.some((one) => one.key === unit.key) ? unit : { ...unit, seen: ghosts.find((one) => one.key === unit.key)?.seen ?? 0 }));
}

test('a change on the way: everything goes on from where it is seen, at the speed it has', () => {
  const open = laidOut(['a', { folder: 'F', open: true, rows: rows('f', 4) }, 'b']);
  const shut = laidOut(['a', { folder: 'F', open: false, rows: rows('f', 4) }, 'b']);
  for (const [first, second] of [[open, shut], [shut, open]] as const) {
    const plan = glide(first, second, VIEW)!;
    for (const t of [24, 64, 96, 160]) {
      const held = seenAt(first, second, plan, t);
      const units = seenUnits(second, plan, t);
      const back = withGhosts(first, units, held.filter((one) => one.leaving));
      const turn = glide(units, back, VIEW)!;
      const again = seenAt(units, back, turn, 0);
      for (const one of held) {
        const twin = again.find((other) => other.key === one.key && (one.leaving || other.seen > 0 || one.seen === 0));
        assert.ok(twin, `${t} ms: ${one.key} is lost`);
        if (one.seen > 0.02) assert.ok(Math.abs(twin.top - one.top) < 0.6, `${t} ms: ${one.key} jumps from ${one.top} to ${twin.top}`);
        assert.ok(Math.abs(twin.seen - one.seen) < 0.02, `${t} ms: ${one.key} was seen at ${one.seen}, now at ${twin.seen}`);
      }
      const before = speedAt(trackOf(plan, 'b')!.y, plan.step, t);
      const after = speedAt(trackOf(turn, 'b')!.y, turn.step, 0);
      // (Over the first step of 8 ms the spring already pulls the other way.)
      assert.ok(Math.abs(after - before) < 0.35 + Math.abs(before) * 0.3, `${t} ms: from ${before} to ${after} px a ms`);
    }
  }
});

test('any change to any list, also one on the way: no words over words, nothing jumps, everything ends at its place', () => {
  let state = 20261225;
  const random = (n: number): number => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor((state / 0x7fffffff) * n) % n;
  };
  let named = 0;
  const fresh = (): string => `t${(named += 1)}`;
  const change = (entries: readonly Entry[]): Entry[] => {
    const next = entries.map((entry) => (typeof entry === 'string' ? entry : { ...entry, rows: [...entry.rows] }));
    const spot = random(Math.max(1, next.length));
    const entry = next[spot];
    const kind = random(6);
    if (entry !== undefined && kind <= 2) {
      if (typeof entry !== 'string') entry.open = !entry.open;
      else if (kind === 0) next.splice(spot, 1);
      else next.splice(spot, 0, fresh());
    } else if (entry !== undefined && kind === 3 && typeof entry !== 'string' && entry.rows.length > 0) entry.rows.splice(random(entry.rows.length), 1);
    else if (entry !== undefined && kind === 4) {
      next.splice(spot, 1);
      next.splice(random(next.length + 1), 0, entry);
    } else next.splice(spot, 0, random(3) === 0 ? { folder: fresh(), open: true, rows: Array.from({ length: 1 + random(9) }, fresh) } : fresh());
    return next;
  };
  let entries: Entry[] = ['a', { folder: 'F', open: true, rows: rows('f', 5) }, 'b', 'c', { folder: 'G', open: false, rows: rows('g', 14) }, 'd'];
  let was = laidOut(entries);
  let changes = 0;
  for (let turn = 0; turn < 400; turn += 1) {
    const next = change(entries);
    if (next.length < 4) next.push(fresh(), fresh());
    const now = laidOut(next);
    entries = next;
    const plan = glide(was, now, VIEW);
    const from = was;
    was = now;
    if (!plan) continue;
    changes += 1;
    for (const one of seenAt(from, now, plan, 0)) {
      const old = from.find((unit) => unit.key === one.key);
      // One that was put elsewhere is seen going from its old place; its new one may be out of sight.
      const elsewhere = !one.leaving && trackOf(plan, one.key, true) !== undefined;
      if (old && !elsewhere && one.seen > 0 && old.top < ROOM) assert.ok(Math.abs(one.top - old.top) < 0.6, `turn ${turn}: ${one.key} jumps from ${old.top} to ${one.top}`);
    }
    for (const one of seenAt(from, now, plan, plan.ms)) {
      const unit = now.find((other) => other.key === one.key);
      if (one.leaving) assert.equal(one.seen, 0, `turn ${turn}: ${one.key} is still seen`);
      else if (unit!.top < ROOM) assert.ok(Math.abs(one.top - unit!.top) < 0.01 && one.seen === 1, `turn ${turn}: ${one.key} ends at ${one.top}, seen ${one.seen}`);
    }
    // From rest. A change that comes on the way may meet rows that were still going.
    if (from.every((unit) => (unit.speed ?? 0) === 0 && (unit.seen ?? 1) === 1)) throughout(plan, (t) => assert.deepEqual(overlaps(seenAt(from, now, plan, t)), [], `turn ${turn}, ${t} ms of ${plan.ms}: ${JSON.stringify(next)}`));
    assert.ok(plan.ms <= 460, `turn ${turn}: ${plan.ms} ms`);
    if (random(2) === 0) was = seenUnits(now, plan, random(plan.ms));
  }
  assert.ok(changes > 300, `${changes} changes`);
});
