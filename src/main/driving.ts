// Which lent tabs an agent is driving now, so the window can mark them. A tab counts as driven from a browser tool call
// on it until a few seconds after the last one, and while the turn that called it is still running. In memory only.

/** How long after its last tool call a tab still counts as driven, unless a running turn holds it longer. */
const DRIVEN_MS = 8_000;
/** How often driven tabs are checked again while any is driven. */
const TICK_MS = 1_000;

interface Driven {
  itemId: string;
  threadId: string;
  /** The user took it over: it counts as driven and the agent's tools wait until it is handed back. */
  paused?: boolean;
}

interface DrivingDeps {
  /** Whether the tab is still lent to that conversation; when taken back it stops counting as driven at once. */
  lent: (itemId: string, threadId: string) => boolean;
  /** When the conversation's running turn began; null while it is idle. */
  workingSince: (threadId: string) => number | null;
  changed: (list: Driven[]) => void;
  /** Whether the user took the tab over from its agent: such a tab stays in the list until it is handed back. */
  takenOver?: (itemId: string) => boolean;
  now?: () => number;
}

export class Driving {
  private readonly deps: DrivingDeps;
  private readonly now: () => number;
  /** The last tool call on each tab, by tab. */
  private readonly last = new Map<string, { threadId: string; at: number }>();
  private shown = '[]';
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: DrivingDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** A browser tool of the conversation's agent is about to act on the tab. */
  note(itemId: string, threadId: string): void {
    if (!this.deps.lent(itemId, threadId)) return;
    this.last.set(itemId, { threadId, at: this.now() });
    this.check();
    if (!this.timer) {
      this.timer = setInterval(() => this.check(), TICK_MS);
      this.timer.unref?.();
    }
  }

  /** The tab is the user's again (taken back or closed): its mark goes now. */
  end(itemId: string): void {
    if (this.last.delete(itemId)) this.check();
  }

  list(): Driven[] {
    const now = this.now();
    const out: Driven[] = [];
    for (const [itemId, { threadId, at }] of this.last) {
      const since = this.deps.workingSince(threadId);
      const held = since !== null && at >= since;
      const paused = this.deps.takenOver?.(itemId) === true;
      if (this.deps.lent(itemId, threadId) && (now - at < DRIVEN_MS || held || paused)) out.push({ itemId, threadId, ...(paused ? { paused } : {}) });
      else this.last.delete(itemId);
    }
    return out;
  }

  /** Checks again and tells the window when the list changed. */
  check(): void {
    const list = this.list();
    const key = JSON.stringify(list);
    if (key !== this.shown) {
      this.shown = key;
      this.deps.changed(list);
    }
    if (this.last.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
