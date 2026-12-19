// When to ask Claude Code for the plan's usage (`get_usage`). Shared by the Claude driver (a child of
// Mozel) and the kept driver (a program in the keeper, which asks nothing by itself).

import type { UsageReport } from '../../shared/agent.ts';

/**
 * Minimum intervals between asks: after a turn, when the meter's detail is opened, when the meter is pressed,
 * and the delay after a usage window the program named resets.
 */
const USAGE_AFTER_TURN_MS = 3 * 60_000;
const USAGE_ON_OPEN_MS = 20_000;
const USAGE_ON_PRESS_MS = 2_000;
const USAGE_RESET_SLACK_MS = 5_000;

export class UsageRules {
  private at = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When each usage window resets, by its key. */
  private readonly resets = new Map<string, number>();
  private stopped = false;
  private readonly ask: () => boolean;

  /** `ask` sends the request, or returns false when it cannot (refused, or the program is gone). */
  constructor(ask: () => boolean) {
    this.ask = ask;
  }

  /** The handshake was answered (or a keeper run was resumed): ask at once. */
  handshake(): boolean {
    return this.try(0);
  }

  turnEnded(): boolean {
    return this.try(USAGE_AFTER_TURN_MS);
  }

  /** The user opened the meter's detail (`press`: pressed the meter). */
  opened(press: boolean): boolean {
    return this.try(press ? USAGE_ON_PRESS_MS : USAGE_ON_OPEN_MS);
  }

  /** A usage report: schedules the next ask shortly after the first named window resets. */
  report(report: UsageReport): void {
    if (report.whole) this.resets.clear();
    for (const window of report.windows) if (window.resetsAt !== null) this.resets.set(window.key, window.resetsAt);
    this.clearTimer();
    const now = Date.now();
    const next = Math.min(...[...this.resets.values()].filter((at) => at > now));
    if (!Number.isFinite(next) || this.stopped) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.try(0);
      },
      Math.min(next - now + USAGE_RESET_SLACK_MS, 2 ** 31 - 1),
    );
    this.timer.unref?.();
  }

  /** Drops the reset timer (the keeper connection was lost; it asks again on reconnect). */
  rest(): void {
    this.clearTimer();
    this.resets.clear();
  }

  /** Stops all asks (the program ended, was stopped or refused, or Mozel let go of it). */
  stop(): void {
    this.stopped = true;
    this.rest();
  }

  private try(gap: number): boolean {
    if (this.stopped) return false;
    const now = Date.now();
    if (now - this.at < gap) return false;
    if (!this.ask()) return false;
    this.at = now;
    return true;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
