// Chrome extensions on the web session. Electron supports a subset of the extension API (content scripts, storage,
// runtime messaging, parts of tabs, webRequest) and no toolbar UI, so Mozel reads each manifest itself and draws the
// action button and its popup (main/extension-api.ts adds more of the API). Extensions are listed in extensions.json
// and loaded again at every start, since Electron does not persist them.
// Three ways in, each started by the user: a folder picked in the native dialog; a Chrome Web Store extension, fetched
// as a .crx, verified (main/crx.ts), unpacked into Mozel's own folder and added after the user has seen what it asks for;
// or one another browser on this Mac has (main/browser-extensions.ts found it), copied from the folder that browser
// installed into Mozel's own folder of copies, or, unpacked there, used from its folder in place, also after the user
// has seen what it asks for. Only the store's are ever updated.
// Threat model: an extension sees every page it has host permissions for; its permissions are shown before the user
// confirms. docs/SECURITY.md "Extensions".

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Extension, Session } from 'electron';
import type { ExtensionSummary } from '../shared/ipc.ts';
import { asksForMore, compareVersions, crxUrl, manifestText, parseUpdateCheck, permissionWords, updateCheckUrl } from '../shared/webstore.ts';
import type { BrowserSource } from './browser-extensions.ts';
import { isExtensionId, readCrx } from './crx.ts';
import { copyExtensionFolder } from './extension-copy.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';
import { unzipInto } from './zip.ts';

interface Entry {
  path: string;
  enabled: boolean;
  /** Its Chrome Web Store id; absent for a folder the user picked. */
  store?: string;
  /** Brought over from another browser: its name and the extension's id there. */
  brought?: Brought;
  /** The version it was last told of (chrome.runtime.onInstalled); absent: it was never told that it is installed. */
  told?: string;
  /** The version whose lists of rules were turned on (declarative_net_request in its manifest). */
  lists?: string;
  /** Added while chrome.storage.sync was kept in chrome.storage.local: what it kept there then is still found. */
  syncInLocal?: true;
}

/** What chrome.runtime.onInstalled says. */
type InstallNews = { reason: 'install' } | { reason: 'update'; previousVersion: string };

interface Brought {
  browser: string;
  id: string;
}

/** A newer version, unpacked and waiting because it asks for more than the one in use was given. */
interface Waiting {
  folder: string;
  version: string;
  more: string[];
}

interface StoreDeps {
  /** Mozel's folder for store extensions: one folder per id, one per version inside it. */
  dir: string;
  /** Fetches a file over https, at most `maxBytes`. */
  fetch: (url: string, maxBytes: number) => Promise<Buffer>;
  /** The Chromium version sent with requests; the store answers by it. */
  chrome: string;
  /** Another update service and store key, for tests only. */
  base?: string | undefined;
  storeKeyHash?: string | undefined;
}

const MAX_CRX_BYTES = 150 * 1024 * 1024;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
/** A version as Chromium accepts it, so it can name a folder. */
const VERSION = /^[0-9]{1,5}(\.[0-9]{1,5}){0,3}$/;

/** A `brought` of extensions.json, as Mozel writes it; anything else is dropped. */
function broughtOf(value: unknown): Brought | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { browser, id } = value as Record<string, unknown>;
  return typeof browser === 'string' && browser.length > 0 && browser.length <= 64 && typeof id === 'string' && isExtensionId(id) ? { browser, id } : undefined;
}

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
  declarative_net_request?: { rule_resources?: unknown };
}

interface ActionManifest {
  default_popup?: string;
  default_title?: string;
  default_icon?: string | Record<string, string>;
}

