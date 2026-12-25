// Which way the web session's requests go. As long as no extension needs more, Mozel looks at them itself
// (main/request-checks.ts). An extension that asks for webRequest or declarativeNetRequest needs Chromium's own request
// path, which Electron leaves out while the app listens to the session itself. Then Mozel's listeners go, and what they
// did becomes rules of the same engine (shared/own-rules.ts), held by an extension of Mozel's own (src/own-rules,
// loaded from the app): the engine evaluates them beside the other extensions' and asks nobody in between. Once taken,
// the engine's path stays until Mozel quits. If it cannot be taken, Mozel's listeners come back: an extension then works
// less well, and nothing Mozel holds back is let through.
//
// The engine keeps the rules in the profile, so a later start has them as soon as the extension is loaded. They are set,
// and what they held back on a page is asked, through a page of that extension, which is opened out of sight for as
// long as that takes: the extension runs no code by itself and has no process between.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { WebContentsView, type Session, type WebContents } from 'electron';
import { ownRules, OWN_RULES_ID, TRACKER_RULES_FROM, type OwnRule } from '../shared/own-rules.ts';
import { standAside } from './request-checks.ts';
import { secureWebPreferences } from './security.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

interface RequestPathDeps {
  session: Session;
  /** The folder of Mozel's own extension: real files, not in the app's archive (Chromium reads it itself). */
  folder: string;
  /** Where the profile notes what was set last. */
  file: string;
  /** The version of Chromium: the client hints belong to it. */
  engine: string;
  trackers: () => { hosts: readonly string[]; allowed: readonly string[] } | null;
  door: () => number | null;
  ownAgent: () => string;
  /** The client hints headers; null until the engine has said them in this run. */
  hints: () => Record<string, string> | null;
  /** Resolved once it has, or cannot. */
  hintsSaid: Promise<unknown>;
}

/** How long a first start waits for the client hints: a page without them would be asked for in between. */
const HINTS_MS = 3_000;

/** How long the extension's page is kept after it was used: the next question often comes right after. */
const PAGE_KEPT_MS = 5_000;

/** Sets the given rules unless they are the ones there; says which. Run in the page of Mozel's own extension. */
const APPLY = `async (rules) => {
  const engine = chrome.declarativeNetRequest;
  const flat = (value) => (Array.isArray(value) ? value.map(flat) : value && typeof value === 'object' ? Object.keys(value).sort().map((key) => [key, flat(value[key])]) : value);
  const text = (list) => JSON.stringify([...list].sort((a, b) => a.id - b.id).map(flat));
  const there = await engine.getDynamicRules();
  if (text(there) === text(rules)) return 'there';
  await engine.updateDynamicRules({ removeRuleIds: there.map((rule) => rule.id), addRules: rules });
  return 'set';
}`;

export class RequestPath {
  private readonly deps: RequestPathDeps;
  private taking: Promise<boolean> | null = null;
  /** The engine looks at the requests now. */
  engine = false;
  /** The hints as this Chromium said them, in this run or an earlier one. */
  private keptHints: Record<string, string> | null = null;
  private keptKey = '';
  private page: { view: WebContentsView; contents: Promise<WebContents>; timer: NodeJS.Timeout | null; using: number } | null = null;
  /** When the page came that each tab shows, by its web contents. */
  private readonly since = new Map<number, number>();
  /** The rules are set one after the other; a change that comes meanwhile is taken up by the one that waits. */
  private setting: Promise<void> = Promise.resolve();
  private waiting: Promise<void> | null = null;

  constructor(deps: RequestPathDeps) {
    this.deps = deps;
  }

  /**
   * Hands the session's requests to the engine (once; later calls get the same answer). The rules are in force when it
   * answers, but for a start with the rules of the last one, where the engine reads them from the profile before it
   * loads the next extension. False: it could not be, and Mozel goes on looking itself.
   */
  take(): Promise<boolean> {
    return (this.taking ??= this.hand());
  }

  private async hand(): Promise<boolean> {
    const { session, folder, file, engine } = this.deps;
    const note = ((await readJsonFile(file)) ?? {}) as { engine?: unknown; hints?: unknown; key?: unknown };
    if (note.engine === engine && typeof note.hints === 'object' && note.hints !== null) this.keptHints = hintsOf(note.hints);
    this.keptKey = typeof note.key === 'string' ? note.key : '';
    // The listeners go first: loading the extension makes Chromium give every open page a new way to the network, and
    // Electron chooses at that moment which one.
    standAside(session, true);
    try {
      const own = await session.extensions.loadExtension(folder, { allowFileAccess: false });
      if (own.id !== OWN_RULES_ID) throw new Error(`Mozel's own rules came as ${own.id}`);
      this.engine = true;
      // (Mozel's window says the hints a moment after it is there; an earlier run has noted them, all but the first.)
      if (!this.deps.hints() && !this.keptHints) await Promise.race([this.deps.hintsSaid, new Promise((resolve) => setTimeout(resolve, HINTS_MS))]);
      const set = this.set();
      if (this.key() !== this.keptKey) await set;
      else set.catch((error: unknown) => console.warn('[web] Mozel’s own rules could not be looked at:', error));
      return true;
    } catch (error) {
      console.warn('[web] the engine’s request path could not be taken:', error instanceof Error ? error.message : error);
      this.engine = false;
      this.closePage();
      if (session.extensions.getExtension(OWN_RULES_ID)) session.extensions.removeExtension(OWN_RULES_ID);
      standAside(session, false);
      return false;
    }
  }

