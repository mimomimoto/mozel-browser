// Bookmarks from another browser on this Mac: the Chrome family's "Bookmarks" file (Chrome, Brave, Edge, Vivaldi,
// Chromium) and Arc's sidebar (`StorableSidebar.json`). Arc also keeps a "Bookmarks" file, but it only holds what Arc
// once brought from Chrome and shows nowhere: the sidebar is what the user had. Parsing only; main/browser-import.ts
// reads the files and places what they hold.

import { access } from 'node:fs/promises';
import path from 'node:path';
import { chromiumProfiles } from './browsers.ts';
import { isRecord, type Json } from '../shared/json.ts';

export interface ImportedBookmark {
  url: string;
  title: string;
  /** Folder path inside the bookmarks bar, segments joined with "/" (up to four levels); null at the top. */
  folder: string | null;
}

/** The most bookmarks one import takes (as many as pages of history); an import says how many it left. */
export const IMPORT_LIMIT = 5000;

interface ChromeNode {
  type?: unknown;
  name?: unknown;
  url?: unknown;
  children?: unknown;
}

/** Deeper folders join the deepest one: the state keeps five levels, one of them for a browser's own folder. */
const MAX_LEVELS = 4;

/**
 * The folder a browser's importer makes around what it brought: Chromium names it "Imported from <browser>" (or its
 * Japanese form from Chrome's `ja.lproj/locale.pak`), or "Imported" on a first run. Arc's file has one, holding
 * Chrome's "Bookmarks bar" and "Other bookmarks" as folders.
 */
const IMPORT_WRAPPER = /^(imported( from .+)?|.+からインポート)$/i;
/** Inside such a folder, the roots of the browser it came from, by the names browsers give them. */
const BAR_NAMES = /^(bookmarks bar|bookmarks toolbar|bookmarks menu|favou?rites bar|ブックマーク ?バー)$/i;
const OTHER_NAMES = /^(other bookmarks|other favou?rites|その他のブックマーク)$/i;
const MOBILE_NAMES = /^(mobile bookmarks|mobile favou?rites|モバイルのブックマーク)$/i;

