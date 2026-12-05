// The links a start of Mozel is given, and what becomes of them when another start holds the profile. That start is
// Mozel: this one hands it every link and ends.
//
// With launches through LaunchServices on macOS:
// - The links come as `open-url` events, never in argv, and not all at once: the first one 1 to 2 ms before `ready`,
//   the others of the same launch about 90 ms after it, and any more whenever the system sends them while this
//   process lives. So the lock is asked for at `ready`, carrying the links that are in; the links that come after it
//   are handed on once they have stopped coming for a moment (`HAND_ON_SETTLE_MS`), and once more before the end.
// - Asking for the lock does something with whatever Apple Event is waiting at that instant: Chromium's process
//   singleton on the Mac (`WaitForAndForwardOpenURLEvent`) takes it, forwards it to the other start if it is a link,
//   and then reports that start as told without sending it this start's message (the other start logs "Invalid
//   socket message (wrong length)"). Asked for in the middle of a launch's links, the lock carries none of the list:
//   only the link waiting at that instant is forwarded, and the links gathered before it are lost.
//   Hence: no asking while links are coming in, every request carries the whole list under an id of this start's,
//   the list goes once more before the start ends, and Mozel takes each entry of a list once (`HandedLinks`).
//
// On Windows and Linux the lock is asked for at once and a start that does not get it ends at once: nothing waits
// there, and the answer is the other start's own.

import { isExternalUrl, urlsInArgv } from './external.ts';

/** At most this many links go in one start's list, and are read from one: a second start carries what was clicked. */
export const HANDED_MAX_URLS = 32;
/** How long after the last link a start that is handing over sends its list (macOS): the links of one launch come within a few ms of each other. */
export const HAND_ON_SETTLE_MS = 100;
/** How long a start that handed its links over waits for one more before it ends (macOS); each link starts the wait again. */
export const HAND_ON_QUIET_MS = 500;
/** How long it waits at most, however many links keep coming. */
export const HAND_ON_LONGEST_MS = 5_000;
/** How many second starts Mozel remembers the lists of. */
const REMEMBERED_STARTS = 16;

/** What a start hands to Mozel (`additionalData`): its id, and every link it was given so far, in order. */
export interface HandOver {
  id: string;
  urls: string[];
}

/**
 * A second start's hand-over as Mozel reads it: an id of up to 64 letters, digits, `_` or `-`, and an array of links
 * under `urls`, of which the first HANDED_MAX_URLS are read; an entry that is not a web address is passed over and
 * keeps its place. Anything else is no hand-over.
 */
export function readHandOver(data: unknown): { id: string; links: Array<{ index: number; url: string }> } | null {
  if (typeof data !== 'object' || data === null) return null;
  const { id, urls } = data as { id?: unknown; urls?: unknown };
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || !Array.isArray(urls)) return null;
  const links: Array<{ index: number; url: string }> = [];
  urls.slice(0, HANDED_MAX_URLS).forEach((url: unknown, index) => {
    if (typeof url === 'string' && isExternalUrl(url)) links.push({ index, url });
  });
  return { id, links };
}

/** The links second starts hand to Mozel, each entry of a start's list taken once, however often the list comes. */
export class HandedLinks {
  private readonly opened = new Map<string, Set<number>>();

  /**
   * The links of one message of a second start to open now, in order. A start that hands nothing over (an older
   * build) is read by its command line. Null when the message only says again what was taken before.
   */
  take(argv: string[], data: unknown): string[] | null {
    const handed = readHandOver(data);
    if (!handed) return urlsInArgv(argv);
    let opened = this.opened.get(handed.id);
    const known = opened !== undefined;
    if (!opened) {
      opened = new Set();
      this.opened.set(handed.id, opened);
      for (const old of this.opened.keys()) {
        if (this.opened.size <= REMEMBERED_STARTS) break;
        this.opened.delete(old);
      }
    }
    const fresh: string[] = [];
    for (const { index, url } of handed.links) {
      if (opened.has(index)) continue;
      opened.add(index);
      fresh.push(url);
    }
    return known && fresh.length === 0 ? null : fresh;
  }
}

