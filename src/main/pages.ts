// mozel-page://: the address and the rules of a file of this Mac shown in a tab: a page an agent made, a file an answer
// names, one the user typed or pasted the path of (served by protocol.ts). No Electron here, so the rules can be
// unit-tested.

import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * mozel-page://: a page an agent made, shown in a tab. It serves files of one conversation's folder under a key made
 * when the user opens the page, with no network at all (`PAGE_CSP` and `pageConnections` together). The page's own
 * scripts and styles run (charts, tables); nothing is fetched, sent, framed or posted.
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
 * A file from a folder outside every project (a Markdown file, an image, a video named by its full path elsewhere on the
 * Mac): shown, and nothing in it runs. Its key serves no page and no SVG document (protocol.ts).
 */
export const PASSIVE_PAGE_CSP = PAGE_CSP.replace("script-src 'self' 'unsafe-inline'", "script-src 'none'");

/**
 * A page the user named by its path from a folder outside every project (one in Downloads): it runs with an origin of
 * its own, as a browser opens a local file. The page draws the pictures, styles and scripts that stand beside it, and can
 * read none of them; no network, like every page here.
 */
export const ALONE_PAGE_CSP = `${PAGE_CSP}; sandbox allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads`;

/**
 * The same rules for a page an agent showed through its host (T3's html_render), drawn inside the conversation: only
 * the chrome page (`mozel://app`) may frame it. Served on the chrome page's session, from the frames' folder only.
 */
export const FRAME_PAGE_CSP = PAGE_CSP.replace("frame-ancestors 'none'", 'frame-ancestors mozel://app');

/**
 * What a page may reach (Chromium's Connection Allowlists, a header of its own beside the CSP): the files of its key and
 * nothing else. It closes what a CSP leaves open, none of which needs a press: names looked up (`dns-prefetch`), pages
 * fetched ahead (speculation rules), calls (WebRTC), and a page that leaves for a website by itself. Windows and frames
 * without an address of their own inherit it. A link the user presses is opened by Mozel (shared/local-links.ts).
 */
export const pageConnections = (key: string): string => `("${PAGE_SCHEME}://${key}/*")`;

/** An address of a page an agent made or showed (`mozel-page:`); the chrome page's session also serves these, framed. */
export const fromAgentPage = (address: string | undefined | null): boolean => typeof address === 'string' && /^mozel-page:/i.test(address);

/** An address of Mozel's chrome page (`mozel://app`, the only Mozel origin the chrome session grants anything). */
export const isChromePageAddress = (address: string | undefined | null): boolean => typeof address === 'string' && /^mozel:\/\/app(\/|$)/.test(address);

/** Whether a key shows pages that run scripts: yes, no, or each one alone (`ALONE_PAGE_CSP`). */
type ShowsPages = boolean | 'alone';

/** What a key serves: its folder, and whether pages that run scripts are shown from it (null for a key stored without that flag). */
interface PageRoot {
  root: string;
  pages: ShowsPages | null;
}

/** A folder's name in the list of keys: its pages that run alone have a key of their own, beside that of its other files. */
const rootName = (root: string, pages: ShowsPages | null): string => (pages === 'alone' ? `alone\0${root}` : root);

/**
 * The folders whose pages may be shown, each under its own random key, never derived from the folder. Kept on disk when
 * a store is given, so a tab restored after a restart finds its page; at most KEYS_KEPT, oldest dropped first. Each key
 * says whether pages that run scripts are shown from its folder: yes for a project's folder, a conversation's folder and
 * the frames' folder; no for a folder outside them where a Markdown file or a video was named; `alone` for one there
 * whose page the user named by its path. A key stored without that flag (a bare folder on disk) does not say, and the
 * server asks main about its folder.
 */
export class PageRoots {
  private readonly byKey = new Map<string, PageRoot>();
  private readonly byRoot = new Map<string, string>();
  /** Keys made in a private space: in memory only, so that no folder opened there is written to disk. */
  private readonly unkept = new Set<string>();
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
          : typeof value === 'object' && value !== null && typeof (value as { root?: unknown }).root === 'string' && [true, false, 'alone'].includes((value as { pages?: unknown }).pages as ShowsPages)
            ? { root: (value as { root: string }).root, pages: (value as { pages: ShowsPages }).pages }
            : null;
      if (!entry || !path.isAbsolute(entry.root)) continue;
      this.byKey.set(key, entry);
      this.byRoot.set(rootName(entry.root, entry.pages), key);
    }
  }

  /**
   * The address of a file in `root` (a relative path inside it), under the root's key, created on first use. `pages`:
   * whether pages that run scripts are shown from the folder (an existing key takes the latest value; pages that run
   * alone have a key of their own). `kept`: false in a private space, whose folders are not written to disk; a key made
   * there is kept from the first time it is asked for elsewhere.
   */
  address(root: string, relative: string, pages: ShowsPages = true, kept = true): string {
    const name = rootName(root, pages);
    let key = this.byRoot.get(name);
    const had = key ? this.byKey.get(key) : undefined;
    if (!key || !had) {
      key = randomBytes(16).toString('hex');
      this.byRoot.set(name, key);
      this.byKey.set(key, { root, pages });
      if (!kept) this.unkept.add(key);
      while (this.byKey.size > KEYS_KEPT) {
        const [oldest, entry] = this.byKey.entries().next().value as [string, PageRoot];
        this.byKey.delete(oldest);
        this.byRoot.delete(rootName(entry.root, entry.pages));
        this.unkept.delete(oldest);
      }
      if (kept) this.save();
    } else if ((kept && this.unkept.delete(key)) || had.pages !== pages) {
      had.pages = pages;
      this.save();
    }
    return `${PAGE_SCHEME}://${key}/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
  }

  /** Keeps the keys that something written to disk names after all (a bookmark made in a private space, a tab moved out of one). */
  keepNamedIn(written: unknown): void {
    if (this.unkept.size === 0) return;
    const text = JSON.stringify(written);
    const named = [...this.unkept].filter((key) => text.includes(key));
    for (const key of named) this.unkept.delete(key);
    if (named.length > 0) this.save();
  }

  root(key: string): string | undefined {
    return this.byKey.get(key)?.root;
  }

  /**
   * The file on this Mac an address of `address()` names, whatever follows it (`?…`, `#…`); null for any other address,
   * and for one that leads out of its folder (a page may write its own address: `..%2F` is no step of a path to it).
   */
  fileOf(address: string): string | null {
    const named = /^mozel-page:\/\/([0-9a-f]{32})\/([^?#]+)/i.exec(address);
    const root = named ? this.root(named[1]!) : undefined;
    if (!named || root === undefined) return null;
    try {
      const file = path.join(root, ...named[2]!.split('/').map(decodeURIComponent));
      return file.startsWith(root.endsWith(path.sep) ? root : root + path.sep) ? file : null;
    } catch {
      return null;
    }
  }

  /** The key's folder and whether pages run from it (null for a key stored without that flag). */
  entry(key: string): PageRoot | undefined {
    const entry = this.byKey.get(key);
    return entry ? { ...entry } : undefined;
  }

  private save(): void {
    this.store?.save(Object.fromEntries([...this.byKey].filter(([key]) => !this.unkept.has(key)).map(([key, entry]) => [key, entry.pages === null ? entry.root : { ...entry }])));
  }
}

/**
 * Where a file on this machine stands among the folders a conversation may show pages from: the outermost folder that
 * holds it, with the file's path inside it, both resolved through symlinks (a link inside a folder that leads out is
 * outside, and a folder reached through a link is its target); null when none holds it. Missing folders are skipped.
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
