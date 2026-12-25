// What a host's conversation changed, for its row in the sidebar (main/t3/branch.ts, main/orca/branch.ts). The page asks
// for every open one every twenty seconds and whenever a list changes. A reading is seven git processes and more, so one
// that nothing can have changed since is answered with what was read last.

import type { HostLine } from '../../shared/agent-hosts.ts';
import { summaryOfLine } from '../../shared/host-kit/rows.ts';
import type { TaskChanges } from '../../shared/tasks.ts';

/** What no host tells of (a file changed by hand, a base that moved on) is found after this long at the latest. */
const GLANCE_MS = 5 * 60_000;

/**
 * Where the conversations that work in one checkout stand, as far as its files go: while that stays the same, no agent
 * has changed them. Null while one is at work, for its files may change at any time.
 */
export function standsOf(lines: readonly HostLine[]): string | null {
  const facts = lines.map((line) => ({ line, status: summaryOfLine(line, '').status }));
  if (facts.length === 0 || facts.some((one) => one.status === 'working')) return null;
  return JSON.stringify(facts.map(({ line, status }) => [line.id, status, line.branch, line.worktreePath, line.lastRunEnded, line.pending?.id ?? null]));
}

export class Glances {
  private readonly last = new Map<string, { at: number; stands: string; changes: TaskChanges | null }>();
  private readonly reading = new Map<string, { stands: string | null; run: Promise<TaskChanges | null> }>();
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** What was read last, or is being read, where the checkout stands as it did then; undefined when git is to be asked. */
  held(taskId: string, stands: string | null): Promise<TaskChanges | null> | undefined {
    const last = this.last.get(taskId);
    if (last && last.stands === stands && this.now() - last.at < GLANCE_MS) return Promise.resolve(last.changes);
    const busy = this.reading.get(taskId);
    return busy?.stands === stands ? busy.run : undefined;
  }

  /** Keeps what a reading finds. `stands`: how it stood before the reading began. */
  async keep(taskId: string, stands: string | null, run: Promise<TaskChanges | null>): Promise<TaskChanges | null> {
    const mine = { stands, run };
    this.reading.set(taskId, mine);
    try {
      const changes = await run;
      // (A reading begun later has more to say.)
      if (this.reading.get(taskId) === mine) {
        if (stands === null) this.last.delete(taskId);
        else this.last.set(taskId, { at: this.now(), stands, changes });
      }
      return changes;
    } finally {
      if (this.reading.get(taskId) === mine) this.reading.delete(taskId);
    }
  }

  drop(taskId: string): void {
    this.last.delete(taskId);
  }
}
