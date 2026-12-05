// Telling a sideways swipe from wheel events.
//
// Two fingers moved sideways on a trackpad arrive as a run of wheel events: the fingers' own
// movement first, then the system's momentum, which keeps sending smaller and smaller steps
// for up to a second after the fingers have left. One swipe is one step to the space beside
// the open one, however long its tail is. So the reader answers once per swipe, and tells a
// second swipe that begins over the tail of the first from that tail: the pace has to fall
// and then pick up again.
//
// It knows nothing of the page: it is given what each event says (how far sideways, how far
// up or down, when) and answers 1 (to the next: the fingers went left), -1 (to the one
// before) or 0.

export interface SwipeTuning {
  /** How far sideways (px) the fingers have to go. */
  distance: number;
  /** How many times farther sideways than up or down. */
  dominance: number;
  /** Silence this long (ms) ends a swipe and its tail. */
  pause: number;
}

export const SWIPE: SwipeTuning = { distance: 60, dominance: 2, pause: 180 };

export class SwipeReader {
  private last = Number.NEGATIVE_INFINITY;
  private x = 0;
  private y = 0;
  /** null while it is open what this run of events is; 0 once it is an up-and-down scroll; 1 or -1 once it has answered. */
  private said: -1 | 0 | 1 | null = null;
  /** The pace (px per ms, smoothed) since the answer, with its highest and lowest. */
  private pace = 0;
  private peak = 0;
  private low = 0;
  private readonly tuning: SwipeTuning;

  constructor(tuning: SwipeTuning = SWIPE) {
    this.tuning = tuning;
  }

  /** One wheel event: `dx` and `dy` in px, `time` in ms. */
  feed(dx: number, dy: number, time: number): -1 | 0 | 1 {
    const since = time - this.last;
    // The time one event stands for: unevenly spaced events carry uneven distances at the same pace.
    const dt = Math.min(Math.max(since, 4), 40);
    this.last = time;
    if (since > this.tuning.pause || (this.said !== null && this.beginsAgain(dx, dy, dt))) this.begin();
    if (this.said !== null) return 0;
    this.x += dx;
    this.y += dy;
    const across = Math.abs(this.x);
    const along = Math.abs(this.y);
    if (across >= this.tuning.distance && across >= this.tuning.dominance * along) {
      this.said = this.x > 0 ? 1 : -1;
      this.pace = this.peak = this.low = Math.abs(dx) / dt;
      return this.said;
    }
    // A scroll up or down stays one, whatever its tail drifts to.
    if (along >= this.tuning.distance / 2 && along > across) this.said = 0;
    return 0;
  }

  private begin(): void {
    this.x = 0;
    this.y = 0;
    this.said = null;
  }

  /** Whether this event opens a new swipe although the last one's events have not paused. */
  private beginsAgain(dx: number, dy: number, dt: number): boolean {
    const step = Math.abs(dx);
    // After a scroll up or down: a clear push sideways.
    if (this.said === 0) return step >= 12 && step >= 3 * Math.abs(dy);
    // The fingers turned round.
    if (Math.sign(dx) === -this.said! && step >= 6) return true;
    // Over the tail of the last swipe: the pace fell to half of what it was, and has picked up threefold.
    this.pace = this.pace * 0.5 + (step / dt) * 0.5;
    this.peak = Math.max(this.peak, this.pace);
    this.low = Math.min(this.low, this.pace);
    return this.low <= this.peak * 0.5 && this.pace >= Math.max(0.5, this.low * 3);
  }
}
