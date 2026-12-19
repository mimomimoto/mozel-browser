// The extensions installed in another Chrome-family browser's profile, so that they can be added to Mozel: the Chrome
// Web Store ones in one go (fetched from the store), the others one at a time, as a copy of the folder that browser
// installed or, for one it loaded unpacked, from that folder in place. Read from the profile's preferences
// (`Secure Preferences`, then `Preferences`: `extensions.settings`) and each manifest in `Extensions/<id>/<version>`.
// Nothing is asked of the store here: an id goes to Google only when the user presses Add on a store extension, through
// main/extensions.ts; nothing of the others goes anywhere. An extension's own data stays in that browser.

import crypto from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserExtension } from '../shared/ipc.ts';
import { compareVersions, manifestText } from '../shared/webstore.ts';
import { idOfHash, isExtensionId } from './crx.ts';
import { parseManifest } from './extensions.ts';

/** The Chrome Web Store's update address, named in the manifest of every extension from the store. */
const STORE_UPDATE = /^https:\/\/clients2\.google\.com\/service\/update2\/crx\/?$/;
const EDGE_UPDATE = /^https:\/\/edge\.microsoft\.com\//;
const ID = /^[a-p]{32}$/;
/**
 * Chromium's `ManifestLocation` values: loaded from a folder (unpacked in developer mode, or named on the command line),
 * put there by another program or by policy, and the browser's own components.
 */
const UNPACKED = new Set([4, 8]);
const BY_ANOTHER_APP = new Set([2, 3, 6]);
const BY_POLICY = new Set([7, 9]);
const COMPONENT = new Set([5, 10]);
/** What follows a copy's source in its row: what Mozel does with it. */
const COPIED = 'copied as installed there; Mozel won’t update it';
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const ICON_MAX = 64 * 1024;

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

async function readJson(file: string): Promise<Rec | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    return isRec(value) ? value : null;
  } catch {
    return null;
  }
}

/** `extensions.settings` of the profile: Secure Preferences (where current Chrome keeps them) merged with Preferences. */
async function settingsOf(profile: string): Promise<Map<string, Rec> | null> {
  const out = new Map<string, Rec>();
  let read = false;
  for (const name of ['Secure Preferences', 'Preferences']) {
    const prefs = await readJson(path.join(profile, name));
    const extensions = prefs?.['extensions'];
    const settings = isRec(extensions) ? extensions['settings'] : undefined;
    if (!isRec(settings)) continue;
    read = true;
    for (const [id, entry] of Object.entries(settings)) if (ID.test(id) && isRec(entry) && !out.has(id)) out.set(id, entry);
  }
  return read ? out : null;
}

/** The folder of the version in use: the one the preferences name, else the highest one there is. */
async function folderOf(profile: string, id: string, entry: Rec | undefined): Promise<string | null> {
  const base = path.join(profile, 'Extensions', id);
  const named = entry?.['path'];
  if (typeof named === 'string' && named.startsWith(`${id}/`) && /^[\w.-]+$/.test(named.slice(id.length + 1))) return path.join(profile, 'Extensions', named);
  const versions = await readdir(base, { withFileTypes: true }).then(
    (all) => all.filter((one) => one.isDirectory() && /^[\d._]+$/.test(one.name)).map((one) => one.name),
    () => [] as string[],
  );
  versions.sort((a, b) => compareVersions(b.split('_')[0]!, a.split('_')[0]!));
  return versions[0] ? path.join(base, versions[0]) : null;
}

async function messagesOf(folder: string, manifest: Rec): Promise<Record<string, { message?: unknown }> | null> {
  const locale = typeof manifest['default_locale'] === 'string' ? manifest['default_locale'] : '';
  for (const one of [...new Set(['en', 'en_US', locale])].filter((l) => /^[A-Za-z_]{2,10}$/.test(l))) {
    try {
      return parseManifest(await readFile(path.join(folder, '_locales', one, 'messages.json'), 'utf8')) as Record<string, { message?: unknown }>;
    } catch {
      /* not in this language */
    }
  }
  return null;
}

/** The icon closest to 32 px, from inside the extension's folder, as a data address. */
async function iconOf(folder: string, manifest: Rec): Promise<string | null> {
  const icons = isRec(manifest['icons']) ? manifest['icons'] : {};
  const sizes = Object.keys(icons)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => Math.abs(a - 32) - Math.abs(b - 32) || b - a);
  for (const size of sizes) {
    const name = icons[String(size)];
    if (typeof name !== 'string') continue;
    const file = path.resolve(folder, name.replace(/^\//, ''));
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime || !file.startsWith(folder + path.sep)) continue;
    try {
      const data = await readFile(file);
      if (data.byteLength > 0 && data.byteLength <= ICON_MAX) return `data:${mime};base64,${data.toString('base64')}`;
    } catch {
      /* named, not there */
    }
  }
  return null;
}

/** Where an installed copy came from, in words, by what its manifest and its entry say. */
function sourceWords(update: string, location: number | null): string {
  if (EDGE_UPDATE.test(update)) return 'From Microsoft Edge Add-ons';
  if (location !== null && BY_POLICY.has(location)) return 'Installed by policy';
  if (location !== null && BY_ANOTHER_APP.has(location)) return 'Installed by another app';
  try {
    const url = new URL(update);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.length <= 64) return `From ${url.hostname}`;
  } catch {
    /* no address of its own */
  }
  return 'Not from the Chrome Web Store';
}

