// Which lead wears which mark. A mark is one of eight team hues, told apart by colour alone. `HUES` is ordered so the
// first N are as far apart as possible for every N (checked pairwise on the right sidebar's glass in both appearances,
// for normal vision and three colour-blindness simulations): the first four pass every check; from five on some pairs
// fall below the checker's floors.
//
// Colour means an agent is at work: a mark is held by a lead whose team works now, and for twenty minutes after it
// stops (the score draws recent turns in it). While held it is never handed to another. A starting lead asks for its
// team colour (`team` on the task; for a host's conversation, derived from its id), folded onto the first four, then
// the first free hue in palette order, then the hue of the lead that stopped longest ago. A ninth working lead while
// all eight hues are held by working leads wears the ink. Leads that start together ask in a fixed order (the front
// conversation, then by start time), so they get the same marks after a restart. A child wears its lead's.

import { RECENT_MS } from '../../shared/score.ts';
import { parentOf, type Task } from '../../shared/tasks.ts';
import { taskStateIn, type UiState } from '../store.ts';
import { MARKS } from './pixel-ball.ts';

export { hueOfTone } from './pixel-ball.ts';

/** The eight hues in hand-out order, for dark and light mode (tokens.css `--team-0` to `--team-7` carry the same values). */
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
/** How long a stopped lead keeps its mark: the score's "recent" (shared/score.ts). */
export const HELD_MS = RECENT_MS;

type Tasks = ReadonlyArray<Pick<Task, 'id' | 'threadId' | 'parent' | 'askedBy' | 'team' | 'archivedAt'>>;

/** The lead a task belongs to (itself for a lead), or null when its lead is gone. */
function leadOf<T extends Tasks[number]>(task: T, tasks: ReadonlyArray<T>): T | null {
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

/** The hue a lead asks for first: its team colour folded onto the first four (a host's conversation: derived from its id). */
function preferredHue(lead: Pick<Task, 'id' | 'team'>): number {
  if (lead.team !== undefined) return lead.team % PREFERRED_HUES;
  let hash = 7;
  for (let index = 0; index < lead.id.length; index += 1) hash = (hash * 31 + lead.id.charCodeAt(index)) >>> 0;
  return hash % PREFERRED_HUES;
}

/** What a lead holds: its mark, its project, and when it stopped (null while its team works). */
export interface Held {
  tone: number;
  project: string;
  stopped: number | null;
}
interface Asking {
  id: string;
  preferred: number;
  project: string;
}

/** The hues in the order a lead asks for them: its own first, then palette order (farthest apart first). */
function inTurn(preferred: number): number[] {
  return [preferred, ...Array.from({ length: MARKS }, (_, index) => index).filter((hue) => hue !== preferred)];
}

/**
 * One pure allocation step. `held` is the previous holdings (not changed), `working` the leads whose team works now in
 * asking order, `alive` the existing leads (an archived or gone lead gives up its mark at once; null: all exist).
 * Returns the new holdings; a working lead missing from it wears the ink.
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
      // Every hue is held: the lead that stopped longest ago gives its hue up.
      let oldest: string | null = null;
      for (const [id, one] of next) if (one.stopped !== null && (oldest === null || one.stopped < next.get(oldest)!.stopped!)) oldest = id;
      if (oldest !== null) {
        tone = next.get(oldest)!.tone;
        next.delete(oldest);
      }
    }
    // Eight already at work: this one wears the ink.
    if (tone !== null) next.set(lead.id, { tone, project: lead.project, stopped: null });
  }
  return next;
}

let held: Map<string, Held> = new Map();
const cache = new WeakMap<object, Map<string, Held>>();
/** The working leads per window state. */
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

/** The marks held for a window state, computed once per state; holdings carry over between states. */
function tonesIn(state: Sees): ReadonlyMap<string, Held> {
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
 * The hue of a lead's figure without a mark: its team's hue at rest; the ink at work, since every hue is then held by a
 * working lead and a second ball in the same hue would suggest two conversations are one.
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
 * The colour of an agent's figure: its mark while it holds one, else its team's hue at rest, else the ink. Figures
 * only; elsewhere (the score's recent turns, a conversation's colour) use `toneOf`.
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

/** Each conversation's mark, for the picker on its own page (the chrome tells main when they change). */
export function tonesByThread(state: Sees): Array<{ threadId: string; tone: number }> {
  const tones = tonesIn(state);
  const out: Array<{ threadId: string; tone: number }> = [];
  for (const task of state.tasks) {
    if (!task.threadId) continue;
    const lead = leadOf(task, state.tasks);
    // As its figure in the sidebar: the mark while held, else its team's hue at rest, so the picker does not draw idle
    // agents grey.
    const tone = lead ? (tones.get(lead.id)?.tone ?? unheldHue(state, lead)) : undefined;
    if (tone !== undefined && tone !== null) out.push({ threadId: task.threadId, tone });
  }
  return out;
}
