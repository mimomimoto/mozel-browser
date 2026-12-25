// PermissionBroker: decides web permission requests and external-protocol launches. Stored decisions belong to an
// origin: a permission it may use, or a scheme whose links it may hand to another app. Anything undecided is asked in
// the sidebar, and the question times out as a deny. A yes that is not remembered holds for the asking page while it
// stays loaded (a browser's "this time"): it answers that page's further requests and checks until the tab navigates
// or closes. Private spaces store nothing: every request is asked, and decisions made elsewhere do not count. No
// Electron import at run time, so the rules are unit-tested.

import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { ExternalDecision, ExternalPrompt, PermissionDecision, PermissionPrompt } from '../shared/ipc.ts';
import { originOf, schemeOf } from '../shared/url.ts';
import { devicesOf } from '../shared/system-access.ts';
import { decideNavigation, decidePermission, isHttpOrigin, isRememberable } from './policy.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

const PROMPT_TIMEOUT_MS = 60_000;
/**
 * What a page asks for counts as the user's own act this long after a click or a key in it (the engine's window for
 * transient activation): a request to see the screen, and a link to another app that was refused before. The engine
 * refuses getDisplayMedia without such input; a request without it can only be the non-standard getUserMedia with
 * `chromeMediaSource`, which is refused here without asking.
 */
export const PRESS_COUNTS_MS = 5_000;
/** Prompts one tab may have open at a time, so a page cannot flood the sidebar. */
export const MAX_PENDING_PER_ITEM = 3;
/** Stands in for the origin when the user typed or pasted the link. */
export const TYPED_ORIGIN = 'typed';
/** The name under which "this site may open new tabs by itself" is stored, beside the web permissions. */
const POPUPS = 'popups';

interface PermissionDetails {
  requestingUrl?: string;
  isMainFrame?: boolean;
  mediaTypes?: Array<'video' | 'audio'>;
  externalURL?: string;
}

/** origin to name (a permission or a scheme) to allowed. Maps, so no name can reach Object.prototype. */
type Decisions = Map<string, Map<string, boolean>>;

interface Pending {
  kind: 'permission' | 'external';
  itemId: string | null;
  /** Identifies the question, so the same one is not asked twice at once. */
  key: string;
  resolvers: Array<(allow: boolean) => void>;
  /** Starts when the question is first on screen (`seen`); null while it waits unseen. */
  timer: NodeJS.Timeout | null;
  /** Where the answer is stored, under each name (camera and microphone requested together are stored separately). */
  remember: { table: 'origins' | 'external'; origin: string; names: string[] } | null;
  /** A non-remembered yes holds for this page while it stays; null when every request is asked. */
  page: { itemId: string; origin: string; names: string[] } | null;
}

interface BrokerDeps {
  storeFile: string;
  itemIdFor: (contents: WebContents) => string | null;
  prompt: (prompt: PermissionPrompt) => void;
  dismissPrompt: (requestId: string) => void;
  promptExternal: (prompt: ExternalPrompt) => void;
  dismissExternal: (requestId: string) => void;
  /** Hands a link to the system (Electron's shell.openExternal). */
  openExternal: (url: string) => Promise<void>;
  /** Whether an app on this computer opens links of this kind. Without this dependency, one is taken to be there. */
  hasApp?: (url: string) => boolean;
  /** A link the user pressed or typed opened nothing: no app is there for it, or the system could not open it. */
  openedNothing?: (scheme: string, why: 'no-app' | 'failed') => void;
  /** How long a prompt on screen waits before it counts as no (tests shorten it). */
  timeoutMs?: number;
  /**
   * For a camera or microphone the user allowed: whether macOS lets Mozel use it (macOS keeps its own answer, asked the
   * first time), telling the user when it does not. Without this dependency, nothing more is asked.
   */
  systemAllows?: (mediaTypes: string[], itemId: string | null) => Promise<boolean>;
  /** When the user last clicked or typed in a tab's page (real input only); 0 if never. */
  lastInput?: (itemId: string) => number;
  now?: () => number;
}

/** The request comes from a private space: ask every time, store nothing. */
interface RequestOptions {
  private?: boolean;
}

/**
 * The names a request is decided under: a page's `media` request per device (`microphone`, `camera`), so a yes to one is
 * never a yes to the other; every other permission by its own name.
 */
function decisionNames(permission: string, mediaTypes: readonly string[]): string[] {
  return permission === 'media' ? devicesOf(mediaTypes) : [permission];
}

