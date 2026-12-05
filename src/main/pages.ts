// mozel-page:// — the address and the rules of a page an agent made (served by main/protocol.ts). No Electron here,
// so that the rules can be tested as they are.

import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * mozel-page:// — a page an agent made, shown in a tab (as T3 Code's "visual replies"): files of one
 * conversation's folder, served under a key made when the user opens the page, with no network at all. Scripts and
 * styles of the page itself run (charts, tables); nothing is fetched, sent, framed or posted.
 */
export const PAGE_SCHEME = 'mozel-page';

/** How many folders' keys are kept on disk. */
const KEYS_KEPT = 500;

export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/**
 * A file of a folder outside every project's (a Markdown file, a picture, a film named by its whole path elsewhere on
 * the Mac): shown, and nothing of it runs. Its key serves no page and no SVG document (main/protocol.ts).
 */
export const PASSIVE_PAGE_CSP = PAGE_CSP.replace("script-src 'self' 'unsafe-inline'", "script-src 'none'");

/**
 * The same rules for a page an agent showed through its host (T3's html_render), drawn inside the conversation: the
 * chrome page (`mozel://app`) alone may frame it. Served on the chrome page's session, from the frames' folder only.
 */
export const FRAME_PAGE_CSP = PAGE_CSP.replace("frame-ancestors 'none'", 'frame-ancestors mozel://app');

/** An address of a page an agent made or showed (`mozel-page:`), which the chrome page's session also serves, framed. */
export const fromAgentPage = (address: string | undefined | null): boolean => typeof address === 'string' && /^mozel-page:/i.test(address);

/** An address of Mozel's own chrome page (`mozel://app`, the only origin of Mozel's that the chrome session gives anything). */
export const isChromePageAddress = (address: string | undefined | null): boolean => typeof address === 'string' && /^mozel:\/\/app(\/|$)/.test(address);

/** What a key serves: its folder, and whether pages that run scripts are shown from it (null: a key of an earlier build). */
export interface PageRoot {
  root: string;
  pages: boolean | null;
}

/**
 * The folders whose pages may be shown, each under a key of its own: random, never worked out from the folder. Kept on
 * disk when a store is given, so that a tab brought back after a restart finds its page; at most KEYS_KEPT, the oldest
 * let go. Each key says whether pages that run scripts are shown from its folder: a project's folder, a conversation's
 * folder and the frames' folder yes; a folder outside them, where a Markdown file or a film was named, no. A key kept
 * by an earlier build (a bare folder on disk) does not say: the server asks main about its folder.
 */
export class PageRoots {
  private readonly byKey = new Map<string, PageRoot>();
  private readonly byRoot = new Map<string, string>();
  private readonly store: { load: () => Record<string, unknown>; save: (keys: Record<string, string | PageRoot>) => void } | undefined;

  constructor(store?: { load: () => Record<string, unknown>; save: (keys: Record<string, string | PageRoot>) => void }) {
    this.store = store;
    if (!store) return;
    let kept: Record<string, unknown>;
    try {
      kept = store.load();
    } catch {
      kept = {};
    }
    for (const [key, value] of Object.entries(kept)) {
      if (!/^[0-9a-f]{32}$/.test(key)) continue;
      const entry: PageRoot | null =
        typeof value === 'string'
          ? { root: value, pages: null }
          : typeof value === 'object' && value !== null && typeof (value as { root?: unknown }).root === 'string' && typeof (value as { pages?: unknown }).pages === 'boolean'
            ? { root: (value as { root: string }).root, pages: (value as { pages: boolean }).pages }
            : null;
      if (!entry || !path.isAbsolute(entry.root)) continue;
      this.byKey.set(key, entry);
      this.byRoot.set(entry.root, key);
    }
  }

  /**
   * The address of a file of `root` (a path inside it, relative), under the root's key; made at the first one. `pages`:
   * whether pages that run scripts are shown from the folder (a key already made for the folder takes the newest word).
   */
  address(root: string, relative: string, pages = true): string {
    let key = this.byRoot.get(root);
    const had = key ? this.byKey.get(key) : undefined;
    if (!key || !had) {
      key = randomBytes(16).toString('hex');
      this.byRoot.set(root, key);
      this.byKey.set(key, { root, pages });
      while (this.byKey.size > KEYS_KEPT) {
        const [oldest, entry] = this.byKey.entries().next().value as [string, PageRoot];
        this.byKey.delete(oldest);
        this.byRoot.delete(entry.root);
      }
      this.save();
    } else if (had.pages !== pages) {
      had.pages = pages;
      this.save();
    }
    return `${PAGE_SCHEME}://${key}/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
  }

  root(key: string): string | undefined {
    return this.byKey.get(key)?.root;
  }

  /** The key's folder and whether pages run from it (null: a key of an earlier build, which does not say). */
  entry(key: string): PageRoot | undefined {
    const entry = this.byKey.get(key);
    return entry ? { ...entry } : undefined;
  }

  private save(): void {
    this.store?.save(Object.fromEntries([...this.byKey].map(([key, entry]) => [key, entry.pages === null ? entry.root : { ...entry }])));
  }
}

/**
 * Where a file named on this machine stands among the folders a conversation may show pages from: the outermost of
 * them that holds it, both read through every link (a link inside a folder that leads out of it is out of it, and a folder
 * reached through a link is the folder it leads to), with the file's path inside it; null when none holds it. A folder that
 * is not there is passed over.
 */
export async function placeIn(file: string, folders: readonly string[]): Promise<{ root: string; relative: string } | null> {
  let real: string;
  try {
    real = await realpath(file);
  } catch {
    return null;
  }
  let best: string | null = null;
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    const realFolder = await realpath(folder).catch(() => null);
    if (realFolder === null || real === realFolder || !real.startsWith(realFolder.endsWith(path.sep) ? realFolder : realFolder + path.sep)) continue;
    if (best === null || realFolder.length < best.length) best = realFolder;
  }
  return best === null ? null : { root: best, relative: path.relative(best, real) };
}
