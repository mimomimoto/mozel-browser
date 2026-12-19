// A page that failed to load because the network was down reloads by itself once the network is back, like Chrome's
// error-page auto-reload. Mozel draws its own card over a failed page ("Can't reach ...", Retry), and Chromium's error
// page under it never retries in Electron, so without this the card would stay until the user pressed Retry.
//
// What is retried: a failed main-frame GET (a posted form is never resent by itself) whose error means the network was
// in the way (offline, network changed, name not resolved, connection broken or timed out), while the tab still shows
// that failure. Only a visible tab reloads; a hidden one waits until shown. When:
//   - as soon as the system reports online again after it reported offline (`net.isOnline()`, polled once a second);
//   - as soon as the page's own name resolves again after it did not: while the system says online all along (the
//     internet lost behind the Wi-Fi, a resolver that stopped answering, a wake before DNS is ready), a shown failed
//     page's host is looked up every 2 s for the first two minutes, every 5 s up to ten, then every 15 s. Only the name
//     is asked, of the resolver the page itself uses (the tab's session, Chromium's cache left out), never the site, and
//     never when the page goes through a proxy (the proxy resolves its names; asking here would leak them);
//   - otherwise on Chrome's schedule of 1 s, 5 s, 30 s, 1 min, 5 min, 10 min, then every 30 min.
// Without the lookups the schedule alone was all there was while the system said online, and a page that failed for a
// minute's outage waited up to five more minutes after the network returned (ten, then thirty, after longer ones).