/** A folder's name as a segment of a path ("/" would make two). */
function segment(name: unknown): string {
  return typeof name === 'string' ? name.replace(/\//g, '∕').trim().slice(0, 64) : '';
}

function deeper(folder: string | null, name: string): string | null {
  if (!name) return folder;
  if (folder && folder.split('/').length >= MAX_LEVELS) return folder;
  return folder ? `${folder}/${name}` : name;
}

/**
 * Walks the bookmarks bar, then the other roots, depth-first; keeps http(s) URLs, deduplicated. The bar's contents go
 * at the top, the other roots into "Other bookmarks" and "Mobile bookmarks". An importer's wrapper folder ("Imported
 * from Chrome") is dropped: its bar goes to the top, its other roots to the folders of the same name, its own folders
 * where the wrapper stood.
 */
export function flattenChromeBookmarks(raw: unknown, limit = IMPORT_LIMIT): ImportedBookmark[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const roots = (raw as { roots?: Record<string, ChromeNode> }).roots;
  if (!roots || typeof roots !== 'object') return [];
  const out: ImportedBookmark[] = [];
  const seen = new Set<string>();
  /** `slot`: the node is a root's or a wrapper's child (where root and wrapper names are recognised), or deeper. */
  const walk = (node: ChromeNode | undefined, folder: string | null, slot: 'top' | 'wrapped' | 'inner'): void => {
    if (!node || out.length >= limit) return;
    if (node.type === 'url' && typeof node.url === 'string' && /^https?:\/\//.test(node.url) && !seen.has(node.url)) {
      seen.add(node.url);
      out.push({ url: node.url, title: typeof node.name === 'string' ? node.name.slice(0, 200) : '', folder });
      return;
    }
    if (!Array.isArray(node.children)) return;
    const name = segment(node.name);
    let next: string | null;
    let inside: 'top' | 'wrapped' | 'inner' = 'inner';
    if (slot !== 'inner' && IMPORT_WRAPPER.test(name)) {
      next = folder;
      inside = 'wrapped';
    } else if (slot === 'wrapped' && BAR_NAMES.test(name)) {
      next = null;
      inside = 'top';
    } else if (slot === 'wrapped' && OTHER_NAMES.test(name)) {
      next = 'Other bookmarks';
      inside = 'top';
    } else if (slot === 'wrapped' && MOBILE_NAMES.test(name)) {
      next = 'Mobile bookmarks';
      inside = 'top';
    } else next = deeper(folder, name);
    for (const child of node.children as ChromeNode[]) walk(child, next, inside);
  };
  const root = (node: ChromeNode | undefined, folder: string | null): void => {
    if (node && Array.isArray(node.children)) for (const child of node.children as ChromeNode[]) walk(child, folder, 'top');
  };
  root(roots['bookmark_bar'], null);
  for (const [key, node] of Object.entries(roots)) {
    if (key === 'bookmark_bar') continue;
    root(node, key === 'other' ? 'Other bookmarks' : key === 'synced' ? 'Mobile bookmarks' : null);
  }
  return out;
}

// ----- Arc ------------------------------------------------------------------------------------------------------------

interface ArcSpace {
  name: string;
  /** The Chromium profile its tabs live in: null for Arc's default one, else the folder's name under "User Data". */
  profile: string | null;
  bookmarks: ImportedBookmark[];
}

interface ArcFavorite {
  url: string;
  title: string;
  profile: string | null;
}

export interface ArcSidebar {
  spaces: ArcSpace[];
  favorites: ArcFavorite[];
}

/** A profile as Arc names it: `{ default: true }` or `{ custom: { _0: { directoryBasename } } }`. */
function arcProfile(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  const custom = raw['custom'];
  const inner = isRecord(custom) ? custom['_0'] : undefined;
  const dir = isRecord(inner) ? inner['directoryBasename'] : undefined;
  // A folder's name, never a path.
  return typeof dir === 'string' && /^[\w .-]{1,64}$/.test(dir) && !dir.includes('..') ? dir : null;
}

/** The id after a tag in Arc's alternating lists (`[{ pinned: {} }, "id", …]`, or `["pinned", "id", …]` in older files). */
function idAfter(list: unknown, tag: string): string | null {
  if (!Array.isArray(list)) return null;
  const items = list as unknown[];
  for (let i = 0; i < items.length - 1; i++) {
    const at = items[i];
    const next = items[i + 1];
    if ((at === tag || (isRecord(at) && tag in at)) && typeof next === 'string') return next;
  }
  return null;
}

/**
 * Arc's sidebar (`StorableSidebar.json`): each space's pinned tabs with their folders (Arc's "lists"), and the
 * favorites, each with its profile. Unpinned tabs are skipped (Arc archives them). A split view's tabs come as tabs;
 * notes and easels have no address and are skipped. Null when the file is not Arc's sidebar.
 */
export function readArcSidebar(raw: unknown, limit = IMPORT_LIMIT): ArcSidebar | null {
  const containers = isRecord(raw) && isRecord(raw['sidebar']) ? raw['sidebar']['containers'] : undefined;
  if (!Array.isArray(containers)) return null;
  const container = containers.find((one): one is Json => isRecord(one) && Array.isArray(one['items']) && Array.isArray(one['spaces']));
  if (!container) return null;
  const items = new Map<string, Json>();
  for (const item of container['items'] as unknown[]) if (isRecord(item) && typeof item['id'] === 'string') items.set(item['id'], item);
  let count = 0;
  /** The tabs under an item, depth-first in Arc's order; `folders` false flattens Arc's lists (the favorites have none of their own). */
  const tabsUnder = (rootId: string, folders: boolean, visit: (url: string, title: string, folder: string | null) => void): void => {
    const seenIds = new Set<string>();
    const walk = (id: string, folder: string | null): void => {
      const item = items.get(id);
      if (!item || seenIds.has(id) || count >= limit) return;
      seenIds.add(id);
      const data = isRecord(item['data']) ? item['data'] : {};
      const tab = data['tab'];
      if (isRecord(tab)) {
        const url = tab['savedURL'];
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
          const title = (typeof item['title'] === 'string' && item['title'].trim()) || (typeof tab['savedTitle'] === 'string' ? tab['savedTitle'] : '');
          visit(url, title.slice(0, 200), folder);
        }
        return;
      }
      const next = folders && isRecord(data['list']) ? deeper(folder, segment(item['title'])) : folder;
      const children = item['childrenIds'];
      if (Array.isArray(children)) for (const child of children) if (typeof child === 'string') walk(child, next);
    };
    const root = items.get(rootId);
    const children = root?.['childrenIds'];
    if (Array.isArray(children)) for (const child of children) if (typeof child === 'string') walk(child, null);
  };

  const spaces: ArcSpace[] = [];
  for (const space of container['spaces'] as unknown[]) {
    if (!isRecord(space)) continue;
    const pinned = idAfter(space['newContainerIDs'], 'pinned') ?? idAfter(space['containerIDs'], 'pinned');
    const name = typeof space['title'] === 'string' && space['title'].trim() ? space['title'].trim().slice(0, 40) : `Space ${spaces.length + 1}`;
    const bookmarks: ImportedBookmark[] = [];
    const seen = new Set<string>();
    if (pinned)
      tabsUnder(pinned, true, (url, title, folder) => {
        if (seen.has(url)) return;
        seen.add(url);
        bookmarks.push({ url, title, folder });
        count += 1;
      });
    spaces.push({ name, profile: arcProfile(space['profile']), bookmarks });
  }

  const favorites: ArcFavorite[] = [];
  const seenFavorite = new Set<string>();
  const top = container['topAppsContainerIDs'];
  const tops: Array<{ id: string; profile: string | null }> = [];
  if (Array.isArray(top)) {
    for (let i = 0; i < top.length - 1; i++) if (isRecord(top[i]) && typeof top[i + 1] === 'string') tops.push({ id: top[i + 1] as string, profile: arcProfile(top[i]) });
  }
  for (const { id, profile } of tops)
    tabsUnder(id, false, (url, title) => {
      const key = `${profile ?? ''}|${url}`;
      if (seenFavorite.has(key)) return;
      seenFavorite.add(key);
      favorites.push({ url, title, profile });
      count += 1;
    });
  return { spaces, favorites };
}