/** A manifest as Chrome reads it: JSON that may contain comments. Throws when it is not an object. */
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
  /** The localized strings of each extension that names itself by a key ("__MSG_name__"). */
  private readonly messages = new Map<string, Record<string, { message?: unknown }> | null>();
  /** Fetched from the store and unpacked but not added yet: the folder it waits in, by id. */
  private readonly staged = new Map<string, string>();
  /** Copied from another browser but not added yet: the folder it waits in, by id. */
  private readonly stagedCopies = new Map<string, string>();
  /** By the folder of the version in use. */
  private readonly waiting = new Map<string, Waiting>();
  private readonly session: Session;
  private readonly file: string;
  private readonly onChanged: () => void;
  private readonly beforeLoad: (manifest: Record<string, unknown>) => Promise<void>;
  private readonly afterLoad: (ext: Extension) => void;
  /** Extensions that are to be told that the browser has started (chrome.runtime.onStartup), by id. */
  private readonly toldStart = new Set<string>();
  private readonly store: StoreDeps | null;
  /** Mozel's folder for extensions copied from another browser: one folder per id, one per version inside it. */
  private readonly copies: string | null;

  /** `beforeLoad`: what is to be ready before an extension with this manifest is loaded; `afterLoad`: it is there. */
  constructor(options: { session: Session; file: string; onChanged: () => void; beforeLoad?: (manifest: Record<string, unknown>) => Promise<void>; afterLoad?: (ext: Extension) => void; store?: StoreDeps; copies?: string }) {
    this.session = options.session;
    this.file = options.file;
    this.onChanged = options.onChanged;
    this.beforeLoad = options.beforeLoad ?? (() => Promise.resolve());
    this.afterLoad = options.afterLoad ?? (() => undefined);
    this.store = options.store ?? null;
    this.copies = options.copies ?? null;
  }

  /** Reads extensions.json and loads every enabled extension. Failures are kept per entry. */
  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as { version?: unknown; entries?: unknown } | null;
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    const older = raw?.version === undefined;
    this.entries = entries
      .filter((e): e is Entry => typeof e === 'object' && e !== null && typeof (e as Entry).path === 'string')
      // An entry counts as from the store only when it lies in the store's folder under its id.
      .map((e) => {
        const brought = broughtOf(e.brought);
        const version = (value: unknown): value is string => typeof value === 'string' && VERSION.test(value);
        return {
          path: e.path,
          enabled: e.enabled !== false,
          ...(typeof e.store === 'string' && isExtensionId(e.store) && this.isStoreFolder(e.path, e.store) ? { store: e.store } : {}),
          ...(brought ? { brought } : {}),
          ...(version(e.told) ? { told: e.told } : {}),
          ...(version(e.lists) ? { lists: e.lists } : {}),
          ...(older || e.syncInLocal === true ? { syncInLocal: true as const } : {}),
        };
      });
    for (const entry of this.entries) {
      await this.readManifest(entry.path);
      if (entry.enabled) await this.loadOne(entry.path);
      const id = this.loaded.get(entry.path)?.id;
      if (id && entry.told !== undefined) this.toldStart.add(id);
    }
    await this.sweep();
  }

  /**
   * Removes what was unpacked or copied and never added, or an update that never replaced its version (the app quit
   * meanwhile).
   */
  private async sweep(): Promise<void> {
    const folders: Array<[string, (id: string) => boolean]> = [];
    if (this.store) folders.push([this.store.dir, (id) => this.entries.some((entry) => entry.store === id)]);
    if (this.copies) folders.push([this.copies, (id) => this.entries.some((entry) => this.copiedId(entry) === id)]);
    for (const [dir, inUse] of folders) {
      for (const id of await readdir(dir).catch(() => [] as string[])) {
        if (!isExtensionId(id)) continue;
        const inside = await readdir(path.join(dir, id)).catch(() => [] as string[]);
        for (const name of inside) {
          if (name.startsWith('.staged-') || name.startsWith('.update-')) await rm(path.join(dir, id, name), { recursive: true, force: true });
        }
        // No version of it is in use: the id's folder goes too.
        if (!inUse(id)) await rm(path.join(dir, id), { recursive: true, force: true });
      }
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

  /** Adds a folder in place: the user's own (Add unpacked…), or the unpacked folder another browser loaded (`brought`). */
  async add(dir: string, brought?: Brought): Promise<void> {
    const folder = path.resolve(dir);
    if (this.entries.some((e) => e.path === folder) || (brought && this.has(brought.id))) throw new Error('That extension is already added');
    await this.inspect(folder);
    this.entries.push({ path: folder, enabled: true, ...(brought ? { brought } : {}) });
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
    // Folders Mozel unpacked or copied are removed (every version); a folder the user picked, or the unpacked folder
    // another browser loaded, is theirs and stays.
    if (entry?.store && this.store) await rm(path.join(this.store.dir, entry.store), { recursive: true, force: true });
    const copied = entry ? this.copiedId(entry) : null;
    if (copied && this.copies) await rm(path.join(this.copies, copied), { recursive: true, force: true });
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

  /** The id an entry was copied under (it lies in the copies' folder under that id); null for any other entry. */
  private copiedId(entry: Entry): string | null {
    const id = entry.brought?.id;
    return id && this.copies !== null && path.resolve(entry.path).startsWith(path.join(this.copies, id) + path.sep) ? id : null;
  }

  /** Whether an extension of this id is added already: from the store, brought over, or loaded under it. */
  private has(id: string): boolean {
    return this.entries.some((entry) => entry.store === id || entry.brought?.id === id || this.loaded.get(entry.path)?.id === id);
  }

  /**
   * Fetches an extension's file from the store, verifies it and unpacks it into its own folder, where it waits unloaded.
   * The summary says what it asks for.
   */
  async stage(id: string): Promise<ExtensionSummary> {
    if (!this.store) throw new Error('The store is not set up');
    if (!isExtensionId(id)) throw new Error('That is not the id of an extension');
    // Also one of this id brought over from another browser: two extensions cannot share an id.
    if (this.has(id)) throw new Error('That extension is already added');
    await this.discard(id);
    const folder = await this.fetchInto(id, `.staged-${Date.now().toString(36)}`);
    this.staged.set(id, folder);
    return this.summarize(folder, false, id);
  }

  /** The file of `id`, verified and unpacked into `<dir>/<id>/<name>`. Throws a user-readable sentence on any problem. */
  private async fetchInto(id: string, name: string): Promise<string> {
    const store = this.store!;
    const file = await store.fetch(crxUrl(id, store.chrome, store.base), MAX_CRX_BYTES);
    const crx = readCrx(file, id, store.storeKeyHash);
    if (!crx.fromStore) throw new Error('This file is not signed by the Chrome Web Store');
    const folder = path.join(store.dir, id, name);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    try {
      // "_metadata" is the store's own bookkeeping; Chromium refuses to load a folder that has it.
      await unzipInto(crx.zip, folder, (entry) => entry === '_metadata' || entry.startsWith('_metadata/'));
      // An extension's id derives from its key. Unpacked, it would derive from the folder path instead, so the key goes into
      // the manifest, as Chrome does on install, and the id stays.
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

  /** Adds what `stage` unpacked: it moves to its version's folder and is loaded. */
  async commit(id: string): Promise<void> {
    const staged = this.staged.get(id);
    if (!staged || !this.store) throw new Error('Nothing waits to be added');
    this.staged.delete(id);
    const folder = await this.settle(this.store.dir, id, staged);
    this.entries.push({ path: folder, enabled: true, store: id });
    await this.loadOne(folder);
    await this.persist();
    this.onChanged();
    const error = this.errors.get(folder);
    if (error) throw new Error(error);
  }

  /** Moves an unpacked or copied version to `<base>/<id>/<version>`, replacing one already there. */
  private async settle(base: string, id: string, staged: string): Promise<string> {
    const version = this.manifests.get(staged)?.version ?? '0';
    const folder = path.join(base, id, version);
    await rm(folder, { recursive: true, force: true });
    await rename(staged, folder);
    this.forget(staged);
    await this.readManifest(folder);
    return folder;
  }

  /** Removes what `stage` unpacked. */
  async discard(id: string): Promise<void> {
    const staged = this.staged.get(id);
    if (!staged) return;
    this.staged.delete(id);
    this.forget(staged);
    await rm(staged, { recursive: true, force: true });
  }

  /**
   * Asks the store about newer versions of store extensions (one request naming their ids and versions) and installs
   * each. One that asks for more than the current version was given is unpacked and waits for the user
   * (`acceptUpdate`). Returns how many were installed.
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
        // Removed while its file was on the way: it does not come back with it.
        if (!this.entries.includes(entry)) {
          this.forget(folder);
          if (!this.has(offer.id)) await rm(path.join(store.dir, offer.id), { recursive: true, force: true });
          continue;
        }
        // The unpacked manifest's version counts, not what the update answer said.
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

  /** The user read what a waiting version asks for and accepts it. */
  async acceptUpdate(dir: string): Promise<void> {
    const entry = this.entries.find((candidate) => candidate.path === path.resolve(dir));
    const waiting = entry ? this.waiting.get(entry.path) : undefined;
    if (!entry || !waiting) throw new Error('No update waits for this extension');
    await this.swap(entry, waiting.folder);
    await this.persist();
    this.onChanged();
  }

  /** The version in `unpacked` replaces the one in use, which is removed. */
  private async swap(entry: Entry, unpacked: string): Promise<void> {
    const old = entry.path;
    this.unload(old);
    const folder = await this.settle(this.store!.dir, entry.store!, unpacked);
    entry.path = folder;
    this.forget(old);
    if (entry.enabled) await this.loadOne(folder);
    if (old !== folder) await rm(old, { recursive: true, force: true });
  }

  /** What a manifest asks for: its permissions, and the sites it reaches (host permissions and content script matches). */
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

  /** An address inside a loaded extension, for a page it names by its own path ("popup.html"). */
  pageUrl(dir: string, page: string): string | null {
    const ext = this.loaded.get(path.resolve(dir));
    if (!ext || page === '') return null;
    const url = new URL(page, ext.url).href;
    return url.startsWith(ext.url) ? url : null;
  }

  /** The options page its manifest names (`options_ui.page`, else `options_page`); null when it has none. */
  optionsPage(dir: string): string | null {
    const manifest = this.manifests.get(path.resolve(dir));
    const page = manifest?.options_ui?.page ?? manifest?.options_page;
    return typeof page === 'string' && page.trim() !== '' ? page : null;
  }

  /** The address of its options page while loaded; null when not loaded or without one. */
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

  // ----- from another browser ----------------------------------------------------

  /**
   * Adds an extension another browser has (main/browser-extensions.ts found its folder): a copy of the folder that
   * browser installed, or its unpacked folder in place. `ask` is shown what it can do (and whether, copied without a
   * key, its id here is a new one) and answers whether the user said yes; nothing of it is loaded before that, and a no
   * removes the copy. It is never updated: it has no store id.
   */
  async bring(source: BrowserSource, ask: (summary: ExtensionSummary, newId: boolean) => Promise<boolean>): Promise<{ added: boolean; summary: ExtensionSummary }> {
    if (!isExtensionId(source.id)) throw new Error('That is not the id of an extension');
    if (this.has(source.id) || this.entries.some((entry) => entry.path === path.resolve(source.folder))) throw new Error('That extension is already added');
    const brought = { browser: source.browser, id: source.id };
    if (source.way === 'folder') {
      const summary = await this.inspect(source.folder);
      if (!(await ask(summary, false))) return { added: false, summary };
      await this.add(source.folder, brought);
      return { added: true, summary };
    }
    const staged = await this.copyInto(source);
    const summary = this.summarize(staged, false);
    try {
      if (!(await ask(summary, typeof this.manifests.get(staged)?.key !== 'string'))) {
        await this.dropCopy(source.id);
        return { added: false, summary };
      }
    } catch (err) {
      await this.dropCopy(source.id);
      throw err;
    }
    this.stagedCopies.delete(source.id);
    const folder = await this.settle(this.copies!, source.id, staged);
    this.entries.push({ path: folder, enabled: true, brought });
    await this.loadOne(folder);
    await this.persist();
    this.onChanged();
    const error = this.errors.get(folder);
    if (error) throw new Error(error);
    return { added: true, summary };
  }

  /** The source's folder copied into `<copies>/<id>/.staged-…`, where it waits unloaded. Throws a sentence for the user. */
  private async copyInto(source: BrowserSource): Promise<string> {
    if (!this.copies) throw new Error('Copies are not set up');
    await this.dropCopy(source.id);
    const folder = path.join(this.copies, source.id, `.staged-${Date.now().toString(36)}`);
    await mkdir(path.dirname(folder), { recursive: true });
    try {
      await copyExtensionFolder(source.folder, folder, source.within);
      const read = await this.readManifest(folder);
      if (!read?.name || !read.version || !VERSION.test(read.version)) throw new Error('Its manifest has no name or no version');
    } catch (err) {
      this.forget(folder);
      await this.clearCopies(source.id);
      throw err;
    }
    this.stagedCopies.set(source.id, folder);
    return folder;
  }

  /** Removes a copy that waits to be added. */
  private async dropCopy(id: string): Promise<void> {
    const staged = this.stagedCopies.get(id);
    if (!staged) return;
    this.stagedCopies.delete(id);
    this.forget(staged);
    await this.clearCopies(id);
  }

  /** Removes the copies' folder of an id that no entry uses (what a no or a refused copy left). */
  private async clearCopies(id: string): Promise<void> {
    if (this.copies && !this.entries.some((entry) => this.copiedId(entry) === id)) await rm(path.join(this.copies, id), { recursive: true, force: true });
  }

  // ----- what an extension is told, and what Chrome does when it installs one -----------------------

  /** The entry of a loaded extension, with its version. */
  private entryOf(id: string): { entry: Entry; version: string } | null {
    const entry = this.entries.find((one) => this.loaded.get(one.path)?.id === id);
    const version = entry ? this.manifests.get(entry.path)?.version : undefined;
    return entry && version ? { entry, version } : null;
  }

  /** What chrome.runtime.onInstalled has to say to this extension; null once it was told of the version it has. */
  news(id: string): InstallNews | null {
    const here = this.entryOf(id);
    if (!here || here.entry.told === here.version) return null;
    return here.entry.told === undefined ? { reason: 'install' } : { reason: 'update', previousVersion: here.entry.told };
  }

  /** It was told. */
  async noteTold(id: string): Promise<void> {
    const here = this.entryOf(id);
    if (!here || here.entry.told === here.version) return;
    here.entry.told = here.version;
    await this.persist();
  }

  /** Whether chrome.runtime.onStartup is due: once a run, for an extension that was there when Mozel started. */
  takeStart(id: string): boolean {
    return this.toldStart.delete(id);
  }

  /**
   * The lists of rules its manifest names, while they are still to be set as it says. Chrome does that when it installs
   * or updates an extension; Electron only loads one, and reads no list that was never turned on.
   */
  listsDue(id: string): { on: string[]; off: string[] } | null {
    const here = this.entryOf(id);
    const lists = here ? this.manifests.get(here.entry.path)?.declarative_net_request?.rule_resources : undefined;
    if (!here || here.entry.lists === here.version || !Array.isArray(lists)) return null;
    const named = (lists as unknown[]).filter((one): one is { id: string; enabled?: unknown } => typeof one === 'object' && one !== null && typeof (one as { id?: unknown }).id === 'string');
    return { on: named.filter((one) => one.enabled === true).map((one) => one.id), off: named.filter((one) => one.enabled !== true).map((one) => one.id) };
  }

  async noteLists(id: string): Promise<void> {
    const here = this.entryOf(id);
    if (!here) return;
    here.entry.lists = here.version;
    await this.persist();
  }

  /** Whether what it kept in chrome.storage.sync earlier lies in its local storage. */
  syncInLocal(id: string): boolean {
    return this.entryOf(id)?.entry.syncInLocal === true;
  }

  /** It emptied chrome.storage.sync: what lies in the local one is no part of it any more. */
  async noteSyncCleared(id: string): Promise<void> {
    const here = this.entryOf(id);
    if (!here?.entry.syncInLocal) return;
    delete here.entry.syncInLocal;
    await this.persist();
  }

  // ----- internals ---------------------------------------------------------------

  private async loadOne(folder: string): Promise<void> {
    if (this.loaded.has(folder)) return;
    try {
      await this.beforeLoad((this.manifests.get(folder) ?? {}) as Record<string, unknown>);
      const ext = await this.session.extensions.loadExtension(folder, { allowFileAccess: false });
      this.loaded.set(folder, ext);
      this.errors.delete(folder);
      // Turned off or removed meanwhile: there was nothing to unload yet.
      if (!this.entries.some((entry) => entry.path === folder && entry.enabled)) this.unload(folder);
      else this.afterLoad(ext);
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

  /** The extension's localized strings for a name written as a key: English when present, else its default locale. */
  private async readMessages(folder: string, manifest: Manifest): Promise<Record<string, { message?: unknown }> | null> {
    const locales = [...new Set(['en', 'en_US', typeof manifest.default_locale === 'string' ? manifest.default_locale : ''])].filter((locale) => /^[A-Za-z_]{2,10}$/.test(locale));
    for (const locale of locales) {
      try {
        const data = await readFile(path.join(folder, '_locales', locale, 'messages.json'));
        if (data.byteLength > 2 * 1024 * 1024) continue;
        return parseManifest(data.toString('utf8')) as Record<string, { message?: unknown }>;
      } catch {
        // Not in this locale.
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
    const entry = this.entries.find((one) => one.path === folder);
    const storeId = stagedId ?? entry?.store ?? null;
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
      brought: entry?.brought ? { ...entry.brought, copied: this.copiedId(entry) !== null } : null,
      ...permissionWords(asks.permissions, asks.hosts),
      update: waiting ? { version: waiting.version, more: permissionWords(waiting.more.filter((entry) => !entry.includes('://') && entry !== '<all_urls>'), waiting.more.filter((entry) => entry.includes('://') || entry === '<all_urls>')).can } : null,
    };
  }

  private persist(): Promise<void> {
    return writeJsonFileAtomic(this.file, { version: 2, entries: this.entries });
  }
}
