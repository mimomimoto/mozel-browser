// What changed between two states of a window, as main tells its pages. A state holds every tab with its icon, several
// hundred KB at a hundred tabs, and a page that loads changes it half a dozen times: only the tabs and the parts that
// changed go over, and what did not change keeps its very value in the page, where comparing two states then costs next
// to nothing (shared/same-data.ts stops at the same value).

import type { AppStateSnapshot, Item } from './ipc.ts';
import { sameData } from './same-data.ts';

/** The parts of a state besides its tabs. None of them is ever null. */
type Parts = Omit<AppStateSnapshot, 'items' | 'rev'>;

/** What makes one state of another. */
export interface StateChange {
  /** The tabs that are new or say something else, whole; null: gone. */
  items: Record<string, Item | null>;
  /** The other parts that changed, whole; null: gone (a part that is left out when it is empty). */
  parts: { [K in keyof Parts]?: Parts[K] | null };
}

/** A change on the wire: it goes on top of state number `on` and makes number `rev`. */
export interface StatePatch extends StateChange {
  on: number;
  rev: number;
}

/** What makes `now` of `was`; null when they hold the same. */
export function stateChange(was: AppStateSnapshot, now: AppStateSnapshot): StateChange | null {
  const items: StateChange['items'] = {};
  for (const id of Object.keys(now.items)) if (!sameData(was.items[id], now.items[id])) items[id] = now.items[id]!;
  for (const id of Object.keys(was.items)) if (!(id in now.items)) items[id] = null;
  const parts: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)]) as Set<keyof AppStateSnapshot>) {
    if (key === 'items' || key === 'rev' || sameData(was[key], now[key])) continue;
    parts[key] = now[key] ?? null;
  }
  return Object.keys(items).length > 0 || Object.keys(parts).length > 0 ? { items, parts } : null;
}

/** The state a change makes: what it does not name stays the very value it was. */
export function changedState(state: AppStateSnapshot, change: StateChange): AppStateSnapshot {
  const next = { ...state } as Record<string, unknown>;
  for (const [key, value] of Object.entries(change.parts)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  const changed = Object.entries(change.items);
  if (changed.length > 0) {
    const items = { ...state.items };
    for (const [id, item] of changed) {
      if (item === null) delete items[id];
      else items[id] = item;
    }
    next['items'] = items;
  }
  return next as unknown as AppStateSnapshot;
}

/** A copy that shares nothing but strings with plain data (main's state is changed in place, down to its parts). */
export function copyData<T>(value: T): T {
  if (Array.isArray(value)) return value.map((one: unknown) => copyData(one)) as T;
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, one] of Object.entries(value)) out[key] = copyData(one);
  return out as T;
}

/**
 * A page's copy of the state: whole when it asks (at its start, and when a change is missing), then change by change.
 * The answer to a question and the changes come by different ways, so their numbers decide the order, not their arrival.
 */
export class StateFeed {
  private readonly ask: () => Promise<AppStateSnapshot>;
  private readonly tell: (state: AppStateSnapshot) => void;
  /** The state and its number. The page is given the state alone: two that hold the same are the same to it. */
  private here: Numbered | null = null;
  /** Changes that came before the state they go on top of. */
  private held: StatePatch[] = [];
  private asking: Promise<AppStateSnapshot> | null = null;

  /** `ask`: the whole state, from main. `tell`: the state after a change, or after one that had been missing was made up for. */
  constructor(ask: () => Promise<AppStateSnapshot>, tell: (state: AppStateSnapshot) => void) {
    this.ask = ask;
    this.tell = tell;
  }

  /** The state at the page's start; from then on `tell` hears of every change. */
  start(): Promise<AppStateSnapshot> {
    this.asking ??= this.ask()
      .then(({ rev = 0, ...state }) => {
        this.here = this.held.splice(0).sort((a, b) => a.rev - b.rev).reduce<Numbered>((now, patch) => follow(now, patch) ?? now, { rev, state });
        return this.here.state;
      })
      .finally(() => (this.asking = null));
    return this.asking;
  }

  /** A change main told. */
  take(patch: StatePatch): void {
    if (this.here === null || this.asking) {
      this.held.push(patch);
      return;
    }
    const next = follow(this.here, patch);
    if (next) {
      this.here = next;
      this.tell(next.state);
      return;
    }
    // Told before the state here was: it holds it already.
    if (patch.rev <= this.here.rev) return;
    // One is missing: the whole state is asked for once more.
    this.held.push(patch);
    void this.start().then((state) => this.tell(state), () => undefined);
  }
}

interface Numbered {
  rev: number;
  state: AppStateSnapshot;
}

/** The state with a change that goes on top of it; null where the change goes on top of another. */
function follow(now: Numbered, patch: StatePatch): Numbered | null {
  return patch.on === now.rev ? { rev: patch.rev, state: changedState(now.state, patch) } : null;
}
