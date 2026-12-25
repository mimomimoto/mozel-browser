// Places bookmarks from another browser into Mozel. Chrome, Brave, Edge, Vivaldi and Chromium: their "Bookmarks" file
// into the active space, the bar's contents at the top, other roots as folders. Arc: each space's pinned tabs and
// folders into a space of the same name (or the active space when Arc has one space with pages), its favorites into
// Mozel's favorites. Icons come from that browser's "Favicons" file, else the one Mozel saw for the site, else none
// until the page is opened: no request goes to any site. Existing bookmarks are skipped. When a user folder has the name
// of one of the import's top folders, the import goes into one folder named after the browser.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { flattenChromeBookmarks, IMPORT_LIMIT, importFolder, readArcSidebar, under, type ArcSidebar, type ImportedBookmark } from './bookmarks.ts';
import { readFavicons } from './browser-favicons.ts';
import type { BrowserProfile } from './browsers.ts';

/** What an import needs of the state (`AppState` in the app). */
export interface ImportPlace {
  activeSpaceId(): string;
  spaces(): ReadonlyArray<{ id: string; name: string; private: boolean }>;
  /** A new space with this name; the space in use stays in front. Returns its id. */
  addSpace(name: string): string;
  bookmarks(spaceId: string): ReadonlyArray<{ url: string; folder: string | null }>;
  addBookmark(url: string, title: string, favicon: string | null, folder: string | null, spaceId: string): void;
  favorites(): ReadonlyArray<{ url: string; spaceId: string | null }>;
  addFavorite(url: string, title: string, favicon: string | null, spaceId: string | null): void;
  /** The icon Mozel saw for this page's site already, if any. */
  knownIcon(url: string): string | undefined;
}

interface BookmarkImport {
  imported: number;
  folders: number;
  favorites: number;
  spaces: string[];
  /** The folder named after the browser that the import went into, when one of its folder names was taken. */
  into: string | null;
  /** How many added bookmarks and favorites got their site's icon. */
  icons: number;
  /** How many the browser has beyond what one import takes. */
  over: number;
}

const none = (): BookmarkImport => ({ imported: 0, folders: 0, favorites: 0, spaces: [], into: null, icons: 0, over: 0 });

/** One space's share of an import: what is not there yet, with icons, under the browser's folder when needed. */
function shelve(place: ImportPlace, spaceId: string, bookmarks: readonly ImportedBookmark[], browser: string, icons: ReadonlyMap<string, string>, out: BookmarkImport, folders: Set<string>): void {
  const existing = place.bookmarks(spaceId);
  const have = new Set(existing.map((one) => one.url));
  const fresh = bookmarks.filter((one) => !have.has(one.url));
  if (fresh.length === 0) return;
  const into = importFolder(bookmarks, existing, browser);
  if (into) out.into = into;
  for (const one of fresh) {
    const folder = under(into, one.folder);
    const icon = icons.get(one.url) ?? place.knownIcon(one.url) ?? null;
    place.addBookmark(one.url, one.title, icon, folder, spaceId);
    have.add(one.url);
    out.imported += 1;
    if (icon) out.icons += 1;
    if (folder) folders.add(`${spaceId}|${folder}`);
  }
}

/**
 * A Chrome-family "Bookmarks" file into the active space. `faviconFiles` defaults to the "Favicons" beside the file.
 * `here`: the space in front when it was asked for; reading the files takes a moment, and another may be in front by then.
 */
