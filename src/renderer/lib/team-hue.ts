// Which lead wears which mark. A mark is one of eight team hues, told apart by colour alone; every ball is whole. The
// hues are handed out in the order of `HUES`, chosen so that the first N are as far apart as possible for every N
// (checked pairwise on the right sidebar's plain glass in dark and light mode, for normal vision and three
// colour-blindness simulations): the first four pass every check; from five on some pairs fall below the checker's
// floors, an accepted trade-off. A ninth lead at work while all eight are held by leads at work wears the ink.
//
// Colour says one thing, that an agent is at work: a mark is held by a lead whose team works now, and for twenty minutes
// after it stops (the score's recent turns are drawn in it). While held, it is never handed to another (colours never
// cycle). A starting lead asks for the hue of its own team colour (`team`, kept on the task; for a host's conversation
// one derived from its id, stable across restarts), folded onto the first four (the ones that pass every check), then
// for the first free hue in palette order, then for the hue of the lead that stopped longest ago. Leads that start
// together ask in this order: the front conversation, then by start time (so after a restart they ask in the same order
// and get the same marks). A child wears its lead's.

import { RECENT_MS } from '../../shared/score.ts';
import { parentOf, type Task } from '../../shared/tasks.ts';
import { taskStateIn, type UiState } from '../store.ts';
import { MARKS } from './pixel-ball.ts';

export { hueOfTone, MARKS } from './pixel-ball.ts';

/**
 * The eight hues in the order they are handed out, for dark and light mode (the tokens `--team-0` to `--team-7` in
 * tokens.css carry the same values).
 */
export const HUES: ReadonlyArray<{ name: string; night: string; day: string }> = [
  { name: 'Leaf', night: '#5aac47', day: '#297d0f' },
  { name: 'Cobalt', night: '#3d73b6', day: '#3280dd' },
  { name: 'Iris', night: '#ac78e3', day: '#733ea4' },
  { name: 'Rose', night: '#bf4a7f', day: '#c65085' },
  { name: 'Ochre', night: '#985a2e', day: '#7a4306' },
  { name: 'Coral', night: '#d98091', day: '#9c1854' },
  { name: 'Olive', night: '#7f841d', day: '#8c8b3d' },
  { name: 'Indigo', night: '#7864d7', day: '#7d6aac' },
];
/** How many hues a lead's own team colour folds onto: the first four, which pass every palette check. */
export const PREFERRED_HUES = 4;
/** How long a lead that stopped keeps its mark: the score's "recent" (shared/score.ts). */
export const HELD_MS = RECENT_MS;

type Tasks = ReadonlyArray<Pick<Task, 'id' | 'threadId' | 'parent' | 'askedBy' | 'team' | 'archivedAt'>>;

/** The lead a task belongs to (itself for a lead), or null when its lead is gone. */
export function leadOf<T extends Tasks[number]>(task: T, tasks: ReadonlyArray<T>): T | null {
  let top = task;
  for (let step = 0; step < 8; step += 1) {
    const parent = parentOf(top);
    if (parent === null) return top;
    const up = tasks.find((one) => one.threadId === parent);
    if (!up) return null;
    top = up;
  }
  return top;
}

/** The hue a lead asks for first: its team's colour folded onto the first four (a host's conversation: one from its id). */
export function preferredHue(lead: Pick<Task, 'id' | 'team'>): number {
  if (lead.team !== undefined) return lead.team % PREFERRED_HUES;
  let hash = 7;
  for (let index = 0; index < lead.id.length; index += 1) hash = (hash * 31 + lead.id.charCodeAt(index)) >>> 0;
  return hash % PREFERRED_HUES;
}

/** What a lead holds: its mark, its project, and when it stopped working (null while its team works). */
export interface Held {
  tone: number;
  project: string;
  stopped: number | null;
}
export interface Asking {
  id: string;
  preferred: number;
  project: string;
}

/** The hues in the order a lead asks for them: its own first, then palette order (farthest apart first). */
function inTurn(preferred: number): number[] {
  return [preferred, ...Array.from({ length: MARKS }, (_, index) => index).filter((hue) => hue !== preferred)];
}

/**
 * One pure allocation step: `held` is the previous holdings (not changed), `working` the leads whose team works now in
 * asking order (the front one first, then by start time), `now` the clock, `alive` the existing leads (one archived or
 * gone gives up its mark at once; null: all are). Returns the new holdings; a working lead missing from it wears the
 * ink (every hue is held by a working lead).
 */
export function allocate(held: ReadonlyMap<string, Held>, working: ReadonlyArray<Asking>, now: number, alive: ReadonlySet<string> | null = null): Map<string, Held> {
  const next = new Map<string, Held>();
  const busy = new Set(working.map((lead) => lead.id));
  for (const [id, one] of held) {
    if (alive && !alive.has(id)) continue;
    if (busy.has(id)) next.set(id, { ...one, stopped: null });
    else {
      const stopped = one.stopped ?? now;
      if (now - stopped < HELD_MS) next.set(id, { ...one, stopped });
    }
  }
  for (const lead of working) {
    if (next.has(lead.id)) continue;
    const taken = new Set([...next.values()].map((one) => one.tone));
    // Its own hue if free, else the first free hue in palette order.
    let tone: number | null = inTurn(lead.preferred).find((hue) => !taken.has(hue)) ?? null;
    if (tone === null) {
      // Every hue is held: the lead that stopped longest ago gives its hue up (its recent turns turn to the ink).
      let oldest: string | null = null;
      for (const [id, one] of next) if (one.stopped !== null && (oldest === null || one.stopped < next.get(oldest)!.stopped!)) oldest = id;
      if (oldest !== null) {
        tone = next.get(oldest)!.tone;
        next.delete(oldest);
      }
    }
    // Eight at work already: this one wears the ink.
    if (tone !== null) next.set(lead.id, { tone, project: lead.project, stopped: null });
  }
  return next;
}

