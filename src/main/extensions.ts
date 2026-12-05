// ExtensionManager: Chrome extensions on the web session. Electron supports a subset of the
// extension API (content scripts, storage, runtime messaging, parts of tabs, webRequest) and no
// toolbar UI, so Mozel reads each manifest itself and draws the action button and its popup
// (main/extension-api.ts adds more of the API). Extensions are remembered in extensions.json
// and reloaded on every start (Electron does not persist them).
// Two ways in, both the user's own act: a folder picked through the native dialog, or an
// extension of the Chrome Web Store, fetched as a .crx, verified (main/crx.ts), unpacked into
// Mozel's own folder and added after the user has seen what it asks for.
// Threat model: an extension sees every page it has host permissions for; what it asks for is
// shown before the user confirms. See docs/SECURITY.md "Extensions".

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Extension, Session } from 'electron';
import type { ExtensionSummary } from '../shared/ipc.ts';
import { asksForMore, compareVersions, crxUrl, manifestText, parseUpdateCheck, permissionWords, updateCheckUrl } from '../shared/webstore.ts';
import { isExtensionId, readCrx } from './crx.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';
import { unzipInto } from './zip.ts';

interface Entry {
  path: string;
  enabled: boolean;
  /** From the Chrome Web Store: its id there. Absent: a folder the user picked. */
  store?: string;
}

/** A newer version that is unpacked and waits: it asks for more than the one in use was given. */
interface Waiting {
  folder: string;
  version: string;
  more: string[];
}

/** What installing from the store needs from outside. */
export interface StoreDeps {
  /** Mozel's own folder for what comes from the store: one folder per id, one per version in it. */
  dir: string;
  /** Fetches a file over https, no more than `maxBytes` of it. */
  fetch: (url: string, maxBytes: number) => Promise<Buffer>;
  /** The version of Chromium that asks (the store answers by it). */
  chrome: string;
  /** Another update service and another store key: a test's own store, never in a build that ships. */
  base?: string | undefined;
  storeKeyHash?: string | undefined;
}

const MAX_CRX_BYTES = 150 * 1024 * 1024;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;

interface Manifest {
  manifest_version?: number;
  name?: string;
  version?: string;
  description?: string;
  icons?: Record<string, string>;
  default_locale?: string;
  key?: string;
  action?: ActionManifest;
  browser_action?: ActionManifest;
  permissions?: unknown[];
  host_permissions?: unknown[];
  content_scripts?: Array<{ matches?: unknown[] }>;
  options_page?: unknown;
  options_ui?: { page?: unknown };
}

interface ActionManifest {
  default_popup?: string;
  default_title?: string;
  default_icon?: string | Record<string, string>;
}

/**
 * A manifest as Chrome reads it: JSON that may carry comments. Throws when it is not an object.
 */
export function parseManifest(text: string): Record<string, unknown> {
  let out = '';
  let inString = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += ch;
    }
  }
  const value: unknown = JSON.parse(out);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('manifest.json is not an object');
  return value as Record<string, unknown>;
}

const MIME: Record<string, string> = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

export class ExtensionManager {
  private entries: Entry[] = [];
  private readonly loaded = new Map<string, Extension>(); // by folder
  private readonly errors = new Map<string, string>();
  private readonly manifests = new Map<string, Manifest>();
  private readonly icons = new Map<string, string | null>();
  /** The words of each extension that names itself by a key ("__MSG_name__"). */
  private readonly messages = new Map<string, Record<string, { message?: unknown }> | null>();
  /** Fetched from the store and unpacked, not added yet: by id, the folder it waits in. */
  private readonly staged = new Map<string, string>();
  /** By the folder of the version in use. */
  private readonly waiting = new Map<string, Waiting>();
  private readonly session: Session;
  private readonly file: string;
  private readonly onChanged: () => void;
  private readonly store: StoreDeps | null;

  constructor(options: { session: Session; file: string; onChanged: () => void; store?: StoreDeps }) {
    this.session = options.session;
    this.file = options.file;
    this.onChanged = options.onChanged;
    this.store = options.store ?? null;
  }

