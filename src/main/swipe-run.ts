// Tracks one page's runs of wheel events. While a run is undecided the page's script is asked; its answer moves
// the cue at the page's edge, and a swipe past the distance goes back or forward once.
//
// This lives in the main process because a run outlives its page: the next document's script knows nothing of the
// run, and the run's tail (system momentum, up to a second) would count as a new swipe there. The run is tracked
// here by event times, and the script's answer counts once per run.

import { PAGE_SWIPE, PAGE_SWIPE_ASK_MS, cueFor, readSwipeLook, type CueSide, type SwipeCue } from '../shared/page-swipe.ts';

/** Draws the cue (main/swipe-cue.ts) for one page. */
export interface CueSink {
  /** The fingers are moving. `fresh` marks the first event of a run, which the cue enters with. */
  track(cue: SwipeCue, fresh: boolean): void;
  /** The swipe reached its distance and navigation started. */
  armed(side: CueSide): void;
  /** The destination page committed. */
  went(): void;
  /** The run ended short of its distance, became something else, or had nowhere to go. */
  fall(): void;
}

interface SwipeRunDeps {
  /** Asks the page's script (`PAGE_SWIPE_ASK`). A page between documents may not answer. */
  ask: () => Promise<unknown>;
  history: () => { back: boolean; forward: boolean };
  go: (way: -1 | 1) => void;
  cue: CueSink | null;
  now?: () => number;
}

/** The longest a cue that went waits for the destination page (ms). A page that delays navigation holds it back. */
export const SWIPE_ARRIVE_MS = 1_000;

export class SwipeRun {
  private readonly deps: SwipeRunDeps;
  private readonly now: () => number;
  private lastWheel = -Infinity;
  /** The current run's number, so an answer to an earlier run is ignored. */
  private run = 0;
  /** The run took its step (or had none to take). The rest of it belongs to the destination page. */
  private stepped = false;
  /** The script said the run is decided, so it is not asked again. */
  private decided = false;
  /** The run ended (a pause). Only a step its last answer names is still taken. */
  private over = false;
  /** A cue is following the fingers. */
  private showing = false;
  /** A cue that went is waiting for the destination page. */
  private going = false;
  private gone = false;
  private asking: ReturnType<typeof setTimeout> | null = null;
  private ending: ReturnType<typeof setTimeout> | null = null;
  private arriving: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: SwipeRunDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  wheel(): void {
    if (this.gone) return;
    const now = this.now();
    if (now - this.lastWheel > PAGE_SWIPE.pause) this.begin();
    this.lastWheel = now;
    if (this.ending) clearTimeout(this.ending);
    this.ending = setTimeout(() => this.end(), PAGE_SWIPE.pause);
    if (this.asking || this.decided || this.stepped) return;
    this.asking = setTimeout(() => this.ask(), PAGE_SWIPE_ASK_MS);
  }

  /** The main frame committed a navigation (a new document or a history step). */
  arrived(): void {
    if (!this.going) return;
    this.going = false;
    if (this.arriving) clearTimeout(this.arriving);
    this.arriving = null;
    this.deps.cue?.went();
  }

  /** The page is gone: nothing more is asked or shown for it. */
  dispose(): void {
    this.gone = true;
    for (const timer of [this.asking, this.ending, this.arriving]) if (timer) clearTimeout(timer);
    this.asking = this.ending = this.arriving = null;
    if (this.showing || this.going) this.deps.cue?.fall();
    this.showing = this.going = false;
    this.run += 1;
  }

  private begin(): void {
    this.run += 1;
    this.stepped = false;
    this.decided = false;
    this.over = false;
  }

  private end(): void {
    this.ending = null;
    this.over = true;
    this.drop();
  }

  private ask(): void {
    this.asking = null;
    const run = this.run;
    void this.deps.ask().then(
      (value) => this.answer(run, value),
      () => undefined,
    );
  }

  private answer(run: number, value: unknown): void {
    if (run !== this.run || this.stepped) return;
    const look = readSwipeLook(value);
    if (!look) return;
    if (look.phase !== 'open') this.decided = true;
    if (look.way !== 0) {
      this.step(look.way);
      return;
    }
    if (this.over) return;
    const cue = cueFor(look, this.deps.history());
    if (!cue) {
      this.drop();
      return;
    }
    this.deps.cue?.track(cue, !this.showing);
    this.showing = true;
  }

  /** The swipe went its distance: one history step, if there is one that way. */
  private step(way: -1 | 1): void {
    this.stepped = true;
    const side: CueSide = way < 0 ? 'back' : 'forward';
    const history = this.deps.history();
    if (!(way < 0 ? history.back : history.forward)) {
      this.drop();
      return;
    }
    // A flick can reach its distance before the first answer: the cue still shows, armed at once.
    if (!this.showing) this.deps.cue?.track({ side, progress: 1, blocked: false }, true);
    this.showing = false;
    this.going = true;
    this.deps.cue?.armed(side);
    this.deps.go(way);
    if (this.arriving) clearTimeout(this.arriving);
    this.arriving = setTimeout(() => {
      this.arriving = null;
      if (!this.going) return;
      this.going = false;
      this.deps.cue?.fall();
    }, SWIPE_ARRIVE_MS);
  }

  /** The cue that followed the fingers slides back. */
  private drop(): void {
    if (!this.showing) return;
    this.showing = false;
    this.deps.cue?.fall();
  }
}