// ----- placing an import among what is there ----------------------------------------------------------------------------

/** The folder an import goes into when it needs one (`importFolder`): the browser's short name. */
function browserFolderName(browser: string): string {
  return browser.replace(/^Google /, '').replace(/^Microsoft /, '').trim().slice(0, 40) || 'Imported';
}

/**
 * Whether an import keeps the browser's structure at the top of a space's bookmarks (null) or goes into one folder
 * named after the browser (that name). It goes into a folder when one of its top folders has the name of a folder here
 * that holds a page the import does not bring, so the user's own folders do not mix with the browser's. A folder from
 * an earlier import of the same pages takes the new ones in.
 */
export function importFolder(imported: readonly ImportedBookmark[], existing: readonly { url: string; folder: string | null }[], browser: string): string | null {
  const urls = new Set(imported.map((one) => one.url));
  const tops = new Set(imported.flatMap((one) => (one.folder ? [one.folder.split('/')[0]!.toLowerCase()] : [])));
  for (const one of existing) {
    if (!one.folder || urls.has(one.url)) continue;
    if (tops.has(one.folder.split('/')[0]!.toLowerCase())) return browserFolderName(browser);
  }
  return null;
}

export function under(prefix: string | null, folder: string | null): string | null {
  if (!prefix) return folder;
  return folder ? `${prefix}/${folder}` : prefix;
}

export async function findBookmarkFiles(): Promise<Array<{ browser: string; file: string }>> {
  const found: Array<{ browser: string; file: string }> = [];
  for (const { browser, dir } of chromiumProfiles()) {
    const file = path.join(dir, 'Bookmarks');
    try {
      await access(file);
      found.push({ browser, file });
    } catch {
      /* not installed */
    }
  }
  return found;
}
