// Recognising a sideways swipe from wheel events.
//
// A two-finger sideways swipe on a trackpad arrives as a run of wheel events: the fingers' own
// movement, then the system's momentum, which sends smaller and smaller steps for up to a second
// after the fingers lift. One swipe is one step to the neighbouring space, however long its tail.
// So the reader answers once per swipe, and tells a second swipe that starts over the tail of the
// first by its pace: it has to fall and then pick up again.
//
// It knows nothing of the page: given each event's sideways and vertical distance and time, it
// answers 1 (next: the fingers went left), -1 (previous) or 0.

interface SwipeTuning {
  /** Sideways distance (px) the fingers have to travel. */
  distance: number;
  /** How many times farther sideways than vertically. */
  dominance: number;
  /** A pause this long (ms) ends a swipe and its tail. */
  pause: number;
}

const SWIPE: SwipeTuning = { distance: 60, dominance: 2, pause: 180 };

export class SwipeReader {
  private last = Number.NEGATIVE_INFINITY;
  private x = 0;
  private y = 0;
  /** null while this run is undecided; 0 once it is a vertical scroll; 1 or -1 once it has answered. */
  private said: -1 | 0 | 1 | null = null;
  /** The pace (px per ms, smoothed) since the answer, with its maximum and minimum. */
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
    // The time one event covers: unevenly spaced events carry uneven distances at the same pace.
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
    // A vertical scroll stays one, wherever its tail drifts.
    if (along >= this.tuning.distance / 2 && along > across) this.said = 0;
    return 0;
  }

  private begin(): void {
    this.x = 0;
    this.y = 0;
    this.said = null;
  }

  /** Whether this event starts a new swipe although the last one's events have not paused. */
  private beginsAgain(dx: number, dy: number, dt: number): boolean {
    const step = Math.abs(dx);
    // After a vertical scroll: a clear push sideways.
    if (this.said === 0) return step >= 12 && step >= 3 * Math.abs(dy);
    // The fingers reversed direction.
    if (Math.sign(dx) === -this.said! && step >= 6) return true;
    // Over the last swipe's tail: the pace fell to half its peak, then rose threefold.
    this.pace = this.pace * 0.5 + (step / dt) * 0.5;
    this.peak = Math.max(this.peak, this.pace);
    this.low = Math.min(this.low, this.pace);
    return this.low <= this.peak * 0.5 && this.pace >= Math.max(0.5, this.low * 3);
  }
}
