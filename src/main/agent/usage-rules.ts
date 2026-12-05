// When Claude Code is asked for the plan's usage (`get_usage`): the rules both of its sessions keep,
// the Claude driver's own (a program that is Mozel's child) and the kept one's (a program in Mozel's keeper,
// main/agent/kept-driver.ts, whose keeper asks nothing by itself). What asks, and whether it can, is the caller's.

import type { UsageReport } from '../../shared/agent.ts';

/**
 * When the plan's usage is asked again: after a turn at most this often; when the user opens its detail (by the pointer)
 * or presses the meter at most this often; and this long after a window the program named begins anew.
 */
export const USAGE_AFTER_TURN_MS = 3 * 60_000;
export const USAGE_ON_OPEN_MS = 20_000;
export const USAGE_ON_PRESS_MS = 2_000;
export const USAGE_RESET_SLACK_MS = 5_000;

export class UsageRules {
  private at = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When each window the program named begins anew, by its key. */
  private readonly resets = new Map<string, number>();
  private stopped = false;
  private readonly ask: () => boolean;

  /** `ask` sends the request, or says false when it cannot be sent (the program refused it, or is gone). */
  constructor(ask: () => boolean) {
    this.ask = ask;
  }

  /** The program's handshake was answered (or a run of the keeper was taken up again): asked at once. */
  handshake(): boolean {
    return this.try(0);
  }

  turnEnded(): boolean {
    return this.try(USAGE_AFTER_TURN_MS);
  }

  /** The user opened the meter's detail (`press`: pressed it). */
  opened(press: boolean): boolean {
    return this.try(press ? USAGE_ON_PRESS_MS : USAGE_ON_OPEN_MS);
  }

  /** What the program said of the plan: asked again a moment after the first window it named begins anew. */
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

  /** What waits for a window's reset is dropped (the connection to the keeper went: it is asked anew when found again). */
  rest(): void {
    this.clearTimer();
    this.resets.clear();
  }

  /** Nothing is asked any more (the program ended, was stopped or refused, or Mozel lets go of it). */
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