  /** Reads extensions.json and loads every enabled extension. Failures are kept per entry. */
  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as { entries?: unknown } | null;
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    this.entries = entries
      .filter((e): e is Entry => typeof e === 'object' && e !== null && typeof (e as Entry).path === 'string')
      // What is said to be from the store lies in the store's folder under its id, or it is not taken as that.
      .map((e) => ({ path: e.path, enabled: e.enabled !== false, ...(typeof e.store === 'string' && isExtensionId(e.store) && this.isStoreFolder(e.path, e.store) ? { store: e.store } : {}) }));
    for (const entry of this.entries) {
      await this.readManifest(entry.path);
      if (entry.enabled) await this.loadOne(entry.path);
    }
    await this.sweep();
  }

  /** What was unpacked and never added, or an update that never took its place (the app quit meanwhile): it goes. */
  private async sweep(): Promise<void> {
    if (!this.store) return;
    for (const id of await readdir(this.store.dir).catch(() => [] as string[])) {
      if (!isExtensionId(id)) continue;
      const inside = await readdir(path.join(this.store.dir, id)).catch(() => [] as string[]);
      for (const name of inside) {
        if (name.startsWith('.staged-') || name.startsWith('.update-')) await rm(path.join(this.store.dir, id, name), { recursive: true, force: true });
      }
      // No version of it is in use: the folder of the id goes too.
      if (!this.entries.some((entry) => entry.store === id)) await rm(path.join(this.store.dir, id), { recursive: true, force: true });
    }
  }

  list(): ExtensionSummary[] {
    return this.entries.map((entry) => this.summarize(entry.path, entry.enabled));
  }

  /** Reads a folder's manifest without loading it, so the UI can show what it asks for. */
  async inspect(dir: string): Promise<ExtensionSummary> {
    const folder = path.resolve(dir);
    const manifest = await this.readManifest(folder);
    if (!manifest) throw new Error('No readable manifest.json in that folder');
    if (!manifest.name || !manifest.version) throw new Error('manifest.json has no name or version');
    const existing = this.entries.find((e) => e.path === folder);
    return this.summarize(folder, existing?.enabled ?? false);
  }

  async add(dir: string): Promise<void> {
    const folder = path.resolve(dir);
    if (this.entries.some((e) => e.path === folder)) throw new Error('That extension is already added');
    await this.inspect(folder);
    this.entries.push({ path: folder, enabled: true });
    await this.loadOne(folder);
    await this.persist();
    const error = this.errors.get(folder);
    this.onChanged();
    if (error) throw new Error(error);
  }

  async remove(dir: string): Promise<void> {
    const folder = path.resolve(dir);
    const entry = this.entries.find((e) => e.path === folder);
    this.unload(folder);
    this.entries = this.entries.filter((e) => e.path !== folder);
    this.forget(folder);
    await this.persist();
    // What Mozel unpacked itself goes with it (every version); a folder the user picked is theirs and stays.
    if (entry?.store && this.store) await rm(path.join(this.store.dir, entry.store), { recursive: true, force: true });
    this.onChanged();
  }

  private forget(folder: string): void {
    this.manifests.delete(folder);
    this.icons.delete(folder);
    this.errors.delete(folder);
    this.messages.delete(folder);
    this.waiting.delete(folder);
  }

  // ----- from the Chrome Web Store -------------------------------------------------

  private isStoreFolder(folder: string, id: string): boolean {
    return this.store !== null && path.resolve(folder).startsWith(path.join(this.store.dir, id) + path.sep);
  }

  /** The ids of the store's extensions that are added (their pages in the store then say so). */
  storeIds(): string[] {
    return this.entries.flatMap((entry) => (entry.store ? [entry.store] : []));
  }

  /**
   * Fetches the store's file of an extension, verifies it and unpacks it into a folder of its
   * own, where it waits: nothing is loaded. The summary says what it asks for.
   */
  async stage(id: string): Promise<ExtensionSummary> {
    if (!this.store) throw new Error('The store is not set up');
    if (!isExtensionId(id)) throw new Error('That is not the id of an extension');
    if (this.entries.some((entry) => entry.store === id)) throw new Error('That extension is already added');
    await this.discard(id);
    const folder = await this.fetchInto(id, `.staged-${Date.now().toString(36)}`);
    this.staged.set(id, folder);
    return this.summarize(folder, false, id);
  }

  /** The file of `id`, verified and unpacked into `<dir>/<id>/<name>`. Throws with a sentence for the user when anything about it is off. */
  private async fetchInto(id: string, name: string): Promise<string> {
    const store = this.store!;
    const file = await store.fetch(crxUrl(id, store.chrome, store.base), MAX_CRX_BYTES);
    const crx = readCrx(file, id, store.storeKeyHash);
    if (!crx.fromStore) throw new Error('This file is not signed by the Chrome Web Store');
    const folder = path.join(store.dir, id, name);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    try {
      // "_metadata" is the store's own bookkeeping; Chromium does not load a folder that has it.
      await unzipInto(crx.zip, folder, (entry) => entry === '_metadata' || entry.startsWith('_metadata/'));
      // The id of an extension is made of its key. Unpacked, it would be made of the folder's
      // path instead: the key goes into the manifest, as Chrome does on install, so the id stays.
      const manifestFile = path.join(folder, 'manifest.json');
      const manifest = parseManifest(await readFile(manifestFile, 'utf8'));
      manifest['key'] = crx.key.toString('base64');
      await writeFile(manifestFile, JSON.stringify(manifest, null, 2));
      const read = await this.readManifest(folder);
      if (!read?.name || !read.version || !/^[0-9]{1,5}(\.[0-9]{1,5}){0,3}$/.test(read.version)) throw new Error('Its manifest has no name or no version');
    } catch (err) {
      await rm(folder, { recursive: true, force: true });
      this.forget(folder);
      throw err;
    }
    return folder;
  }

  /** Adds what `stage` unpacked: it moves to the folder of its version and is loaded. */
  async commit(id: string): Promise<void> {
    const staged = this.staged.get(id);
    if (!staged || !this.store) throw new Error('Nothing waits to be added');
    this.staged.delete(id);
    const folder = await this.settle(id, staged);
    this.entries.push({ path: folder, enabled: true, store: id });
    await this.loadOne(folder);
    await this.persist();
    this.onChanged();
    const error = this.errors.get(folder);
    if (error) throw new Error(error);
  }

  /** An unpacked version moves to `<dir>/<id>/<version>` (in place of one that lay there). */
  private async settle(id: string, staged: string): Promise<string> {
    const version = this.manifests.get(staged)?.version ?? '0';
    const folder = path.join(this.store!.dir, id, version);
    await rm(folder, { recursive: true, force: true });
    await rename(staged, folder);
    this.forget(staged);
    await this.readManifest(folder);
    return folder;
  }

  /** What `stage` unpacked is not wanted: it goes. */
  async discard(id: string): Promise<void> {
    const staged = this.staged.get(id);
    if (!staged) return;
    this.staged.delete(id);
    this.forget(staged);
    await rm(staged, { recursive: true, force: true });
  }

  /**
   * Asks the store about newer versions of what came from it (one request that names their ids
   * and versions) and puts each in place. One that asks for more than the version in use was
   * given is unpacked and waits for the user (`acceptUpdate`). Returns how many were put in place.
   */
  async update(): Promise<number> {
    const store = this.store;
    const installed = this.entries.filter((entry) => entry.store);
    if (!store || installed.length === 0) return 0;
    const asked = installed.map((entry) => ({ id: entry.store!, version: this.manifests.get(entry.path)?.version ?? '0' }));
    const answer = (await store.fetch(updateCheckUrl(asked, store.chrome, store.base), MAX_ANSWER_BYTES)).toString('utf8');
    let done = 0;
    for (const offer of parseUpdateCheck(answer)) {
      const entry = this.entries.find((candidate) => candidate.store === offer.id);
      const current = entry ? this.manifests.get(entry.path) : undefined;
      if (!entry || !current?.version || compareVersions(offer.version, current.version) <= 0) continue;
      if (this.waiting.get(entry.path)?.version === offer.version) continue;
      try {
        const folder = await this.fetchInto(offer.id, `.update-${offer.version}`);
        const next = this.manifests.get(folder);
        // The file is what counts, not what the answer said it would be.
        if (!next?.version || compareVersions(next.version, current.version) <= 0) {
          await rm(folder, { recursive: true, force: true });
          this.forget(folder);
          continue;
        }
        const more = asksForMore(this.asks(current), this.asks(next));
        if (more.length > 0) {
          this.waiting.set(entry.path, { folder, version: next.version, more });
          continue;
        }
        await this.swap(entry, folder);
        done += 1;
      } catch (err) {
        console.warn('[extensions] update of', offer.id, 'failed:', err instanceof Error ? err.message : err);
      }
    }
    if (done > 0 || this.waiting.size > 0) {
      await this.persist();
      this.onChanged();
    }
    return done;
  }

  /** The user read what a waiting version asks for and takes it. */
  async acceptUpdate(dir: string): Promise<void> {
    const entry = this.entries.find((candidate) => candidate.path === path.resolve(dir));
    const waiting = entry ? this.waiting.get(entry.path) : undefined;
    if (!entry || !waiting) throw new Error('No update waits for this extension');
    await this.swap(entry, waiting.folder);
    await this.persist();
    this.onChanged();
  }

  /** The version in `unpacked` takes the place of the one in use, which goes. */
  private async swap(entry: Entry, unpacked: string): Promise<void> {
    const old = entry.path;
    this.unload(old);
    const folder = await this.settle(entry.store!, unpacked);
    entry.path = folder;
    this.forget(old);
    if (entry.enabled) await this.loadOne(folder);
    if (old !== folder) await rm(old, { recursive: true, force: true });
  }

  /** What a manifest asks for: its permissions, and the sites it reaches (host permissions and where its scripts run). */
  private asks(manifest: Manifest | undefined): { permissions: string[]; hosts: string[] } {
    const strings = (list: unknown[] | undefined) => (list ?? []).filter((p): p is string => typeof p === 'string');
    const permissions = strings(manifest?.permissions);
    const isHost = (p: string) => p.includes('://') || p === '<all_urls>';
    const scriptMatches = (manifest?.content_scripts ?? []).flatMap((cs) => strings(cs?.matches));
    return { permissions: permissions.filter((p) => !isHost(p)), hosts: [...new Set([...permissions.filter(isHost), ...strings(manifest?.host_permissions), ...scriptMatches])] };
  }

  async setEnabled(dir: string, enabled: boolean): Promise<void> {
    const folder = path.resolve(dir);
    const entry = this.entries.find((e) => e.path === folder);
    if (!entry) throw new Error('Unknown extension');
    entry.enabled = enabled;
    if (enabled) await this.loadOne(folder);
    else this.unload(folder);
    await this.persist();
    this.onChanged();
  }

  /** chrome-extension:// URLs of loaded extensions may be shown in tabs (options pages). */
  isAllowedUrl(url: string): boolean {
    if (!url.startsWith('chrome-extension://')) return false;
    for (const ext of this.loaded.values()) if (url.startsWith(ext.url)) return true;
    return false;
  }

  /** The id Chromium gave a loaded extension, by its folder. */
  idOf(dir: string): string | null {
    return this.loaded.get(path.resolve(dir))?.id ?? null;
  }

  /** An address inside a loaded extension, for a page it names by a path of its own ("popup.html"). */
  pageUrl(dir: string, page: string): string | null {
    const ext = this.loaded.get(path.resolve(dir));
    if (!ext || page === '') return null;
    const url = new URL(page, ext.url).href;
    return url.startsWith(ext.url) ? url : null;
  }

  /** The options page its manifest names (`options_ui.page`, else `options_page`), as a path inside it; null when it has none. */
  optionsPage(dir: string): string | null {
    const manifest = this.manifests.get(path.resolve(dir));
    const page = manifest?.options_ui?.page ?? manifest?.options_page;
    return typeof page === 'string' && page.trim() !== '' ? page : null;
  }

  /** The address of its options page while it is loaded; null when it is not, or has none. */
  optionsUrl(dir: string): string | null {
    const page = this.optionsPage(dir);
    return page === null ? null : this.pageUrl(dir, page);
  }

  popupUrl(dir: string): string | null {
    const folder = path.resolve(dir);
    const ext = this.loaded.get(folder);
    const popup = this.action(this.manifests.get(folder))?.default_popup;
    if (!ext || !popup) return null;
    return new URL(popup, ext.url).href;
  }

  // ----- internals ---------------------------------------------------------------

  private async loadOne(folder: string): Promise<void> {
    if (this.loaded.has(folder)) return;
    try {
      const ext = await this.session.extensions.loadExtension(folder, { allowFileAccess: false });
      this.loaded.set(folder, ext);
      this.errors.delete(folder);
    } catch (err) {
      this.errors.set(folder, err instanceof Error ? err.message : String(err));
    }
  }

  private unload(folder: string): void {
    const ext = this.loaded.get(folder);
    if (!ext) return;
    try {
      this.session.extensions.removeExtension(ext.id);
    } catch (err) {
      console.warn('[extensions] could not unload', folder, err);
    }
    this.loaded.delete(folder);
  }

  private async readManifest(folder: string): Promise<Manifest | null> {
    try {
      const manifest = parseManifest(await readFile(path.join(folder, 'manifest.json'), 'utf8')) as Manifest;
      this.manifests.set(folder, manifest);
      this.icons.set(folder, await this.readIcon(folder, manifest));
      this.messages.set(folder, await this.readMessages(folder, manifest));
      return manifest;
    } catch (err) {
      this.errors.set(folder, `manifest.json: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The extension's own words, for a name written as a key: English where it has it, else its default language. */
  private async readMessages(folder: string, manifest: Manifest): Promise<Record<string, { message?: unknown }> | null> {
    const locales = [...new Set(['en', 'en_US', typeof manifest.default_locale === 'string' ? manifest.default_locale : ''])].filter((locale) => /^[A-Za-z_]{2,10}$/.test(locale));
    for (const locale of locales) {
      try {
        const data = await readFile(path.join(folder, '_locales', locale, 'messages.json'));
        if (data.byteLength > 2 * 1024 * 1024) continue;
        return parseManifest(data.toString('utf8')) as Record<string, { message?: unknown }>;
      } catch {
        // Not in this language.
      }
    }
    return null;
  }

  private action(manifest: Manifest | undefined): ActionManifest | undefined {
    return manifest?.action ?? manifest?.browser_action;
  }

  /** Picks the icon closest to 32 px from the action or the extension icons; inline data URL. */
  private async readIcon(folder: string, manifest: Manifest): Promise<string | null> {
    const action = this.action(manifest);
    const candidates: Record<string, string> =
      typeof action?.default_icon === 'string' ? { '32': action.default_icon } : (action?.default_icon ?? manifest.icons ?? {});
    const sizes = Object.keys(candidates)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => Math.abs(a - 32) - Math.abs(b - 32) || b - a);
    const chosen = sizes[0] !== undefined ? candidates[String(sizes[0])] : undefined;
    if (!chosen) return null;
    const file = path.resolve(folder, chosen);
    if (!file.startsWith(folder + path.sep)) return null; // icon must live inside the extension
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) return null;
    try {
      const data = await readFile(file);
      if (data.byteLength > 512 * 1024) return null;
      return `data:${mime};base64,${data.toString('base64')}`;
    } catch {
      return null;
    }
  }

  private summarize(folder: string, enabled: boolean, stagedId?: string): ExtensionSummary {
    const manifest = this.manifests.get(folder);
    const ext = this.loaded.get(folder) ?? null;
    const words = (text: string | undefined) => manifestText(text, this.messages.get(folder) ?? null).slice(0, 300);
    const asks = this.asks(manifest);
    const storeId = stagedId ?? this.entries.find((entry) => entry.path === folder)?.store ?? null;
    const waiting = this.waiting.get(folder);
    const name = words(manifest?.name) || path.basename(folder);
    return {
      path: folder,
      enabled,
      id: ext?.id ?? null,
      name,
      version: manifest?.version ?? '',
      description: words(manifest?.description),
      manifestVersion: manifest?.manifest_version ?? 0,
      icon: this.icons.get(folder) ?? null,
      hasPopup: Boolean(this.action(manifest)?.default_popup),
      hasAction: this.action(manifest) !== undefined,
      badge: '',
      title: words(this.action(manifest)?.default_title) || name,
      permissions: asks.permissions.join(', '),
      hostPermissions: asks.hosts.join(', '),
      error: this.errors.get(folder) ?? null,
      storeId,
      ...permissionWords(asks.permissions, asks.hosts),
      update: waiting ? { version: waiting.version, more: permissionWords(waiting.more.filter((entry) => !entry.includes('://') && entry !== '<all_urls>'), waiting.more.filter((entry) => entry.includes('://') || entry === '<all_urls>')).can } : null,
    };
  }

  private persist(): Promise<void> {
    return writeJsonFileAtomic(this.file, { entries: this.entries });
  }
}
