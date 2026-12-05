// The icon each site last showed, by its host, so that ⌘T's history and suggestions can show the site's icon. Kept when
// a page that is not private shows its icon (main/tabs.ts), on disk in the profile, as small data addresses (the ones
// Mozel already makes of a page's icon); the oldest go past ICONS_KEPT.

import { readFileSync } from 'node:fs';

/** How many sites' icons are kept. */
const ICONS_KEPT = 600;
/** An icon larger than this (as a data address) is not kept. */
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

  /** The icon of the site of an address, if one was seen. */
  of(url: string): string | undefined {
    const host = hostOf(url);
    return host ? this.icons.get(host) : undefined;
  }

  /** A site showed this icon (a data address); kept for its host, the newest last. */
  set(url: string, icon: string): void {
    const host = hostOf(url);
    if (!host || !icon.startsWith('data:image/') || icon.length > ICON_MAX || this.icons.get(host) === icon) return;
    this.icons.delete(host);
    this.icons.set(host, icon);
    while (this.icons.size > ICONS_KEPT) this.icons.delete(this.icons.keys().next().value as string);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save(Object.fromEntries(this.icons));
    }, 2_000);
    this.timer.unref?.();
  }
}
