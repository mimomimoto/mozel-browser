// Tracker and ad blocking from a built-in host list. Requests to a blocked host are cancelled in
// `webRequest.onBeforeRequest`, or by the engine from the same list (`rules`, main/request-path.ts) while an extension
// needs its request path; main-frame navigations are never blocked, so a site can always be opened on purpose. Per-page
// counts feed the site-info popover.

import type { Session } from 'electron';
import { cheapSite } from '../shared/own-rules.ts';
import { addRequestCheck, standsAside } from './request-checks.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/** Well-known tracking, advertising and fingerprinting hosts (suffix match: sub.host too). */
const BUILTIN_HOSTS: readonly string[] = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'adservice.google.com',
  'pagead2.googlesyndication.com',
  'connect.facebook.net',
  'facebook.net',
  'pixel.facebook.com',
  'an.facebook.com',
  'ads.linkedin.com',
  'px.ads.linkedin.com',
  'snap.licdn.com',
  'analytics.twitter.com',
  'static.ads-twitter.com',
  'ads-twitter.com',
  'ads.yahoo.com',
  'analytics.yahoo.com',
  'bat.bing.com',
  'clarity.ms',
  'scorecardresearch.com',
  'quantserve.com',
  'quantcount.com',
  'hotjar.com',
  'hotjar.io',
  'mouseflow.com',
  'fullstory.com',
  'mixpanel.com',
  'segment.io',
  'segment.com',
  'amplitude.com',
  'heapanalytics.com',
  'kissmetrics.com',
  'crazyegg.com',
  'optimizely.com',
  'chartbeat.com',
  'chartbeat.net',
  'parsely.com',
  'newrelic.com',
  'nr-data.net',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'adnxs.com',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'bidswitch.net',
  'casalemedia.com',
  'moatads.com',
  'adsrvr.org',
  'demdex.net',
  'omtrdc.net',
  'everesttech.net',
  'adform.net',
  'smartadserver.com',
  'media.net',
  'sharethrough.com',
  'yieldmo.com',
  'teads.tv',
  'amazon-adsystem.com',
  'branch.io',
  'braze.com',
  'appsflyer.com',
  'adjust.com',
  'bluekai.com',
  'krxd.net',
  'exelator.com',
  'rlcdn.com',
  'agkn.com',
  'tapad.com',
  'zemanta.com',
  'addthis.com',
  'sharethis.com',
  'disqusads.com',
  'cxense.com',
  'onetrust.com',
  'cookielaw.org',
  'trustarc.com',
  'sentry.io',
  'bugsnag.com',
  'yandex.ru/metrika',
  'mc.yandex.ru',
];

interface Persisted {
  version: 1;
  /** Sites (page hosts) where blocking is turned off. */
  allowed: string[];
}

interface BlockerStatus {
  enabled: boolean;
  builtin: number;
  allowed: string[];
  /** Null while the engine does the blocking on the web session: it keeps count of the open pages only. */
  blockedTotal: number | null;
}

function hostMatches(host: string, blocked: ReadonlySet<string>): boolean {
  let h = host;
  for (;;) {
    if (blocked.has(h)) return true;
    const dot = h.indexOf('.');
    if (dot === -1) return false;
    h = h.slice(dot + 1);
    if (!h.includes('.')) return false; // never block a bare TLD
  }
}

export class Blocker {
  private enabled = true;
  private builtin = new Set<string>();
  /** What else the file holds, written back as it was. */
  private kept: Record<string, unknown> = {};
  private allowed = new Set<string>();
  private counts = new Map<number, number>(); // webContentsId → blocked requests on the current page
  private total = 0;
  private readonly file: string;
  private readonly sessions = new Set<Session>();
  private readonly pageHostFor: (webContentsId: number) => string | null;
  private readonly allowedHere: ((webContentsId: number, pageHost: string) => boolean | null) | undefined;

  /** `allowedHere`: what was chosen for a site in the private space of that page alone (main/private-sites.ts), if anything. */
  constructor(options: { file: string; pageHostFor: (webContentsId: number) => string | null; allowedHere?: (webContentsId: number, pageHost: string) => boolean | null }) {
    this.file = options.file;
    this.pageHostFor = options.pageHostFor;
    this.allowedHere = options.allowedHere;
    for (const host of BUILTIN_HOSTS) this.builtin.add(host.split('/')[0]!);
  }

  async load(): Promise<void> {
    const raw = ((await readJsonFile(this.file)) ?? {}) as Partial<Persisted>;
    this.kept = { ...raw };
    if (Array.isArray(raw.allowed)) for (const h of raw.allowed) if (typeof h === 'string') this.allowed.add(h);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Installs the request filter on a session through its one request-checks listener, for http and https. */
  attach(ses: Session): void {
    if (this.sessions.has(ses)) return;
    this.sessions.add(ses);
    addRequestCheck(ses, (details) => /^https?:/i.test(details.url) && this.shouldBlock(details.url, details.resourceType, details.webContentsId));
  }

  shouldBlock(url: string, resourceType: string, webContentsId?: number): boolean {
    if (!this.enabled || resourceType === 'mainFrame') return false;
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return false;
    }
    if (!hostMatches(host, this.builtin)) return false;
    const page = webContentsId === undefined ? null : this.pageHostFor(webContentsId);
    if (page) {
      if (this.isAllowed(page, webContentsId)) return false;
      // A site's own hosts are never "third-party trackers" for it (e.g. facebook.com loading facebook.net).
      if (sameSite(page, host)) return false;
    }
    if (webContentsId !== undefined) this.counts.set(webContentsId, (this.counts.get(webContentsId) ?? 0) + 1);
    this.total += 1;
    return true;
  }

  /** What the engine needs to hold back the same requests (shared/own-rules.ts); null while blocking is off. */
  rules(): { hosts: readonly string[]; allowed: readonly string[] } | null {
    return this.enabled ? { hosts: [...this.builtin], allowed: [...this.allowed] } : null;
  }

  resetCount(webContentsId: number): void {
    this.counts.set(webContentsId, 0);
  }

  blockedFor(webContentsId: number): number {
    return this.counts.get(webContentsId) ?? 0;
  }

  /** Whether trackers are let through on a site: said of it, or of a host it stands under; in a private page, there first. */
  isAllowed(pageHost: string, webContentsId?: number): boolean {
    return (webContentsId === undefined ? null : this.allowedHere?.(webContentsId, pageHost)) ?? hostMatches(pageHost, this.allowed);
  }

  async setAllowed(pageHost: string, allowed: boolean): Promise<void> {
    if (allowed) this.allowed.add(pageHost);
    else for (const host of [...this.allowed]) if (hostMatches(pageHost, new Set([host]))) this.allowed.delete(host);
    await this.persist();
  }

  status(): BlockerStatus {
    return { enabled: this.enabled, builtin: this.builtin.size, allowed: [...this.allowed], blockedTotal: [...this.sessions].some(standsAside) ? null : this.total };
  }

  private persist(): Promise<void> {
    const data: Persisted = { ...this.kept, version: 1, allowed: [...this.allowed] };
    return writeJsonFileAtomic(this.file, data);
  }
}

/** Same registrable site by a cheap rule: last two labels match (three for two-letter second levels like co.uk). */
export function sameSite(a: string, b: string): boolean {
  return cheapSite(a) === cheapSite(b);
}