let held: Map<string, Held> = new Map();
const cache = new WeakMap<object, Map<string, Held>>();
/** The leads at work per window state (one of them without a mark wears the ink: every hue is held by a working lead). */
const busyIn = new WeakMap<object, ReadonlySet<string>>();
type Sees = Pick<UiState, 'tasks' | 'sessions' | 'threads' | 'attention' | 'taskChanges'> & Partial<Pick<UiState, 'snapshot'>>;

/** The front conversation of the window, if any. */
function frontThread(state: Sees): string | null {
  const snap = state.snapshot;
  if (!snap) return null;
  const space = snap.spaces.find((one) => one.id === snap.activeSpaceId);
  const item = space?.activeItemId ? snap.items[space.activeItemId] : undefined;
  return item?.kind === 'agent' ? item.threadId : null;
}

/** The marks held for a window state (computed once per state; holdings carry over from one state to the next). */
export function tonesIn(state: Sees): ReadonlyMap<string, Held> {
  const known = cache.get(state);
  if (known) return known;
  const tasks = state.tasks.filter((task) => task.archivedAt === null);
  const front = frontThread(state);
  const working = new Map<string, Asking & { since: number; front: boolean }>();
  for (const task of tasks) {
    if (taskStateIn(state, task).bead !== 'works') continue;
    const lead = leadOf(task, tasks);
    if (!lead || working.has(lead.id)) continue;
    const thread = lead.threadId ? state.threads.find((one) => one.id === lead.threadId) : undefined;
    const isFront = front !== null && tasks.some((one) => one.threadId === front && leadOf(one, tasks)?.id === lead.id);
    working.set(lead.id, { id: lead.id, preferred: preferredHue(lead), project: lead.root, since: thread?.workingSince ?? task.createdAt, front: isFront });
  }
  const order = [...working.values()].sort((a, b) => Number(b.front) - Number(a.front) || a.since - b.since || a.id.localeCompare(b.id));
  held = allocate(held, order, Date.now(), new Set(tasks.filter((task) => parentOf(task) === null).map((task) => task.id)));
  cache.set(state, held);
  busyIn.set(state, new Set(working.keys()));
  return held;
}

/**
 * The hue a lead's figure wears without a mark: at rest its own team's hue; at work the ink, since every hue is then
 * held by a working lead and a second ball in the same hue would suggest two conversations are one.
 */
function unheldHue(state: Sees, lead: Pick<Task, 'id' | 'team'>): number | null {
  tonesIn(state);
  return busyIn.get(state)?.has(lead.id) ? null : preferredHue(lead);
}

/** The mark a task wears (its lead's), or null for the ink. */
export function toneOf(state: Sees, task: Task): number | null {
  const lead = leadOf(task, state.tasks);
  return lead ? (tonesIn(state).get(lead.id)?.tone ?? null) : null;
}

/**
 * The colour an agent's figure wears: its mark while it holds one; else at rest its own team's hue (an agent at rest
 * keeps its colour and only stops moving); at work without one (all eight held by working leads), the ink. Figures
 * only: what a mark means elsewhere (the score's recent turns, a conversation's colour) stays with `toneOf`.
 */
export function figureToneOf(state: Sees, task: Task): number | null {
  const lead = leadOf(task, state.tasks);
  if (!lead) return null;
  return tonesIn(state).get(lead.id)?.tone ?? unheldHue(state, lead);
}

/** The mark a task wore in the last computed state (for parts drawn without the state at hand). */
export function lastToneOf(task: Pick<Task, 'id' | 'threadId' | 'parent' | 'askedBy' | 'team' | 'archivedAt'>, tasks: Tasks): number | null {
  const lead = leadOf(task, tasks);
  return lead ? (held.get(lead.id)?.tone ?? null) : null;
}

/** Each conversation's mark (its lead's), for the picker in its own page (the chrome tells main when they change). */
export function tonesByThread(state: Sees): Array<{ threadId: string; tone: number }> {
  const tones = tonesIn(state);
  const out: Array<{ threadId: string; tone: number }> = [];
  for (const task of state.tasks) {
    if (!task.threadId) continue;
    const lead = leadOf(task, state.tasks);
    // The colour its figure wears in the sidebar: the mark while it holds one, else at rest its own team's hue, so the
    // picker does not draw every agent at rest grey.
    const tone = lead ? (tones.get(lead.id)?.tone ?? unheldHue(state, lead)) : undefined;
    if (tone !== undefined && tone !== null) out.push({ threadId: task.threadId, tone });
  }
  return out;
}
