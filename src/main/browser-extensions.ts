// The extensions installed in another Chrome-family browser's profile on this Mac, so that the ones from the Chrome
// Web Store can be added to Mozel in one go. Read from the profile's own files: its preferences
// (`Secure Preferences`, then `Preferences`: `extensions.settings`, one entry per id: where it came from, whether the
// browser put it there by itself, whether it is turned off) and each extension's manifest in `Extensions/<id>/<version>`
// (its name and icon). Nothing is asked of the store here: an id goes to Google only when the user presses Add, through
// Mozel's own store flow (main/extensions.ts), one extension at a time and each with its question. What an extension
// kept in that browser (its settings, its sign-ins, its data) is in that browser's own storage and cannot come.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserExtension } from '../shared/ipc.ts';
import { compareVersions, manifestText } from '../shared/webstore.ts';
import { parseManifest } from './extensions.ts';

/** The Chrome Web Store's update address, which every extension from the store names in its manifest. */
const STORE_UPDATE = /^https:\/\/clients2\.google\.com\/service\/update2\/crx\/?$/;
const EDGE_UPDATE = /^https:\/\/edge\.microsoft\.com\//;
const ID = /^[a-p]{32}$/;
/** Chromium's places an extension comes from (`ManifestLocation`): unpacked from a folder, and the browser's own parts. */
const UNPACKED = 4;
const COMPONENT = new Set([5, 10]);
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

/** `extensions.settings` of the profile, Secure Preferences first (where Chrome of today keeps them), merged with Preferences. */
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

/**
 * The extensions of a browser's profile that a person installed (not the browser's own parts, nor what it put there by
 * itself, nor apps and themes), by name. `store` says whether Mozel can add it from the Chrome Web Store; `why` says,
 * when it cannot, why not.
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
    const entry = settings?.get(id);
    const location = typeof entry?.['location'] === 'number' ? entry['location'] : null;
    if (entry && (location === null || COMPONENT.has(location) || entry['was_installed_by_default'] === true || entry['was_installed_by_oem'] === true)) continue;
    const unpacked = location === UNPACKED;
    const folder = unpacked ? (typeof entry?.['path'] === 'string' && path.isAbsolute(entry['path']) ? entry['path'] : null) : await folderOf(profile, id, entry);
    let manifest: Rec | null = null;
    if (folder) {
      try {
        manifest = parseManifest(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
      } catch {
        manifest = null;
      }
    }
    // An older Chrome kept the manifest in the preferences too.
    const kept = entry?.['manifest'];
    manifest ??= isRec(kept) ? kept : null;
    if (!manifest || isRec(manifest['app']) || isRec(manifest['theme'])) continue;
    const messages = folder ? await messagesOf(folder, manifest) : null;
    const name = manifestText(typeof manifest['name'] === 'string' ? manifest['name'] : undefined, messages).trim().slice(0, 80) || id;
    const update = typeof manifest['update_url'] === 'string' ? manifest['update_url'] : '';
    const store = !unpacked && (STORE_UPDATE.test(update) || (update === '' && entry?.['from_webstore'] === true));
    const reasons = entry?.['disable_reasons'];
    const enabled = entry ? entry['state'] !== 0 && !(Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === 'number' && reasons !== 0) : true;
    const why = store ? null : unpacked ? 'Unpacked from a folder: add the folder with Add unpacked…' : EDGE_UPDATE.test(update) ? 'From Microsoft Edge Add-ons, not the Chrome Web Store' : 'Not from the Chrome Web Store';
    out.push({ id, name, icon: folder ? await iconOf(folder, manifest) : null, version: typeof manifest['version'] === 'string' ? manifest['version'].slice(0, 24) : '', store, enabled, why });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}
