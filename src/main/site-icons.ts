// The icon each site last showed, by host, so Cmd+T's history and suggestions can show it. Stored when a non-private page
// shows its icon (tabs.ts), on disk in the profile, as the small data addresses Mozel already makes of page icons; the
// oldest are dropped past ICONS_KEPT.

import { readFileSync } from 'node:fs';

/** How many sites' icons are kept. */
const ICONS_KEPT = 600;
/** An icon larger than this (as a data address) is not stored. */
const ICON_MAX = 24 * 1024;

const hostOf = (url: string): string | null => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
};

export class SiteIcons {
  private readonly icons = new Map<string, string>();
  private readonly save: (icons: Record<string, string>) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(file: string | null, save: (icons: Record<string, string>) => void) {
    this.save = save;
    if (!file) return;
    try {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const [host, icon] of Object.entries(kept)) if (typeof icon === 'string' && icon.startsWith('data:image/') && icon.length <= ICON_MAX) this.icons.set(host, icon);
    } catch {
      /* none yet */
    }
  }

  /** The icon of an address's site, if one was seen. */
  of(url: string): string | undefined {
    const host = hostOf(url);
    return host ? this.icons.get(host) : undefined;
  }

  /** A site showed this icon (a data address); stored for its host as the newest. */
  set(url: string, icon: string): void {
    const host = hostOf(url);
    if (!host || !icon.startsWith('data:image/') || icon.length > ICON_MAX || this.icons.get(host) === icon) return;
    this.icons.delete(host);
    this.icons.set(host, icon);
    while (this.icons.size > ICONS_KEPT) this.icons.delete(this.icons.keys().next().value as string);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.write(), 2_000);
    this.timer.unref?.();
  }

  /** Pages were taken out of the history: a site none of whose pages is left there is named here no longer either. */
  keepOnly(addresses: Iterable<string>): void {
    const left = new Set<string>();
    for (const url of addresses) left.add(hostOf(url) ?? '');
    const gone = [...this.icons.keys()].filter((host) => !left.has(host));
    for (const host of gone) this.icons.delete(host);
    if (gone.length > 0) this.write();
  }

  private write(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.save(Object.fromEntries(this.icons));
  }
}
