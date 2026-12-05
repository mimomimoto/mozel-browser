// A conversation's heartbeats (`/every 30m …`; shared/schedules.ts has the rules): the list, kept in a file of the
// profile, and the one timer that sends a beat's words into its conversation when its time has come. A beat runs only
// while Mozel is open; one that fell due while it was closed is made up for once, when the app is opened within twelve
// hours of it. A file from an older build may also hold recurring tasks: they are kept in it as they were, never run,
// never shown.

import { randomUUID } from 'node:crypto';
import { SCHEDULE_HISTORY_MAX, SCHEDULES_MAX, cronProblem, dueAt, nextRun, scheduleFromRecord, type Repeat, type Schedule } from '../shared/schedules.ts';
import { titleOf, type TaskIsolation } from '../shared/tasks.ts';
import type { ScheduleView } from '../shared/ipc.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;

export interface NewSchedule {
  prompt: string;
  presetId: string;
  folder: string;
  isolation: TaskIsolation;
  access: Schedule['access'];
  plan: boolean;
  model: string | null;
  repeat: Repeat;
  hour: number;
  minute: number;
  weekday: number;
  /** For a rule by a cron line. */
  cron?: string | null;
  /** For a rule of every so often: minutes apart. */
  every?: number | null;
  /** The conversation its words go into (a rule without one is refused). */
  threadId: string;
}

interface Deps {
  file: string;
  /** Sends a beat's words into its conversation. */
  start: (schedule: Schedule & { threadId: string }) => Promise<void>;
  /** The list changed, or a rule ran. */
  changed?: (list: ScheduleView[]) => void;
  now?: () => number;
}


export class Schedules {
  private readonly deps: Deps;
  private list: Array<Schedule & { threadId: string }> = [];
  /** An old file's tasks that came again: written back as they were, never run, never shown. */
  private dormant: unknown[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly saver = new DebouncedSaver(200);
  private readonly now: () => number;

  constructor(deps: Deps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['schedules'] : null;
    const records: unknown[] = Array.isArray(kept) ? (kept as unknown[]) : [];
    const read = records.map((record) => ({ record, schedule: scheduleFromRecord(record) }));
    this.list = read.flatMap(({ schedule }) => (schedule && schedule.threadId !== null ? [schedule as Schedule & { threadId: string }] : [])).slice(0, SCHEDULES_MAX);
    this.dormant = read.filter(({ schedule }) => !schedule || schedule.threadId === null).map(({ record }) => record);
    // What fell due while the app was closed and is still fresh is made up for now; then the timer is set.
    await this.tick();
  }

  views(): ScheduleView[] {
    const now = this.now();
    return this.list.map((schedule) => ({ ...schedule, next: nextRun(schedule, Math.max(now, schedule.lastRun ?? 0)) }));
  }

  add(input: NewSchedule): Schedule {
    if (this.list.length >= SCHEDULES_MAX) throw new Error(`${SCHEDULES_MAX} of them at most`);
    const prompt = input.prompt.replace(/\r\n?/g, '\n').trim();
    if (prompt === '') throw new Error('A heartbeat needs words to send');
    if (input.repeat === 'cron') {
      const problem = cronProblem(input.cron ?? '', this.now());
      if (problem) throw new Error(problem);
    }
    const schedule = scheduleFromRecord({ ...input, prompt, title: titleOf(prompt), id: randomUUID(), createdAt: this.now(), lastRun: null });
    if (!schedule || schedule.threadId === null) throw new Error('A heartbeat goes into a conversation, at a time it can come again at');
    this.list.push(schedule as Schedule & { threadId: string });
    this.touch();
    return schedule;
  }

  /** A conversation is gone: so are its heartbeats. */
  removeFor(threadId: string): void {
    const before = this.list.length;
    this.list = this.list.filter((schedule) => schedule.threadId !== threadId);
    if (this.list.length !== before) this.touch();
  }

  remove(id: string): void {
    const before = this.list.length;
    this.list = this.list.filter((schedule) => schedule.id !== id);
    if (this.list.length !== before) this.touch();
  }

  /** Sends its words now, whatever the clock says; its next time stays what it was. */
  async runNow(id: string): Promise<void> {
    const schedule = this.list.find((candidate) => candidate.id === id);
    if (schedule) await this.run(schedule, this.now());
  }

  /** Sends its words, and keeps how that went among its last runs. */
  private async run(schedule: Schedule & { threadId: string }, now: number): Promise<void> {
    let error: string | null = null;
    try {
      await this.deps.start(schedule);
    } catch (problem) {
      error = problem instanceof Error ? problem.message : String(problem);
      console.warn(`[schedules] “${schedule.title}” could not be started:`, problem);
    }
    schedule.history = [{ at: now, error }, ...(schedule.history ?? [])].slice(0, SCHEDULE_HISTORY_MAX);
    this.touch();
  }

  /** Starts what is due, and sets the timer to the next time anything is. */
  async tick(): Promise<void> {
    const now = this.now();
    for (const schedule of [...this.list]) {
      // (A start that was missed too long ago is simply not made: the rule's next time is the next one ahead.)
      if (dueAt(schedule, now) === null) continue;
      schedule.lastRun = now;
      // Paused: its time goes by, and nothing is made.
      if (schedule.paused) continue;
      await this.run(schedule, now);
    }
    this.touch();
  }

  private touch(): void {
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, schedules: [...this.list, ...this.dormant] }));
    this.deps.changed?.(this.views());
    this.arm();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.list.length === 0) return;
    const now = this.now();
    const first = Math.min(...this.list.map((schedule) => nextRun(schedule, Math.max(now, schedule.lastRun ?? 0))));
    // A timer cannot be set further ahead than 24 days: it wakes earlier and is set again.
    this.timer = setTimeout(() => void this.tick().catch(() => undefined), Math.min(Math.max(0, first - now) + 250, 2 ** 31 - 1));
    this.timer.unref();
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.saver.flush();
  }
}