  /**
   * Waits until the engine has read the rules of what is loaded now, Mozel's and the other extensions': it reads them in
   * the background, one after the other with what it loads, so a load of nothing comes back after them all.
   */
  async settled(): Promise<void> {
    if (this.engine) await this.deps.session.extensions.loadExtension(path.join(this.deps.folder, 'nothing')).catch(() => undefined);
  }

  /** Something the rules are made of has changed. Resolves once the engine goes by it (at once where Mozel looks itself). */
  changed(): Promise<void> {
    if (!this.engine) return Promise.resolve();
    return (this.waiting ??= this.setting.then(() => {
      this.waiting = null;
      return this.set().catch((error: unknown) => console.warn('[web] Mozel’s own rules could not be set:', error instanceof Error ? error.message : error));
    }));
  }

  /** How many requests to trackers were held back on the page a tab shows; null where the engine is not the one to ask. */
  async blocked(contents: WebContents): Promise<number | null> {
    if (!this.engine || contents.session !== this.deps.session) return null;
    // (Chrome begins to count anew with each page of a tab; Electron does not tell the engine of one, so the engine is
    // asked for what was since the page came.)
    const which = { tabId: contents.id, minTimeStamp: this.since.get(contents.id) ?? 0 };
    const ids: unknown = await this.ask(`chrome.declarativeNetRequest.getMatchedRules(${JSON.stringify(which)}).then((said) => said.rulesMatchedInfo.map((one) => one.rule.ruleId))`).catch(() => []);
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'number' && id >= TRACKER_RULES_FROM).length : 0;
  }

  /** A tab has come to another page. */
  arrived(webContentsId: number): void {
    this.since.set(webContentsId, Date.now());
  }

  private rules(door: number | null): OwnRule[] {
    const { trackers, ownAgent, hints } = this.deps;
    return ownRules({ trackers: trackers(), door, ownAgent: ownAgent(), hints: hints() ?? this.keptHints });
  }

  /** Names the rules but the door's, whose port may be another at every start. */
  private key(): string {
    return createHash('sha256').update(JSON.stringify(this.rules(null))).digest('hex');
  }

  private set(): Promise<void> {
    const run = this.setting.catch(() => undefined).then(async () => {
      const key = this.key();
      const said = await this.ask(`(${APPLY})(${JSON.stringify(this.rules(this.deps.door()))})`);
      if (said !== 'there' && said !== 'set') throw new Error(`the engine said ${String(said)}`);
      const hints = this.deps.hints();
      if (hints) this.keptHints = hints;
      if (key === this.keptKey) return;
      this.keptKey = key;
      await writeJsonFileAtomic(this.deps.file, { version: 1, engine: this.deps.engine, hints: this.keptHints, key }).catch((error: unknown) => console.warn('[web] what the engine was given could not be noted:', error));
    });
    this.setting = run.catch(() => undefined);
    return run;
  }

  /** Runs a piece of code in the page of Mozel's own extension. */
  private async ask(code: string): Promise<unknown> {
    const page = this.openPage();
    page.using += 1;
    if (page.timer) clearTimeout(page.timer);
    page.timer = null;
    try {
      // (As if pressed: the engine answers a page's own question only so often otherwise.)
      return await (await page.contents).executeJavaScript(code, true);
    } catch (error) {
      if (this.page === page) this.closePage();
      throw error;
    } finally {
      page.using -= 1;
      if (this.page === page && page.using === 0) page.timer = setTimeout(() => this.page === page && page.using === 0 && this.closePage(), PAGE_KEPT_MS);
    }
  }

  private openPage(): NonNullable<RequestPath['page']> {
    if (this.page) return this.page;
    const view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.deps.session, ownPage: true }) });
    const { webContents } = view;
    const contents = webContents.loadURL(`chrome-extension://${OWN_RULES_ID}/${PAGE}`).then(() => webContents);
    webContents.once('render-process-gone', () => this.page?.view === view && this.closePage());
    return (this.page = { view, contents, timer: null, using: 0 });
  }

  private closePage(): void {
    const page = this.page;
    this.page = null;
    if (page?.timer) clearTimeout(page.timer);
    if (page && !page.view.webContents.isDestroyed()) page.view.webContents.close();
  }
}

const PAGE = 'rules.html';

/** Mozel's own extension beside the app's code: in a packaged build the archive's files that lie outside it. */
export function ownRulesFolder(mainDir: string): string {
  return path.join(mainDir, '..', 'own-rules').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Headers read back from the profile: names and values as Mozel writes them. */
function hintsOf(raw: object): Record<string, string> | null {
  const entries = Object.entries(raw).filter((entry): entry is [string, string] => /^sec-ch-ua(-[a-z]+)?$/.test(entry[0]) && typeof entry[1] === 'string' && entry[1].length <= 400);
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}
