// The sweeps that run on timers: stale web tabs into the archive, idle tasks settled, worktrees of settled tasks
// cleared, and tabs nobody looked at put to sleep.

import { app } from 'electron';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { PageMarks } from '../page-marks.ts';
import type { TaskManager } from '../tasks.ts';
import type { Door } from '../door.ts';
import type { Task } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { settlesByItself } from '../../shared/agent.ts';
import { SLEEP_AFTER_MINUTES, type SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';

/** What the sweeps need from bootstrap. */
export interface SweepDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly pageMarks: PageMarks;
  readonly tabs: TabManager;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly door: Door;
  readonly closeItem: (itemId: string) => void;
  readonly runOnSettle: (task: Task) => void;
  readonly keepTrays: (root?: string) => number;
}

/**
 * Starts the sweeps' timers (they stop at quit).
 */
export function startSweeps(deps: SweepDeps) {
  const { settings, state, send, pageMarks, tabs, agents, tasks, door, closeItem, runOnSettle, keepTrays } = deps;
  // Auto-archive: every five minutes (and once after start) move stale web tabs to the archive.
  const sweepArchive = () => {
    // A new day: what each project's trays keep holds again.
    keepTrays();
    const hours = settings.get().archiveAfterHours;
    if (hours <= 0) return;
    const moved = state.archiveStale(hours * 3_600_000);
    // A quick chat goes as a page goes: after the same hours, by the rules a conversation settles by (at rest, looked
    // at, nothing in its field, not pinned or in front).
    const chats = settleIdle((task) => tasks.isQuick(task), hours / 24);
    const gone = moved.length + chats;
    if (gone > 0) send('toast', { message: `${gone} tab${gone === 1 ? '' : 's'} archived · History › Archived` });
  };
  /**
   * Settles the conversations of the tasks chosen that have rested `days`; says how many. Only quick chats settle by
   * themselves (with the pages, sweepArchive): a project's conversation stays a tab until the user settles it. Like a
   * web tab's archive: what is pinned, in a split or in front stays, and so does one with words waiting in its field.
   * One that works or asks cannot settle.
   */
  const settleIdle = (which: (task: Task) => boolean, days: number): number => {
    const now = Date.now();
    let settled = 0;
    for (const space of state.listSpaces()) {
      for (const itemId of [...space.itemIds]) {
        const item = state.getItem(itemId);
        const task = item?.kind === 'agent' ? tasks.ofThread(item.threadId) : undefined;
        if (item?.kind !== 'agent' || !task || !which(task)) continue;
        const thread = agents.thread(item.threadId);
        const shown = space.activeItemId === itemId || space.splits.some((split) => split.itemIds.includes(itemId));
        if (!thread || !settlesByItself(thread, { pinned: item.pinned, shown, merged: task.pull?.state === 'merged' }, days, now)) continue;
        try {
          agents.settle(item.threadId);
        } catch {
          continue;
        }
        pageMarks.gone(item.threadId);
        door.revoke(item.threadId);
        closeItem(itemId);
        runOnSettle(task);
        settled += 1;
      }
    }
    return settled;
  };
  // A task settled long enough lets its worktree go, where nothing in it would be lost: its branch
  // stays, and bringing it back makes the worktree again. One at a time; what refuses stays as it is.
  let clearing = false;
  /**
   * Lets settled tasks' worktrees go after `clearSettledAfterDays`, only where nothing in them would be lost. Mozel's own
   * tasks only. Settings no longer shows this value, but a stored one still holds.
   */
  const sweepClear = async (): Promise<void> => {
    const days = settings.get().clearSettledAfterDays;
    if (clearing || days <= 0) return;
    clearing = true;
    try {
      for (const task of tasks.list()) {
        const thread = task.threadId ? agents.thread(task.threadId) : null;
        if (!thread || thread.settled === null || task.cleared || !task.branch) continue;
        if (Date.now() - thread.settled < days * 86_400_000) continue;
        const kept = await tasks.clearWorktree(task.id);
        if (kept !== null) console.info(`[tasks] the worktree of “${task.title}” stays: ${kept}`);
      }
    } finally {
      clearing = false;
    }
  };
  // A hidden tab sleeps after an hour.
  const sweepSleep = () => tabs.sleepStale(SLEEP_AFTER_MINUTES * 60_000);
  const sleepTimer = setInterval(sweepSleep, 60_000);
  app.on('before-quit', () => clearInterval(sleepTimer));
  const archiveTimer = setInterval(() => {
    sweepArchive();
    void sweepClear();
  }, 5 * 60_000);
  setTimeout(sweepArchive, 20_000);
  setTimeout(() => void sweepClear(), 30_000);
  app.on('before-quit', () => clearInterval(archiveTimer));

  return { sweepClear };
}