/**
 * Why a copy of this manifest cannot keep `id`: a key that makes another extension's id. (Chromium makes the id of an
 * unpacked folder from its key, so the copy would pass for that other extension.)
 */
export function keyProblem(manifest: Rec, id: string): string | null {
  const key = manifest['key'];
  if (key === undefined) return null;
  if (typeof key !== 'string' || key.length > 4096) return 'Its manifest has a key that cannot be read';
  return idOfHash(crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest()) === id ? null : 'Its manifest carries another extension’s key';
}

const isFolder = (folder: string): Promise<boolean> => stat(folder).then((one) => one.isDirectory(), () => false);

/** One extension of the profile as the list shows it, with the folder it would come from; null when it is not listed. */
async function describe(profile: string, id: string, entry: Rec | undefined): Promise<{ ext: BrowserExtension; folder: string | null } | null> {
  const location = typeof entry?.['location'] === 'number' ? entry['location'] : null;
  if (entry && (location === null || COMPONENT.has(location) || entry['was_installed_by_default'] === true || entry['was_installed_by_oem'] === true)) return null;
  const unpacked = location !== null && UNPACKED.has(location);
  const named = entry?.['path'];
  const folder = unpacked ? (typeof named === 'string' && path.isAbsolute(named) ? path.resolve(named) : null) : await folderOf(profile, id, entry);
  let manifest: Rec | null = null;
  if (folder) {
    try {
      manifest = parseManifest(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
    } catch {
      manifest = null;
    }
  }
  const onDisk = manifest !== null;
  // Older Chrome versions also kept the manifest in the preferences.
  const kept = entry?.['manifest'];
  manifest ??= isRec(kept) ? kept : null;
  if (!manifest || isRec(manifest['app']) || isRec(manifest['theme'])) return null;
  const messages = folder && onDisk ? await messagesOf(folder, manifest) : null;
  const name = manifestText(typeof manifest['name'] === 'string' ? manifest['name'] : undefined, messages).trim().slice(0, 80) || id;
  const update = typeof manifest['update_url'] === 'string' ? manifest['update_url'] : '';
  const store = !unpacked && (STORE_UPDATE.test(update) || (update === '' && entry?.['from_webstore'] === true));
  const reasons = entry?.['disable_reasons'];
  const enabled = entry ? entry['state'] !== 0 && !(Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === 'number' && reasons !== 0) : true;
  // What Mozel can use as it is: a manifest read from the folder, with a name and a version.
  const usable = onDisk && typeof manifest['name'] === 'string' && typeof manifest['version'] === 'string';
  let way: BrowserExtension['way'] = null;
  let from: string | null = null;
  let why: string | null = null;
  if (store) {
    way = 'store';
  } else if (unpacked) {
    if (usable) [way, from] = ['folder', 'Unpacked folder · used from where it is'];
    else why = folder && (await isFolder(folder)) ? 'Its unpacked folder has no readable manifest.json' : 'Its unpacked folder is no longer there';
  } else if (!usable) {
    why = 'Its installed files were not found';
  } else {
    why = keyProblem(manifest, id);
    if (!why) [way, from] = ['copy', `${sourceWords(update, location)} · ${COPIED}`];
  }
  const ext: BrowserExtension = { id, name, icon: folder && onDisk ? await iconOf(folder, manifest) : null, version: typeof manifest['version'] === 'string' ? manifest['version'].slice(0, 24) : '', way, enabled, from, why };
  return { ext, folder: way === 'copy' || way === 'folder' ? folder : null };
}

/**
 * The extensions a person installed in a browser's profile (not components, not ones the browser added itself, not
 * apps or themes), by name, each with the way Mozel can add it (`way`), or the reason when it cannot (`why`).
 */
export async function listBrowserExtensions(profile: string): Promise<BrowserExtension[]> {
  const settings = await settingsOf(profile);
  const ids = settings
    ? [...settings.keys()]
    : await readdir(path.join(profile, 'Extensions')).then(
        (all) => all.filter((one) => ID.test(one)),
        () => [] as string[],
      );
  const out: BrowserExtension[] = [];
  for (const id of ids) {
    const found = await describe(profile, id, settings?.get(id));
    if (found) out.push(found.ext);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/** An extension of another browser that Mozel adds by its files (main/extensions.ts `bring`), as main found it. */
export interface BrowserSource {
  browser: string;
  id: string;
  /** `copy`: its installed folder is copied into Mozel's; `folder`: its unpacked folder is used in place. */
  way: 'copy' | 'folder';
  folder: string;
  /** The browser's profile: a copy may not come from outside it. */
  within: string;
}

/**
 * Where the extension `id` of a browser's profile comes from, found from the profile's own files: the renderer names a
 * browser and an id, never a folder. Throws a sentence for the user when it is not there or cannot come this way.
 */
export async function findBrowserExtension(profile: { browser: string; dir: string }, id: string): Promise<BrowserSource> {
  const missing = `${profile.browser} has no such extension`;
  if (!isExtensionId(id)) throw new Error(missing);
  const settings = await settingsOf(profile.dir);
  if (settings && !settings.has(id)) throw new Error(missing);
  const found = await describe(profile.dir, id, settings?.get(id));
  if (!found) throw new Error(missing);
  const { ext, folder } = found;
  if (ext.way === 'store') throw new Error('It comes from the Chrome Web Store: Mozel adds it from there');
  if (ext.way === null || !folder) throw new Error(ext.why ?? missing);
  return { browser: profile.browser, id, way: ext.way, folder, within: profile.dir };
}
