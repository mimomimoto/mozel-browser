// Tracker and ad blocking without a dependency: a built-in list of the hosts that account for most third-party
// tracking. Requests to a blocked host are cancelled in `webRequest.onBeforeRequest`; main-frame navigations are never
// blocked, so the user can always open a site on purpose. Per-page counts feed the site-info popover.

import type { Session } from 'electron';
import { addRequestCheck } from './request-checks.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/** Well-known tracking, advertising and fingerprinting hosts (suffix match: sub.host too). */
export const BUILTIN_HOSTS: readonly string[] = [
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
  /**
   * Hosts and names of filter lists an older build imported: kept in the file as they were, and no longer used to
   * block anything.
   */
  imported?: unknown;
  lists?: unknown;
  /** Sites (page hosts) where blocking is turned off. */
  allowed: string[];
}

export interface BlockerStatus {
  enabled: boolean;
  builtin: number;
  allowed: string[];
  blockedTotal: number;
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
  /** What the file holds of imported lists, written back as it was (not read for blocking). */
  private kept: Pick<Persisted, 'imported' | 'lists'> = {};
  private allowed = new Set<string>();
  private counts = new Map<number, number>(); // webContentsId → blocked requests on the current page
  private total = 0;
  private readonly file: string;
  private readonly sessions = new Set<Session>();
  private readonly pageHostFor: (webContentsId: number) => string | null;

  constructor(options: { file: string; pageHostFor: (webContentsId: number) => string | null }) {
    this.file = options.file;
    this.pageHostFor = options.pageHostFor;
    for (const host of BUILTIN_HOSTS) this.builtin.add(host.split('/')[0]!);
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as Partial<Persisted> | null;
    this.kept = { ...(raw?.imported !== undefined ? { imported: raw.imported } : {}), ...(raw?.lists !== undefined ? { lists: raw.lists } : {}) };
    if (Array.isArray(raw?.allowed)) for (const h of raw.allowed) if (typeof h === 'string') this.allowed.add(h);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * Installs the request filter on a session (shared or private): one check of the session's one listener
   * (main/request-checks.ts), on http and https (the listener is shown WebSockets too, for the door's guard).
   */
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
      if (this.allowed.has(page) || hostMatches(page, this.allowed)) return false;
      // A site's own hosts are never "third-party trackers" for it (e.g. facebook.com loading facebook.net).
      if (sameSite(page, host)) return false;
    }
    if (webContentsId !== undefined) this.counts.set(webContentsId, (this.counts.get(webContentsId) ?? 0) + 1);
    this.total += 1;
    return true;
  }

  /** A new page started in this webContents: its count starts over. */
  resetCount(webContentsId: number): void {
    this.counts.set(webContentsId, 0);
  }

  blockedFor(webContentsId: number): number {
    return this.counts.get(webContentsId) ?? 0;
  }

  isAllowed(pageHost: string): boolean {
    return this.allowed.has(pageHost);
  }

  async setAllowed(pageHost: string, allowed: boolean): Promise<void> {
    if (allowed) this.allowed.add(pageHost);
    else this.allowed.delete(pageHost);
    await this.persist();
  }

  status(): BlockerStatus {
    return { enabled: this.enabled, builtin: this.builtin.size, allowed: [...this.allowed], blockedTotal: this.total };
  }

  private persist(): Promise<void> {
    const data: Persisted = { version: 1, ...this.kept, allowed: [...this.allowed] };
    return writeJsonFileAtomic(this.file, data);
  }
}

/** Same registrable site by a cheap rule: last two labels match (three for two-letter second levels like co.uk). */
export function sameSite(a: string, b: string): boolean {
  const site = (host: string) => {
    const parts = host.split('.');
    const n = parts.length >= 3 && parts[parts.length - 2]!.length <= 3 && parts[parts.length - 1]!.length === 2 ? 3 : 2;
    return parts.slice(-n).join('.');
  };
  return site(a) === site(b);
}