/** Reads one table of decisions from a file, dropping anything that is not origin to name to boolean. */
function readDecisions(raw: unknown): Decisions {
  const out: Decisions = new Map();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [origin, names] of Object.entries(raw as Record<string, unknown>)) {
    if (origin.length > 2048 || typeof names !== 'object' || names === null || Array.isArray(names)) continue;
    const inner = new Map<string, boolean>();
    for (const [name, allowed] of Object.entries(names as Record<string, unknown>)) if (typeof allowed === 'boolean' && name.length <= 64) inner.set(name, allowed);
    if (inner.size > 0) out.set(origin, inner);
  }
  return out;
}

function plain(decisions: Decisions): Record<string, Record<string, boolean>> {
  return Object.fromEntries([...decisions].map(([origin, names]) => [origin, Object.fromEntries(names)]));
}

export class PermissionBroker {
  private origins: Decisions = new Map();
  /** External apps: which origin may open links of which scheme without asking (or never). */
  private external: Decisions = new Map();
  private pending = new Map<string, Pending>();
  /** itemId to origin to what that page was allowed without remembering; cleared when the tab navigates away. */
  private pages = new Map<string, Map<string, Set<string>>>();

  private readonly deps: BrokerDeps;

  constructor(deps: BrokerDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.deps.storeFile)) as { version?: unknown; origins?: unknown; external?: unknown } | null;
    if (raw?.version !== 2) return;
    this.origins = readDecisions(raw.origins);
    this.external = readDecisions(raw.external);
  }

  private async save(): Promise<void> {
    await writeJsonFileAtomic(this.deps.storeFile, { version: 2, origins: plain(this.origins), external: plain(this.external) }).catch((err) =>
      console.error('[permissions] save failed:', err),
    );
  }

  // ----- web permissions --------------------------------------------------------

  handleRequest(
    contents: WebContents,
    permission: string,
    callback: (granted: boolean) => void,
    details: PermissionDetails,
    options: RequestOptions = {},
  ): void {
    const itemId = this.deps.itemIdFor(contents);
    const origin = originOf(details.requestingUrl ?? contents.getURL());
    if (permission === 'openExternal') {
      // Only the top frame may hand a link to another app; a subframe may not.
      if (details.isMainFrame === false) return callback(false);
      void this.requestExternal(details.externalURL ?? '', itemId, origin, options).then(callback);
      return;
    }
    const policy = decidePermission(permission);
    // (A film or a page of this Mac, main/pages.ts, may fill the screen, and gets nothing else.)
    if (permission === 'fullscreen' && origin === 'mozel-page:') return callback(true);
    if (policy === 'deny' || !isHttpOrigin(origin)) return callback(false);
    if (policy === 'allow') return callback(true);
    // A screen request without recent input cannot be the standard getDisplayMedia: refuse without asking. Electron sends
    // the same request for getDisplayMedia and for getUserMedia with `chromeMediaSource`, so the latter, requested right
    // after input, still reaches the question (docs/SECURITY.md).
    if (permission === 'display-capture' && !this.pressedJustNow(itemId)) return callback(false);
    // A camera or microphone also needs macOS's permission, asked after the user's yes and before the page gets the device.
    const answer = (allow: boolean): void => {
      if (!allow || permission !== 'media' || !this.deps.systemAllows) return callback(allow);
      void this.deps.systemAllows(details.mediaTypes ?? [], itemId).then(callback, () => callback(false));
    };
    const names = decisionNames(permission, details.mediaTypes ?? []);
    if (names.length === 0) return callback(false);
    if (!options.private && itemId !== null && names.every((name) => this.pageAllowed(itemId, origin, name))) return answer(true);
    const stored = options.private ? [] : names.map((name) => this.origins.get(origin)?.get(name));
    if (stored.some((allowed) => allowed === false)) return answer(false);
    if (stored.length > 0 && stored.every((allowed) => allowed === true)) return answer(true);

    const detail = permission === 'media' && details.mediaTypes ? details.mediaTypes.join(', ') : null;
    const rememberable = !options.private && isRememberable(permission);
    void this.ask({
      kind: 'permission',
      itemId,
      key: `permission\n${origin}\n${permission}\n${detail ?? ''}`,
      remember: rememberable ? { table: 'origins', origin, names } : null,
      page: rememberable && itemId !== null ? { itemId, origin, names } : null,
      show: (requestId) => this.deps.prompt({ requestId, itemId, origin, permission, detail, rememberable }),
    }).then(answer);
  }

  /** Whether the user clicked or typed in this tab's page a moment ago (real input, as main saw it). */
  private pressedJustNow(itemId: string | null): boolean {
    if (itemId === null || !this.deps.lastInput) return false;
    const at = this.deps.lastInput(itemId);
    return at > 0 && (this.deps.now ?? Date.now)() - at < PRESS_COUNTS_MS;
  }

  /** Whether the page in this tab was allowed this without remembering, and is still loaded. */
  private pageAllowed(itemId: string, origin: string, permission: string): boolean {
    return this.pages.get(itemId)?.get(origin)?.has(permission) === true;
  }

  /**
   * Synchronous checks (navigator.permissions.query, device enumeration). `contents`: the asking page, whose one-time
   * yes counts like a stored one.
   */
  check(permission: string, requestingOrigin: string, options: RequestOptions = {}, contents: WebContents | null = null, mediaType?: string): boolean {
    if (decidePermission(permission) === 'allow') return true;
    if (options.private) return false;
    const origin = originOf(requestingOrigin);
    const itemId = contents ? this.deps.itemIdFor(contents) : null;
    // A `media` check names its device, or none while a stream is open; then either device counts.
    const names = permission === 'media' ? decisionNames(permission, mediaType === 'audio' || mediaType === 'video' ? [mediaType] : ['audio', 'video']) : [permission];
    return names.some((name) => (itemId !== null && this.pageAllowed(itemId, origin, name)) || this.origins.get(origin)?.get(name) === true);
  }

  respond(requestId: string, allow: boolean, remember: boolean): void {
    this.settle(requestId, allow, remember);
  }

  // ----- pop-ups ------------------------------------------------------------------

  /** Whether this origin may open new tabs by itself (a remembered answer to the question below). */
  popupsAllowed(origin: string, options: RequestOptions = {}): boolean {
    return !options.private && this.origins.get(origin)?.get(POPUPS) === true;
  }

  /**
   * A page tried to open a tab without a preceding click or key, and the tab was held back. The user is asked whether to
   * open it; "remember" settles it for the site either way.
   */
  requestPopup(itemId: string | null, origin: string, options: RequestOptions = {}): Promise<boolean> {
    if (!isHttpOrigin(origin)) return Promise.resolve(false);
    const stored = options.private ? undefined : this.origins.get(origin)?.get(POPUPS);
    if (stored !== undefined) return Promise.resolve(stored);
    const rememberable = !options.private;
    return this.ask({
      kind: 'permission',
      itemId,
      key: `permission\n${origin}\n${POPUPS}\n`,
      remember: rememberable ? { table: 'origins', origin, names: [POPUPS] } : null,
      page: null,
      show: (requestId) => this.deps.prompt({ requestId, itemId, origin, permission: POPUPS, detail: null, rememberable }),
    });
  }

  // ----- external protocols ------------------------------------------------------

  /**
   * A link only another app can open (mailto:, zoommtg:, ...). `origin` is the asking page, or TYPED_ORIGIN when the user
   * typed or pasted the link. Asked unless this origin has an answer for this scheme. A remembered "no" holds for what a
   * page tries by itself: a link the user presses, or types, is asked about again. While that question is on screen,
   * further links of the same scheme from the same page are dropped, so one answer cannot open a queue of them.
   */
  async requestExternal(url: string, itemId: string | null, origin: string, options: RequestOptions = {}): Promise<boolean> {
    const scheme = schemeOf(url);
    if (!scheme || decideNavigation(url).action !== 'external') return false;
    const wanted = origin === TYPED_ORIGIN || this.pressedJustNow(itemId);
    const kept = options.private ? undefined : this.external.get(origin)?.get(scheme);
    const stored = kept === false && wanted ? undefined : kept;
    // Nothing here opens it: said at once where the user asked for it, and no question is put for nothing.
    if (stored !== false && this.deps.hasApp?.(url) === false) {
      if (wanted) this.deps.openedNothing?.(scheme, 'no-app');
      return false;
    }
    const rememberable = !options.private;
    const allow =
      stored !== undefined
        ? stored
        : await this.ask({
            kind: 'external',
            itemId,
            key: `external\n${origin}\n${scheme}`,
            remember: rememberable ? { table: 'external', origin, names: [scheme] } : null,
            page: null,
            show: (requestId) => this.deps.promptExternal({ requestId, itemId, url, origin, rememberable }),
          });
    if (allow) {
      await this.deps.openExternal(url).catch((err: unknown) => {
        console.warn('[external] open failed:', err);
        this.deps.openedNothing?.(scheme, 'failed');
      });
    }
    return allow;
  }

  respondExternal(requestId: string, allow: boolean, remember: boolean): void {
    this.settle(requestId, allow, remember);
  }

  /** Stored decisions for an origin, for the site-info popover. */
  decisionsFor(origin: string): Array<{ permission: string; allowed: boolean }> {
    return [...(this.origins.get(origin) ?? [])].map(([permission, allowed]) => ({ permission, allowed }));
  }

  /** Every remembered decision, for Settings › Privacy. */
  listDecisions(): { origins: PermissionDecision[]; schemes: ExternalDecision[] } {
    const origins: PermissionDecision[] = [];
    for (const [origin, names] of this.origins) for (const [permission, allowed] of names) origins.push({ origin, permission, allowed });
    const schemes: ExternalDecision[] = [];
    for (const [origin, names] of this.external) for (const [scheme, allowed] of names) schemes.push({ origin, scheme, allowed });
    return { origins, schemes };
  }

  resetScheme(scheme: string, origin: string): void {
    const names = this.external.get(origin);
    if (!names?.delete(scheme)) return;
    if (names.size === 0) this.external.delete(origin);
    void this.save();
  }

  /** Forgets every decision for an origin (permissions and external apps); the next request asks again. */
  resetOrigin(origin: string): void {
    for (const origins of this.pages.values()) origins.delete(origin);
    const had = this.origins.delete(origin);
    if (this.external.delete(origin) || had) void this.save();
  }

  /**
   * A tab's prompts are withdrawn (denied) when it navigates or closes, and its page's one-time permissions are dropped.
   */
  dismissForItem(itemId: string): void {
    this.pages.delete(itemId);
    for (const [requestId, pending] of this.pending) {
      if (pending.itemId === itemId) this.settle(requestId, false, false);
    }
  }

  // ----- internals --------------------------------------------------------------

  private ask(options: { kind: Pending['kind']; itemId: string | null; key: string; remember: Pending['remember']; page: Pending['page']; show: (requestId: string) => void }): Promise<boolean> {
    let open = 0;
    for (const pending of this.pending.values()) {
      if (pending.itemId !== options.itemId) continue;
      open += 1;
      if (pending.key !== options.key) continue;
      // The same question is already on screen. A permission request shares its answer; a second link is dropped.
      if (options.kind === 'external') return Promise.resolve(false);
      return new Promise((resolve) => pending.resolvers.push(resolve));
    }
    if (open >= MAX_PENDING_PER_ITEM) return Promise.resolve(false);
    return new Promise((resolve) => {
      const requestId = randomUUID();
      this.pending.set(requestId, { kind: options.kind, itemId: options.itemId, key: options.key, resolvers: [resolve], timer: null, remember: options.remember, page: options.page });
      options.show(requestId);
    });
  }

  /**
   * The question is on screen for the first time, so its timeout starts now. A question waiting for its tab to come to
   * the front does not time out unseen; it goes when its tab closes or navigates.
   */
  seen(requestId: string): void {
    const pending = this.pending.get(requestId);
    if (!pending || pending.timer) return;
    pending.timer = setTimeout(() => this.settle(requestId, false, false), this.deps.timeoutMs ?? PROMPT_TIMEOUT_MS);
  }

  private settle(requestId: string, allow: boolean, remember: boolean): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    if (pending.timer) clearTimeout(pending.timer);
    if (remember && pending.remember) {
      const table = pending.remember.table === 'origins' ? this.origins : this.external;
      let names = table.get(pending.remember.origin);
      if (!names) table.set(pending.remember.origin, (names = new Map<string, boolean>()));
      for (const name of pending.remember.names) names.set(name, allow);
      void this.save();
    } else if (allow && pending.page) {
      // Allowed this time: the page keeps it while it stays loaded.
      let origins = this.pages.get(pending.page.itemId);
      if (!origins) this.pages.set(pending.page.itemId, (origins = new Map<string, Set<string>>()));
      let names = origins.get(pending.page.origin);
      if (!names) origins.set(pending.page.origin, (names = new Set<string>()));
      for (const name of pending.page.names) names.add(name);
    }
    if (pending.kind === 'permission') this.deps.dismissPrompt(requestId);
    else this.deps.dismissExternal(requestId);
    for (const resolve of pending.resolvers) resolve(allow);
  }
}
