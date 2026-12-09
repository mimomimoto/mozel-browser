// A page that could not be loaded because the network was gone loads again by itself once it is back, as Chrome's
// error pages do (its auto-reload). Mozel draws its own card over a failed page ("Can't reach …", Retry), and Chromium's
// own error page under it never retries in Electron: a link followed while the Mac was offline, waking from sleep or
// changing networks kept the card after the connection had returned, until the user pressed Retry.
//
// What is retried: a failed main-frame load whose error says the network was in the way (offline, the network changed,
// a name that could not be resolved, a connection that broke or timed out), of a GET (a form that was posted is never
// sent again by itself), while the tab still shows that failure. When: the moment the system says it is online again,
// and while it already says so (a failure in the middle of a network change, a DNS server not ready after a wake) on
// Chrome's schedule of 1 s, 5 s, 30 s, 1 min, 5 min, 10 min, then every 30 min. Only a tab the user can see is reloaded;
// one out of sight waits until it is shown. Nothing here listens on the network: the
// system's word is `net.isOnline()`, asked once a second while a failed page waits.

/** Chromium's net errors that mean the network was not there (net/base/net_error_list.h). */
export const CONNECTIVITY_ERRORS: ReadonlySet<number> = new Set([
  -7, // TIMED_OUT
  -12, // NETWORK_IO_SUSPENDED (the system slept)
  -15, // SOCKET_NOT_CONNECTED
  -21, // NETWORK_CHANGED
  -100, // CONNECTION_CLOSED
  -101, // CONNECTION_RESET
  -104, // CONNECTION_FAILED
  -105, // NAME_NOT_RESOLVED
  -106, // INTERNET_DISCONNECTED
  -109, // ADDRESS_UNREACHABLE
  -118, // CONNECTION_TIMED_OUT
  -130, // PROXY_CONNECTION_FAILED
  -137, // NAME_RESOLUTION_FAILED
]);

/** Chrome's auto-reload delays (components/error_page/content/browser/net_error_auto_reloader.cc), in ms; the last repeats. */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000, 60_000, 300_000, 600_000, 1_800_000];

/** How often the system's word on the network is asked while a failed page waits. */
export const TICK_MS = 1_000;

export interface ReconnectDeps {
  /** The system's word: is there a network (`net.isOnline()`). */
  isOnline: () => boolean;
  /**
   * Where the tab stands: still showing the failure of this address, loading (a retry or anything else: wait for how it
   * ends), or past it (another page, or closed).
   */
  standing: (itemId: string, url: string) => 'failed' | 'loading' | 'past';
  /** Whether the user can see the tab now (in front in a shown window, in a split, or in a window of its own). */
  isShown: (itemId: string) => boolean;
  /** Loads the failed page again. */
  retry: (itemId: string) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

interface Waiting {
  url: string;
  /** How many retries were made for this address (the next delay is RETRY_DELAYS_MS[attempts]). */
  attempts: number;
  /** When the next retry is due while the system says it is online. */
  dueAt: number;
  /** The system said it was offline since the failure: its coming back is a retry at once. */
  sawOffline: boolean;
}

export class ReconnectWatch {
  private readonly waiting = new Map<string, Waiting>();
  private timer: unknown = null;
  private readonly now: () => number;
  private readonly every: (fn: () => void, ms: number) => unknown;
  private readonly stopEvery: (handle: unknown) => void;

  private readonly deps: ReconnectDeps;

  constructor(deps: ReconnectDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.stopEvery = deps.clearInterval ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  }

  /** A main-frame load failed. `method` is the request's (null when not known: taken as a GET, as a link is). */
  failed(itemId: string, code: number, url: string, method: string | null): void {
    if (!CONNECTIVITY_ERRORS.has(code) || (method !== null && method.toUpperCase() !== 'GET') || !/^https?:\/\//i.test(url)) {
      this.forget(itemId);
      return;
    }
    const before = this.waiting.get(itemId);
    // A retry of the same address that failed again goes on down the schedule; another address starts it anew.
    const attempts = before?.url === url ? before.attempts : 0;
    this.waiting.set(itemId, { url, attempts, dueAt: this.now() + delayAfter(attempts), sawOffline: (before?.url === url && before.sawOffline) || !this.deps.isOnline() });
    this.timer ??= this.every(() => this.tick(), TICK_MS);
  }

  /** The tab loaded a page, or went away: nothing to retry. */
  forget(itemId: string): void {
    this.waiting.delete(itemId);
    this.idle();
  }

  /** The tabs that wait for the network, for tests. */
  pending(): string[] {
    return [...this.waiting.keys()];
  }

  /** One look: what is due, and shown, loads again. */
  tick(): void {
    const online = this.deps.isOnline();
    const now = this.now();
    for (const [itemId, entry] of [...this.waiting]) {
      const standing = this.deps.standing(itemId, entry.url);
      if (standing === 'past') {
        this.waiting.delete(itemId);
        continue;
      }
      if (standing === 'loading') continue;
      if (!online) {
        entry.sawOffline = true;
        continue;
      }
      if (!entry.sawOffline && now < entry.dueAt) continue;
      if (!this.deps.isShown(itemId)) continue;
      // Back online after the system said offline: the schedule starts again from its first step.
      if (entry.sawOffline) entry.attempts = 0;
      entry.sawOffline = false;
      entry.attempts += 1;
      entry.dueAt = now + delayAfter(entry.attempts);
      this.deps.retry(itemId);
    }
    this.idle();
  }

  private idle(): void {
    if (this.waiting.size > 0 || this.timer === null) return;
    this.stopEvery(this.timer);
    this.timer = null;
  }
}

/** The wait before the retry that follows `attempts` retries. */
export function delayAfter(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)]!;
}

/**
 * The method of the last main-frame request of each web contents, as the session's request check saw it: Electron does
 * not say in `did-fail-load` whether a POST failed, and a posted form must never be sent again by itself.
 */
const mainFrameMethods = new Map<number, string>();

export function noteMainFrameRequest(details: { resourceType: string; method: string; webContentsId?: number }): void {
  if (details.resourceType !== 'mainFrame' || details.webContentsId === undefined) return;
  mainFrameMethods.set(details.webContentsId, details.method);
}

export function mainFrameMethod(webContentsId: number): string | null {
  return mainFrameMethods.get(webContentsId) ?? null;
}

export function forgetMainFrameMethod(webContentsId: number): void {
  mainFrameMethods.delete(webContentsId);
}