/** Chromium's net errors that mean the network was not there (net/base/net_error_list.h). */
const CONNECTIVITY_ERRORS: ReadonlySet<number> = new Set([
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

/**
 * The errors that come before any server was reached: the name did not resolve, or the system had no network at the
 * time. For these a lookup that resolves means the page can be tried now. After the others (a connection that broke or
 * timed out, where the name did resolve) only a lookup that failed and then resolves again says the network came back.
 */
const BEFORE_SERVER: ReadonlySet<number> = new Set([-12, -21, -105, -106, -137]);

/** Chrome's auto-reload delays (components/error_page/content/browser/net_error_auto_reloader.cc), in ms; the last repeats. */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000, 60_000, 300_000, 600_000, 1_800_000];

/** How often the online state is polled while a failed page waits. */
export const TICK_MS = 1_000;

/** How long after a lookup the next one is made, by how long the page has been failing. */
export function lookupDelay(failingMs: number): number {
  if (failingMs < 120_000) return 2_000;
  if (failingMs < 600_000) return 5_000;
  return 15_000;
}

/** What a lookup of the failed page's host found: it resolves, it does not, or it cannot be asked (a proxy is in the way). */
export type Lookup = 'resolves' | 'fails' | 'skip';

interface ReconnectDeps {
  /** The system's online state (`net.isOnline()`). */
  isOnline: () => boolean;
  /**
   * The tab's state: still showing this address's failure, loading (a retry or anything else; wait for the outcome), or
   * past it (another page, or closed).
   */
  standing: (itemId: string, url: string) => 'failed' | 'loading' | 'past';
  /** Whether the tab is visible now (in front in a shown window, in a split, or in a window of its own). */
  isShown: (itemId: string) => boolean;
  /** Reloads the failed page. */
  retry: (itemId: string) => void;
  /** Asks the tab's resolver for the failed address's host (no cache). Without it only the two other ways apply. */
  lookup?: (itemId: string, url: string) => Promise<Lookup>;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

interface Waiting {
  url: string;
  /** Retries made for this address so far (the next delay is RETRY_DELAYS_MS[attempts]). */
  attempts: number;
  /** When the next retry is due while the system reports online. */
  dueAt: number;
  /** The system reported offline since the failure, so coming back online retries at once. */
  sawOffline: boolean;
  /** When this address first failed in a row (lookups space out with it). */
  since: number;
  /** When the next lookup is due. */
  lookupAt: number;
  /** A lookup is under way. */
  looking: boolean;
  /** No lookups for this failure (a proxy is in the way). */
  noLookup: boolean;
  /**
   * The last word on the name is that it does not resolve, so a lookup that resolves retries at once. Until a lookup has
   * answered, the page's own failure before any server says so; after that only lookups do, or a page that keeps failing
   * while its name resolves would be reloaded at every lookup.
   */
  nameDown: boolean;
  /** A lookup has answered since this address began to fail. */
  looked: boolean;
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

  /** A main-frame load failed. `method` is the request's (null when unknown, treated as a GET like a link). */
  failed(itemId: string, code: number, url: string, method: string | null): void {
    if (!CONNECTIVITY_ERRORS.has(code) || (method !== null && method.toUpperCase() !== 'GET') || !/^https?:\/\//i.test(url)) {
      this.forget(itemId);
      return;
    }
    const before = this.waiting.get(itemId);
    const same = before?.url === url;
    const now = this.now();
    // The same address failing again continues down the schedule; another address restarts it.
    const attempts = same ? before.attempts : 0;
    const since = same ? before.since : now;
    this.waiting.set(itemId, {
      url,
      attempts,
      dueAt: now + delayAfter(attempts),
      sawOffline: (same && before.sawOffline) || !this.deps.isOnline(),
      since,
      lookupAt: now + lookupDelay(now - since),
      looking: false,
      noLookup: same && before.noLookup,
      nameDown: same && before.looked ? before.nameDown : BEFORE_SERVER.has(code) || (same && before.nameDown),
      looked: same && before.looked,
    });
    this.timer ??= this.every(() => this.tick(), TICK_MS);
  }

  /** The tab loaded a page or closed: nothing to retry. */
  forget(itemId: string): void {
    this.waiting.delete(itemId);
    this.idle();
  }

  /** The tabs waiting for the network, for tests. */
  pending(): string[] {
    return [...this.waiting.keys()];
  }

  /** One poll: reloads what is due and visible, and looks up the names of the visible pages that wait. */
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
      if (!this.deps.isShown(itemId)) continue;
      // Back online after an offline report: the schedule restarts from its first step.
      if (entry.sawOffline) this.retryNow(itemId, entry, true);
      else if (now >= entry.dueAt) this.retryNow(itemId, entry, false);
      else if (now >= entry.lookupAt) this.look(itemId, entry);
    }
    this.idle();
  }

  private retryNow(itemId: string, entry: Waiting, restart: boolean): void {
    if (restart) entry.attempts = 0;
    entry.sawOffline = false;
    entry.attempts += 1;
    entry.dueAt = this.now() + delayAfter(entry.attempts);
    this.deps.retry(itemId);
  }

  private look(itemId: string, entry: Waiting): void {
    const { lookup } = this.deps;
    if (!lookup || entry.looking || entry.noLookup) return;
    entry.looking = true;
    void lookup(itemId, entry.url)
      .catch((): Lookup => 'fails')
      .then((found) => {
        entry.looking = false;
        const now = this.now();
        entry.lookupAt = now + lookupDelay(now - entry.since);
        // The tab moved on, failed anew (a new entry), or is being retried meanwhile: this answer is not its own any more.
        if (this.waiting.get(itemId) !== entry) return;
        if (found === 'skip') {
          entry.noLookup = true;
          return;
        }
        entry.looked = true;
        if (found === 'fails') {
          entry.nameDown = true;
          return;
        }
        if (!entry.nameDown) return;
        if (!this.deps.isOnline() || !this.deps.isShown(itemId) || this.deps.standing(itemId, entry.url) !== 'failed') return;
        // The name resolves again after it did not: the network is back. Try at once, and the schedule starts over.
        entry.nameDown = false;
        this.retryNow(itemId, entry, true);
      });
  }

  private idle(): void {
    if (this.waiting.size > 0 || this.timer === null) return;
    this.stopEvery(this.timer);
    this.timer = null;
  }
}

/** The delay before the retry that follows `attempts` retries. */
export function delayAfter(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)]!;
}

/**
 * The method of each web contents' last main-frame request, as the session's request check saw it: Electron's
 * `did-fail-load` does not say whether a POST failed, and a posted form must never be resent by itself.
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