export interface LaunchLinksDeps {
  /** This start's id in its hand-overs. */
  id: string;
  /** The links on this start's command line (Windows, Linux; a start from a terminal). */
  argv: string[];
  /** Asks for the single-instance lock, handing `handOver` to the start that holds it: true when this start holds it now. */
  lock: (handOver: HandOver) => boolean;
  /** This start is Mozel: it goes on starting. Called once, before the first `open`. */
  primary: () => void;
  /** A link for this start to open (it holds the lock). */
  open: (url: string) => void;
  /** Another start holds the lock and was handed every link: this one ends. */
  quit: () => void;
  /** Runs `fn` after `ms`; returns what cancels it. */
  after: (ms: number, fn: () => void) => () => void;
  now: () => number;
  /** How long after the last link the list is handed on (macOS). */
  settleMs: number;
  /**
   * How long to wait for one more link before ending (macOS); then the list goes once more. 0: end at once, with no
   * second sending (Windows and Linux, where no link comes later and the lock's answer is the other start's own).
   */
  quietMs: number;
  /** How long to wait at most. */
  longestMs: number;
  /** Said when a link does not fit in the list any more. */
  dropped?: (url: string) => void;
}

/**
 * gathering: the launch's links are coming in (before the lock is asked for). primary: this start is Mozel.
 * handing: another start is, and was handed what was gathered; later links are handed on once they stop coming.
 * ended: this start is quitting.
 */
export type LaunchPhase = 'gathering' | 'primary' | 'handing' | 'ended';

export class LaunchLinks {
  private phase: LaunchPhase = 'gathering';
  private readonly links: string[];
  private timers: Array<() => void> = [];
  private handingSince = 0;
  private readonly deps: LaunchLinksDeps;

  constructor(deps: LaunchLinksDeps) {
    this.deps = deps;
    this.links = urlsInArgv(deps.argv).slice(0, HANDED_MAX_URLS);
  }

  get state(): LaunchPhase {
    return this.phase;
  }

  /** A link the system gave this start. */
  link(url: string): void {
    if (!isExternalUrl(url)) return;
    if (this.phase === 'primary') {
      this.deps.open(url);
      return;
    }
    if (this.links.length >= HANDED_MAX_URLS) {
      this.deps.dropped?.(url);
      return;
    }
    this.links.push(url);
    if (this.phase === 'handing') this.schedule(true);
    // Quitting already: the list is handed on at once, as long as the process lives to do it.
    else if (this.phase === 'ended') this.deps.lock(this.handOver());
  }

  /** The launch's links are in: the lock is asked for, carrying them. */
  launched(): void {
    if (this.phase !== 'gathering') return;
    if (this.deps.lock(this.handOver())) {
      this.become();
      return;
    }
    this.phase = 'handing';
    this.handingSince = this.deps.now();
    this.schedule(false);
  }

  private handOver(): HandOver {
    return { id: this.deps.id, urls: [...this.links] };
  }

  /** What comes next while handing: the list a moment after a link came, the end when none has come for a while. */
  private schedule(linkCame: boolean): void {
    this.stopTimers();
    const left = this.deps.longestMs - (this.deps.now() - this.handingSince);
    const quiet = Math.min(this.deps.quietMs, left);
    if (quiet <= 0) {
      this.end();
      return;
    }
    if (linkCame && this.deps.settleMs < quiet) this.timers.push(this.deps.after(this.deps.settleMs, () => void (this.phase === 'handing' && this.send())));
    this.timers.push(this.deps.after(quiet, () => this.end()));
  }

  /** The list is handed on; if the start that held the lock ended meanwhile, this one holds it now and is Mozel. */
  private send(): boolean {
    if (!this.deps.lock(this.handOver())) return false;
    this.become();
    return true;
  }

  private end(): void {
    if (this.phase !== 'handing') return;
    this.stopTimers();
    // The list once more: a request that was answered without being sent (see the head of this file) is sent now.
    if (this.deps.quietMs > 0 && this.links.length > 0 && this.send()) return;
    this.phase = 'ended';
    this.deps.quit();
  }

  private stopTimers(): void {
    for (const cancel of this.timers.splice(0)) cancel();
  }

  /** Mozel now: every link this start was given is opened here. */
  private become(): void {
    this.stopTimers();
    this.phase = 'primary';
    this.deps.primary();
    for (const url of this.links) this.deps.open(url);
  }
}
