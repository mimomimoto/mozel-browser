// The links a launch of Mozel receives, and what happens to them when another instance holds the profile: that
// instance is the primary, and this one hands it every link and quits.
//
// With launches through LaunchServices on macOS:
// - Links arrive as `open-url` events, never in argv, and not all at once: the first 1 to 2 ms before `ready`, the rest
//   of the same launch about 90 ms after it, and more whenever the system sends them while this process lives. So the
//   lock is requested at `ready` with the links received so far; later links are handed on once they stop arriving for
//   a moment (`HAND_ON_SETTLE_MS`), and once more before quitting.
// - Requesting the lock consumes whatever Apple Event is waiting at that instant: Chromium's process singleton on the
//   Mac (`WaitForAndForwardOpenURLEvent`) takes it, forwards it to the primary if it is a link, and then reports the
//   primary as notified without sending this launch's message (the primary logs "Invalid socket message (wrong
//   length)"). Requested mid-launch, the lock carries none of the list: only the waiting link is forwarded, and the
//   links gathered before it are lost. Hence: no request while links are arriving, every request carries the whole list
//   under this launch's id, the list is sent once more before quitting, and the primary takes each entry once
//   (`HandedLinks`).
//
// On Windows and Linux the lock is requested at once and a launch that does not get it quits at once: nothing arrives
// later there, and the lock's answer is the primary's own.

import { isExternalUrl, urlsInArgv } from './external.ts';

/** The most links in one launch's list, sent and read: a second launch carries what was clicked. */
export const HANDED_MAX_URLS = 32;
/** How long after the last link a handing-over launch sends its list (macOS): one launch's links arrive within a few ms. */
export const HAND_ON_SETTLE_MS = 100;
/** How long a launch that handed its links over waits for another before quitting (macOS); each link restarts the wait. */
export const HAND_ON_QUIET_MS = 500;
/** The longest it waits, however many links keep arriving. */
export const HAND_ON_LONGEST_MS = 5_000;
/** How many second launches' lists the primary remembers. */
const REMEMBERED_STARTS = 16;

/** What a launch hands to the primary (`additionalData`): its id and every link it received so far, in order. */
export interface HandOver {
  id: string;
  urls: string[];
}

/**
 * A second launch's hand-over as the primary reads it: an id of up to 64 letters, digits, `_` or `-`, and an array of
 * links under `urls`, of which the first HANDED_MAX_URLS are read; a non-web entry is skipped but keeps its index.
 * Anything else is not a hand-over.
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

/** Links second launches hand to the primary; each entry of a launch's list is taken once, however often it arrives. */
export class HandedLinks {
  private readonly opened = new Map<string, Set<number>>();

  /**
   * The links of one second-launch message to open now, in order. A launch that hands nothing over (an older build) is
   * read from its command line. Null when the message only repeats entries taken before.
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
  /** This launch's id in its hand-overs. */
  id: string;
  /** The links on this launch's command line (Windows, Linux, or a launch from a terminal). */
  argv: string[];
  /** Requests the single-instance lock, handing `handOver` to the holder; true when this launch now holds it. */
  lock: (handOver: HandOver) => boolean;
  /** This launch is the primary and continues starting. Called once, before the first `open`. */
  primary: () => void;
  /** A link for this launch to open (it holds the lock). */
  open: (url: string) => void;
  /** Another launch holds the lock and has every link: this one quits. */
  quit: () => void;
  /** Runs `fn` after `ms`; returns a cancel function. */
  after: (ms: number, fn: () => void) => () => void;
  now: () => number;
  /** How long after the last link the list is handed on (macOS). */
  settleMs: number;
  /**
   * How long to wait for another link before quitting (macOS); then the list is sent once more. 0: quit at once without a
   * second send (Windows and Linux, where no link arrives later and the lock's answer is the primary's own).
   */
  quietMs: number;
  /** The longest wait. */
  longestMs: number;
  /** Called when a link no longer fits in the list. */
  dropped?: (url: string) => void;
}

/**
 * gathering: the launch's links are arriving (before the lock is requested). primary: this launch is the primary.
 * handing: another launch is, and has what was gathered; later links are handed on once they stop arriving.
 * ended: this launch is quitting.
 */
type LaunchPhase = 'gathering' | 'primary' | 'handing' | 'ended';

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

  /** A link the system gave this launch. */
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
    // Already quitting: hand the list on at once, while the process is still alive to do it.
    else if (this.phase === 'ended') this.deps.lock(this.handOver());
  }

  /** The launch's links are in: request the lock, carrying them. */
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

  /** Schedules the next step while handing: the list shortly after a link, the end once none has come for a while. */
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

  /** Hands the list on; if the holder quit meanwhile, this launch now holds the lock and becomes the primary. */
  private send(): boolean {
    if (!this.deps.lock(this.handOver())) return false;
    this.become();
    return true;
  }

  private end(): void {
    if (this.phase !== 'handing') return;
    this.stopTimers();
    // Send the list once more: a request answered without being sent (see the top of this file) goes through now.
    if (this.deps.quietMs > 0 && this.links.length > 0 && this.send()) return;
    this.phase = 'ended';
    this.deps.quit();
  }

  private stopTimers(): void {
    for (const cancel of this.timers.splice(0)) cancel();
  }

  /** Becomes the primary: every link this launch received is opened here. */
  private become(): void {
    this.stopTimers();
    this.phase = 'primary';
    this.deps.primary();
    for (const url of this.links) this.deps.open(url);
  }
}