export async function importChromeBookmarks(file: string, browser: string, place: ImportPlace, faviconFiles: readonly string[] = [path.join(path.dirname(file), 'Favicons')], here = place.activeSpaceId()): Promise<BookmarkImport> {
  const text = await readFile(file, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  // Arc's sidebar chosen by hand: its profiles lie in "User Data" beside it.
  const arc = readArcSidebar(raw);
  if (arc) return placeArc(arc, browser, place, arcFavicons(path.join(path.dirname(file), 'User Data'), arc), here);
  if (typeof raw !== 'object' || raw === null || !('roots' in raw)) throw new Error(`${path.basename(file)} is not a browser’s “Bookmarks” file`);
  const all = flattenChromeBookmarks(raw, Infinity);
  const bookmarks = all.slice(0, IMPORT_LIMIT);
  const out = none();
  out.over = all.length - bookmarks.length;
  if (bookmarks.length === 0) return out;
  const icons = await readFavicons(faviconFiles, bookmarks.map((one) => one.url));
  const folders = new Set<string>();
  shelve(place, here, bookmarks, browser, icons, out, folders);
  out.folders = folders.size;
  return out;
}

/** Arc's sidebar into Mozel's spaces and favorites. `faviconFiles`: the "Favicons" of Arc's profiles, the default one first. */
async function placeArc(arc: ArcSidebar, browser: string, place: ImportPlace, faviconFiles: readonly string[], here: string): Promise<BookmarkImport> {
  const out = none();
  const urls = [...arc.spaces.flatMap((space) => space.bookmarks.map((one) => one.url)), ...arc.favorites.map((one) => one.url)];
  const icons = await readFavicons(faviconFiles, urls);
  // Where each Arc space goes: the active space when only one has pages; else a space of the same name, made if missing.
  const filled = arc.spaces.filter((space) => space.bookmarks.length > 0);
  const target = new Map<(typeof filled)[number], string>();
  if (filled.length === 1) target.set(filled[0]!, here);
  else
    for (const space of filled) {
      const same = place.spaces().find((one) => !one.private && one.name.trim().toLowerCase() === space.name.trim().toLowerCase());
      if (same) target.set(space, same.id);
      else {
        target.set(space, place.addSpace(space.name));
        out.spaces.push(space.name);
      }
    }
  const folders = new Set<string>();
  for (const [space, spaceId] of target) shelve(place, spaceId, space.bookmarks, browser, icons, out, folders);
  out.folders = folders.size;
  // Arc's favorites belong to a profile and show in every space of it. With one profile's favorites they go to every
  // space; with several, each profile's go to the space its pages went to.
  const profiles = new Set(arc.favorites.map((one) => one.profile));
  for (const favorite of arc.favorites) {
    let spaceId: string | null = null;
    if (profiles.size > 1) {
      const of = new Set([...target].filter(([space]) => space.profile === favorite.profile).map(([, id]) => id));
      if (of.size === 1) spaceId = [...of][0]!;
    }
    if (place.favorites().some((one) => one.url === favorite.url && (spaceId === null || one.spaceId === null || one.spaceId === spaceId))) continue;
    const icon = icons.get(favorite.url) ?? place.knownIcon(favorite.url) ?? null;
    place.addFavorite(favorite.url, favorite.title, icon, spaceId);
    out.favorites += 1;
    if (icon) out.icons += 1;
  }
  return out;
}

/** The "Favicons" files of Arc's profiles named in its sidebar, the default profile's first. */
function arcFavicons(userData: string, arc: ArcSidebar): string[] {
  const profiles = new Set<string>(['Default']);
  for (const space of arc.spaces) if (space.profile) profiles.add(space.profile);
  for (const favorite of arc.favorites) if (favorite.profile) profiles.add(favorite.profile);
  return [...profiles].map((one) => path.join(userData, one, 'Favicons'));
}

/** A browser found on this Mac: Arc from its sidebar when it has one, the others from "Bookmarks". `here`: as above. */
export async function importBrowserBookmarks(profile: BrowserProfile, place: ImportPlace, here = place.activeSpaceId()): Promise<BookmarkImport> {
  if (profile.sidebar) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(profile.sidebar, 'utf8'));
    } catch {
      raw = undefined;
    }
    const arc = raw === undefined ? null : readArcSidebar(raw);
    if (arc) return placeArc(arc, profile.browser, place, arcFavicons(path.dirname(profile.dir), arc), here);
  }
  return importChromeBookmarks(path.join(profile.dir, 'Bookmarks'), profile.browser, place, undefined, here);
}
