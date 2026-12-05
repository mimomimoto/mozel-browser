// One page's runs of wheel events (shared/page-swipe.ts): the page's script is asked while a run is
// undecided; what it says moves the cue at the page's edge, and a swipe that leaves the page goes back or
// forward once.
//
// Kept in the main process because a run outlives the page it began on: the page a swipe leads to is a new
// document whose script knows nothing of the run, and the tail of the run (the system's momentum, up to a
// second) would be a swipe of its own there. So the run is kept here, by the times of its events, and the
// script's answer counts once in it.

import { PAGE_SWIPE, PAGE_SWIPE_ASK_MS, cueFor, readSwipeLook, type CueSide, type SwipeCue } from '../shared/page-swipe.ts';

/** What draws the cue (main/swipe-cue.ts), for one page. */
export interface CueSink {
  /** The fingers are on their way: `fresh` for the first of a run, which the cue enters with. */
  track(cue: SwipeCue, fresh: boolean): void;
  /** The swipe reached its distance and the page is on its way. */
  armed(side: CueSide): void;
  /** The page it led to has come. */
  went(): void;
  /** The run ended before its distance, turned into something else, or had nowhere to go. */
  fall(): void;
}

export interface SwipeRunDeps {
  /** Asks the page's script (`PAGE_SWIPE_ASK`); a page on its way between documents may not answer. */
  ask: () => Promise<unknown>;
  history: () => { back: boolean; forward: boolean };
  go: (way: -1 | 1) => void;
  cue: CueSink | null;
  now?: () => number;
}

/** A swipe that went keeps its cue until the page it led to has come, or this long (ms) at most (a page that asks to be kept holds it back). */
export const SWIPE_ARRIVE_MS = 1_000;

export class SwipeRun {
  private readonly deps: SwipeRunDeps;
  private readonly now: () => number;
  private lastWheel = -Infinity;
  /** Which run this is: an answer to an earlier run's question is not this run's. */
  private run = 0;
  /** The run has taken its step (or had none to take): the rest of it is the business of the page it led to. */
  private stepped = false;
  /** The script said the run is decided: it is asked no more. */
  private decided = false;
  /** The run ended (a pause): only a step its last answer names is still taken. */
  private over = false;
  /** A cue follows the fingers. */
  private showing = false;
  /** A cue that went waits for the page it led to. */
  private going = false;
  private gone = false;
  private asking: ReturnType<typeof setTimeout> | null = null;
  private ending: ReturnType<typeof setTimeout> | null = null;
  private arriving: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: SwipeRunDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** A wheel event went to the page. */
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

  /** The page's main frame committed a navigation (a new document, or a step in its own history). */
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

  /** The swipe went its distance: one step, if there is a page that way. */
  private step(way: -1 | 1): void {
    this.stepped = true;
    const side: CueSide = way < 0 ? 'back' : 'forward';
    const history = this.deps.history();
    if (!(way < 0 ? history.back : history.forward)) {
      this.drop();
      return;
    }
    // A flick can go its distance before it was first asked about: the cue still comes, armed at once.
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

  /** The cue that followed the fingers goes back where it came from. */
  private drop(): void {
    if (!this.showing) return;
    this.showing = false;
    this.deps.cue?.fall();
  }
}
