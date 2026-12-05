// Autofill: what a browser's password manager does unasked. Mozel offers to keep a login or a card
// when one is sent, and offers what it keeps under the field where one is asked for. The rules are
// in shared/autofill.ts; the page's own part, a fixed script, in shared/autofill-page.ts. Here: the
// wiring of each tab, the moments that matter, and what goes where.
//
// - The script stands in every page (an isolated world of the page's own frame) and every frame of
//   another site (that frame's own world, under a name made at start), and notes what the user
//   typed into login and card forms from trusted events only. Main asks it for its notes; it
//   answers when it has one (a long-polled promise), so the moment comes to main as it happens:
//   a form sent (submit, Enter, a press on its button), its field gone, the page being left.
// - Main decides at the moment that settles it: the navigation that follows a sent form commits
//   (in the page or in the form's frame), a same-document navigation follows it, or its field
//   leaves the page (a login sent by a script). Values stay in main; the chrome renderer is shown
//   what an offer shows (a host, a username, a card's network and last four) and never a password
//   or a card number.
// - Nothing is offered in a private space or an agent's tab, on a page that is not https (this
//   machine aside), on a host the user said Never for, or for a password that did not come from
//   the user's own input. docs/SECURITY.md "### Autofill".

import { randomBytes } from 'node:crypto';
import { webFrameMain, type WebContents, type WebFrameMain } from 'electron';
import { cardOffer, cardParts, expiryWords, listPlace, loginOffer, mayOffer, readCard, readIdentifier, readLogin, readNotes, secureChain, type Box, type CardCapture, type LoginCapture, type PageField, type PageNote } from '../shared/autofill.ts';
import { AUTOFILL_WORLD, WORLD_KEY, fillScript, framesScript, listedScript, readFilled, waitScript, watchScript, type FillValues } from '../shared/autofill-page.ts';
import type { CardEntry, FillRow, FillShow, PasswordEntry } from '../shared/ipc.ts';
import { loginHost, type LoginMatch } from './password-match.ts';

/** How long after a sent form a navigation that starts counts as its answer. */
const NAVIGATE_MS = 4_000;
/** How long a sent form waits for its answer at all (a slow server). */
const PENDING_MS = 30_000;
/** A form sent counts only when the user pressed a key or the pointer in the tab this recently. */
const INPUT_MS = 15_000;
/** A field's focus counts as the user's when it follows their press or key this closely. */
const FOCUS_MS = 1_500;
/** The same login or card is offered once in this time, whatever the page does. */
const AGAIN_MS = 60_000;
/** How long a name typed on the first step of a sign-in waits for the password of the same site. */
export const IDENT_MS = 5 * 60_000;

export interface LoginOfferRequest {
  host: string;
  username: string;
  /** The account beside the name, where the form asked for one (else empty). */
  account: string;
  password: string;
  /** The saved login it replaces (an update), or null (a new one). */
  update: string | null;
  /** The saved login is the same password kept without a name: the offer gives it this name. */
  naming: boolean;
}

/** A name typed on the first step of a sign-in, kept in this tab for the password that may follow. */
export interface TypedName {
  /** The registrable site (eTLD+1, as Chromium's public suffix list has it) of the page it was typed on. */
  site: string;
  username: string;
  account: string;
  at: number;
}

export interface CardOfferRequest {
  card: CardCapture;
  update: string | null;
}

export interface AutofillDeps {
  /** A tab may have autofill at all: a web tab of the user's own (not an agent's). */
  allowed: (itemId: string) => boolean;
  /** The registrable site of a host (main/site-rules.ts). */
  siteOf: (host: string) => Promise<string>;
  isPrivate: (itemId: string) => boolean;
  /** Where the tab's view stands in the main window, in the window's points; null when it is not shown there. */
  viewBounds: (itemId: string) => Box | null;
  logins: {
    forPage: (url: string) => Promise<Array<LoginMatch<PasswordEntry>>>;
    savedFor: (host: string) => Array<{ id: string; username: string; account?: string; password: string }>;
    isNever: (host: string) => boolean;
    reveal: (id: string) => { username: string; account?: string; password: string } | null;
  };
  cards: {
    list: () => CardEntry[];
    opened: () => Array<{ id: string; number: string; name: string; expMonth: number; expYear: number }>;
    reveal: (id: string) => { number: string; name: string } | null;
  };
  /** Ask whether to keep a login that was sent (the Asker, beside the address). */
  offerLogin: (itemId: string, offer: LoginOfferRequest) => void;
  offerCard: (itemId: string, offer: CardOfferRequest) => void;
  /** Before a card is filled, whoever sits there proves they may (Touch ID, one proof a minute). */
  proveCard: (card: CardEntry) => Promise<boolean>;
  /** The user went on in the tab (pressed a key or the pointer in it, or went to an address of their own): an offer that is up may go. */
  wentOn: (itemId: string, how: 'input' | 'navigate') => void;
  /** The list under a field. */
  list: {
    /** `itemId`: the tab whose field the list is under (it stands in that tab's window). */
    show: (show: FillShow, bounds: Box, itemId: string) => void;
    active: (id: string, index: number) => void;
    hide: () => void;
    focused: () => boolean;
  };
}

/** One document's watcher: the page's own frame (and the frames of its origin) or a frame of another site. */
interface Doc {
  frame: WebFrameMain;
  /** The frame's place in the page (`frameTreeNodeId`): the same across the documents it shows, unlike the frame object. */
  node: number;
  /** The isolated world of the page's own frame. */
  top: boolean;
  /** Bumped when the frame shows another document: a poll of the one before stops. */
  generation: number;
}

/** A navigation a frame of the page began (a form sent, a script), and where it arrived. */
interface Navigation {
  at: number;
  main: boolean;
  /** The navigating frame's place in the page (a frame shows the document it navigates to in a new frame object). */
  node: number | null;
  arrived: { url: string; code: number } | null;
}

interface Pending {
  doc: Doc;
  /** The document the form was in, and every address above it. */
  url: string;
  chain: string[];
  login: LoginCapture | null;
  card: CardCapture | null;
  at: number;
  /** The navigation that answers it: decided when it arrives. */
  navigation: Navigation | null;
}

interface Watch {
  itemId: string;
  contents: WebContents;
  /** When the user last pressed a key or the pointer in this tab, as the main process saw it. */
  lastInput: number;
  topGeneration: number;
  frames: Map<string, Doc>;
  pending: Pending | null;
  /** The last few navigations a frame began: the note of a sent form may come after its navigation has begun, or even arrived. */
  navigations: Navigation[];
  offered: Map<string, number>;
  /** The name last typed on a step that asked for it alone; never written anywhere, gone with the tab. */
  typedName: TypedName | null;
}

interface ListState {
  id: string;
  watch: Watch;
  doc: Doc;
  url: string;
  token: number;
  kind: 'login' | 'card';
  ids: string[];
  active: number;
}

const frameKey = (frame: WebFrameMain): string => `${frame.processId}:${frame.routingId}`;
/** The place in the page of the frame a navigation event names; null when it is gone. */
const nodeOf = (processId: number, routingId: number): number | null => {
  try {
    return webFrameMain.fromId(processId, routingId)?.frameTreeNodeId ?? null;
  } catch {
    return null;
  }
};
const originOf = (address: string): string => {
  try {
    return new URL(address).origin;
  } catch {
    return 'null';
  }
};
const pathOf = (address: string): string => {
  try {
    const url = new URL(address);
    return url.origin + url.pathname;
  } catch {
    return address;
  }
};

export class Autofill {
  /** The script's name in a frame of another site: made here, at start, so that no page can know it. */
  private readonly key = `__mozel${randomBytes(12).toString('hex')}`;
  private readonly deps: AutofillDeps;
  private readonly watches = new Map<number, Watch>();
  private list: ListState | null = null;
  private counter = 0;

  constructor(deps: AutofillDeps) {
    this.deps = deps;
  }

  /** A tab's page was made (main/tabs.ts `onView`): its watcher goes into every document it shows. */
  watch(itemId: string, contents: WebContents): void {
    const watch: Watch = { itemId, contents, lastInput: 0, topGeneration: 0, frames: new Map(), pending: null, navigations: [], offered: new Map(), typedName: null };
    this.watches.set(contents.id, watch);
    contents.on('dom-ready', () => {
      watch.topGeneration += 1;
      this.inject(watch, { frame: contents.mainFrame, node: contents.mainFrame.frameTreeNodeId, top: true, generation: watch.topGeneration });
    });
    contents.on('frame-created', (_event, { frame }) => {
      if (!frame || frame === contents.mainFrame) return;
      frame.on('dom-ready', () => this.injectFrame(watch, frame));
    });
    contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
      if (isMainFrame) return;
      const frame = contents.mainFrame.framesInSubtree.find((f) => f.processId === processId && f.routingId === routingId);
      if (frame) this.injectFrame(watch, frame);
    });
    // What the user pressed, as the main process saw it: a key in any frame, the pointer in any frame
    // (`input-event` misses frames of other sites; these two do not).
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      watch.lastInput = Date.now();
      if (this.list?.watch === watch && this.listKey(input.key, input)) event.preventDefault();
      else this.deps.wentOn(itemId, 'input');
    });
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type !== 'mouseDown') return;
      watch.lastInput = Date.now();
      this.deps.wentOn(itemId, 'input');
    });
    // Input that went to the page's own frame (a key typed through the input method's way is told here only).
    contents.on('input-event', (_event, input) => {
      if (input.type === 'rawKeyDown' || input.type === 'keyDown' || input.type === 'char' || input.type === 'mouseDown') watch.lastInput = Date.now();
    });
    contents.on('did-start-navigation', (details) => {
      if (details.isSameDocument) return;
      // The list's field goes with any document of the tab that is left.
      this.hideListOf(watch);
      // Only one a frame of the page began (a form sent, a script), not one the user typed into the address field.
      if (details.initiator == null) {
        if (details.isMainFrame) this.deps.wentOn(itemId, 'navigate');
        return;
      }
      const now = Date.now();
      const navigation: Navigation = { at: now, main: details.isMainFrame, node: details.frame && !details.isMainFrame ? details.frame.frameTreeNodeId : null, arrived: null };
      watch.navigations = [...watch.navigations.filter((n) => now - n.at < NAVIGATE_MS), navigation].slice(-4);
      const pending = watch.pending;
      if (pending && !pending.navigation && now - pending.at <= NAVIGATE_MS && this.answers(navigation, pending)) pending.navigation = navigation;
    });
    contents.on('did-navigate', (_event, url, code) => {
      watch.topGeneration += 1;
      const navigation = watch.navigations.find((n) => n.main && !n.arrived);
      if (navigation) navigation.arrived = { url, code };
      const pending = watch.pending;
      if (pending?.navigation && pending.navigation === navigation) this.arrived(watch, pending);
    });
    contents.on('did-frame-navigate', (_event, url, code, _text, isMainFrame, processId, routingId) => {
      if (isMainFrame) return;
      const doc = watch.frames.get(`${processId}:${routingId}`);
      if (doc) doc.generation += 1;
      const node = nodeOf(processId, routingId);
      const navigation = node === null ? undefined : watch.navigations.find((n) => n.node === node && !n.arrived);
      if (navigation) navigation.arrived = { url, code };
      const pending = watch.pending;
      if (pending?.navigation && pending.navigation === navigation) this.arrived(watch, pending);
    });
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame, processId, routingId) => {
      const pending = watch.pending;
      if (!pending || Date.now() - pending.at > NAVIGATE_MS) return;
      if (isMainFrame || (!pending.doc.top && pending.doc.node === nodeOf(processId, routingId))) {
        watch.pending = null;
        this.decide(watch, pending);
      }
    });
    contents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame && watch.pending?.navigation?.main) watch.pending = null;
    });
    contents.once('destroyed', () => {
      this.watches.delete(contents.id);
      if (this.list?.watch === watch) this.hideList();
    });
    // A page that was there before its tab was watched (made before autofill was): it gets its watcher now.
    if (contents.getURL() && !contents.isLoadingMainFrame()) {
      watch.topGeneration += 1;
      this.inject(watch, { frame: contents.mainFrame, node: contents.mainFrame.frameTreeNodeId, top: true, generation: watch.topGeneration });
      for (const frame of contents.mainFrame.framesInSubtree) if (frame !== contents.mainFrame) this.injectFrame(watch, frame);
    }
  }

  /** Something else came to the front, the layout moved, a question holds the window: the list goes. */
  hideList(): void {
    const list = this.list;
    this.list = null;
    this.deps.list.hide();
    if (list) void this.run(list.watch, list.doc, listedScript(this.keyOf(list.doc), 0)).catch(() => undefined);
  }

  /** The fill view: a row was pressed (only the row of the list that is up). */
  picked(id: string, index: number): void {
    const list = this.list;
    if (!list || list.id !== id) return;
    void this.pick(list, index);
  }

  /** The fill view: the list was closed from inside it (Escape, the view lost the keyboard). */
  closed(id: string): void {
    if (this.list?.id === id) this.hideList();
  }

  /**
   * The name typed on the first step of a sign-in in this tab, when it is recent and of the same
   * site as `host`: a password page that shows the name as text says nothing of it itself.
   */
  async typedNameFor(itemId: string, host: string): Promise<{ username: string; account: string } | null> {
    const watch = [...this.watches.values()].find((w) => w.itemId === itemId);
    const name = watch?.typedName;
    if (!name || Date.now() - name.at > IDENT_MS) return null;
    return (await this.deps.siteOf(host)) === name.site ? { username: name.username, account: name.account } : null;
  }

  /** The list that is up, for "Manage…" (which tab, which kind). */
  current(id: string): { itemId: string; kind: 'login' | 'card' } | null {
    return this.list?.id === id ? { itemId: this.list.watch.itemId, kind: this.list.kind } : null;
  }

  // ----- the watcher in each document --------------------------------------------------------

  private keyOf(doc: Doc): string {
    return doc.top ? WORLD_KEY : this.key;
  }

  private run(watch: Watch, doc: Doc, code: string): Promise<unknown> {
    if (watch.contents.isDestroyed() || doc.frame.isDestroyed()) return Promise.reject(new Error('gone'));
    return doc.top ? watch.contents.executeJavaScriptInIsolatedWorld(AUTOFILL_WORLD, [{ code }]) : doc.frame.executeJavaScript(code);
  }

  /** A frame of another site (or one inside such a frame), which the page's own world cannot reach, gets a watcher of its own. */
  private injectFrame(watch: Watch, frame: WebFrameMain): void {
    if (frame.isDestroyed() || watch.contents.isDestroyed()) return;
    const top = watch.contents.mainFrame;
    let reachable = true;
    for (let f: WebFrameMain | null = frame; f && f !== top; f = f.parent) if (f.origin !== top.origin) reachable = false;
    if (reachable) return;
    const key = frameKey(frame);
    const doc = watch.frames.get(key) ?? { frame, node: frame.frameTreeNodeId, top: false, generation: 0 };
    if (doc.frame !== frame) doc.frame = frame;
    watch.frames.set(key, doc);
    this.inject(watch, doc);
  }

  private inject(watch: Watch, doc: Doc): void {
    if (!this.deps.allowed(watch.itemId) || watch.contents.isDestroyed() || doc.frame.isDestroyed()) return;
    // The origin of the document the watcher goes into, as main knows it: what the watcher later says it is must be this.
    const origin = doc.top ? watch.contents.mainFrame.origin : doc.frame.origin;
    this.run(watch, doc, watchScript(this.keyOf(doc), doc.top))
      .then((answer) => {
        if (answer === 'set') this.poll(watch, doc, doc.top ? watch.topGeneration : doc.generation, origin);
      })
      .catch(() => undefined);
  }

  /** Asks the document's watcher for its notes, again after every answer, for as long as the document is there. */
  private poll(watch: Watch, doc: Doc, generation: number, origin: string): void {
    const current = (): boolean => (doc.top ? watch.topGeneration : doc.generation) === generation;
    const loop = (): void => {
      if (!current()) return;
      this.run(watch, doc, waitScript(this.keyOf(doc))).then(
        (raw) => {
          if (raw === null || raw === undefined) return;
          const notes = readNotes(raw);
          // What the document said as it was being left is heard; after it, nothing more is asked of it.
          const leaving = notes.some((note) => note.t === 'hide');
          if (current() || leaving) for (const note of notes) this.heard(watch, doc, note, origin);
          if (!leaving) loop();
        },
        () => {
          // The frame is gone. A sign-in frame that goes after its form was sent: that is its answer.
          const pending = watch.pending;
          if (!doc.top && pending?.doc === doc && Date.now() - pending.at < 10_000) {
            watch.pending = null;
            this.decide(watch, pending);
          }
          if (!doc.top) watch.frames.delete(frameKey(doc.frame));
        },
      );
    };
    loop();
  }

  /** The address of the document and of every frame above it. */
  private chain(watch: Watch, doc: Doc, url: string): string[] {
    if (doc.top) return url === watch.contents.mainFrame.url ? [url] : [url, watch.contents.mainFrame.url];
    const out = [url];
    for (let f = doc.frame.parent; f; f = f.parent) out.push(f.url);
    return out;
  }

  private heard(watch: Watch, doc: Doc, note: PageNote, origin: string): void {
    switch (note.t) {
      case 'commit':
        // The address is the page's word: it must be of the document the watcher was put into.
        if (originOf(note.url) === origin) this.committed(watch, doc, note.url, note.fields);
        break;
      case 'ident':
        if (originOf(note.url) === origin) void this.identified(watch, note.url, note.fields);
        break;
      case 'hide':
        // The page goes with a typed secret in it and no form was seen to be sent: nothing is kept.
        break;
      case 'gone': {
        const pending = watch.pending;
        if (pending && pending.doc === doc && pathOf(pending.url) === pathOf(note.url)) {
          watch.pending = null;
          this.decide(watch, pending);
        }
        break;
      }
      case 'focus':
        void this.focused(watch, doc, note);
        break;
      case 'blur':
      case 'typing':
      case 'scroll': {
        const list = this.list;
        if (!list || list.watch !== watch || list.doc !== doc || list.token !== note.token) break;
        // A press on the list takes the keyboard from the field on its way down: that blur is not leaving.
        if (note.t === 'blur') setTimeout(() => this.list === list && !this.deps.list.focused() && this.hideList(), 150);
        else this.hideList();
        break;
      }
    }
  }

  // ----- a sent form ------------------------------------------------------------------------

  /** The first step of a sign-in was sent with a name and no password: the name is kept in this tab, in memory, for a few minutes. */
  private async identified(watch: Watch, url: string, fields: PageField[]): Promise<void> {
    if (!this.deps.allowed(watch.itemId) || this.deps.isPrivate(watch.itemId)) return;
    if (Date.now() - watch.lastInput > INPUT_MS) return;
    const name = readIdentifier(fields);
    if (!name) return;
    let host: string;
    try {
      host = loginHost(new URL(url).hostname);
    } catch {
      return;
    }
    if (!host) return;
    const at = Date.now();
    const site = await this.deps.siteOf(host);
    watch.typedName = { site, username: name.username, account: name.account, at };
  }

  private committed(watch: Watch, doc: Doc, url: string, fields: PageField[]): void {
    if (!this.deps.allowed(watch.itemId)) return;
    // A form the page sent by itself, with nobody at the keys or the pointer, is not the user's.
    const now = Date.now();
    if (now - watch.lastInput > INPUT_MS) return;
    const login = readLogin(fields);
    const card = login ? null : readCard(fields);
    if (!login && !card) return;
    const pending: Pending = { doc, url, chain: this.chain(watch, doc, url), login, card, at: now, navigation: null };
    watch.pending = pending;
    // The note and the navigation it set off come by two ways and in either order: one begun a moment ago is its answer.
    const begun = [...watch.navigations].reverse().find((n) => now - n.at < 1_500 && this.answers(n, pending));
    if (begun) {
      pending.navigation = begun;
      if (begun.arrived) {
        this.arrived(watch, pending);
        return;
      }
    }
    // A form that is answered by nothing at all (no navigation, the field stays) is forgotten.
    setTimeout(() => {
      if (watch.pending === pending) watch.pending = null;
    }, PENDING_MS);
  }

  /** A navigation of the page, or of the form's own frame, answers a sent form. */
  private answers(navigation: Navigation, pending: Pending): boolean {
    return navigation.main || (!pending.doc.top && navigation.node === pending.doc.node);
  }

  /** The navigation that followed a sent form has arrived: an error page, or the sign-in page again with its password field, is no answer. */
  private arrived(watch: Watch, pending: Pending): void {
    const arrived = pending.navigation?.arrived;
    if (!arrived || watch.pending !== pending) return;
    watch.pending = null;
    if (arrived.code >= 400) return;
    if (!pending.navigation?.main || !pending.login || pathOf(arrived.url) !== pathOf(pending.url)) {
      this.decide(watch, pending);
      return;
    }
    const contents = watch.contents;
    contents.once('dom-ready', () => {
      void contents
        .executeJavaScriptInIsolatedWorld(AUTOFILL_WORLD, [{ code: `[...document.querySelectorAll('input[type=password]')].some((el) => el.getClientRects().length > 0)` }])
        .then((again: unknown) => {
          if (again !== true) this.decide(watch, pending);
        })
        .catch(() => undefined);
    });
  }

  private decide(watch: Watch, pending: Pending): void {
    void this.decideNow(watch, pending).catch(() => undefined);
  }

  private async decideNow(watch: Watch, pending: Pending): Promise<void> {
    const { itemId } = watch;
    if (!this.deps.allowed(itemId)) return;
    let host: string;
    try {
      host = loginHost(new URL(pending.url).hostname);
    } catch {
      return;
    }
    if (!host) return;
    const place = { private: this.deps.isPrivate(itemId), agent: false, secure: secureChain(pending.chain), never: false };
    const again = (key: string): boolean => {
      const now = Date.now();
      for (const [k, at] of watch.offered) if (now - at > AGAIN_MS) watch.offered.delete(k);
      if (watch.offered.has(key)) return true;
      watch.offered.set(key, now);
      return false;
    };
    try {
      if (pending.login) {
        if (!mayOffer({ ...place, never: this.deps.logins.isNever(host) })) return;
        let login = pending.login;
        // The password's page named nobody: the name typed a moment ago on the step before, on the same site, is whose it is.
        if (login.username === '' && login.account === '') {
          const typed = await this.typedNameFor(itemId, host);
          if (typed) login = { ...login, ...typed };
        }
        if (!this.deps.allowed(itemId)) return;
        const offer = loginOffer(login, this.deps.logins.savedFor(host));
        if (!offer || again(`login\n${host}\n${login.account}\n${login.username}`)) return;
        this.deps.offerLogin(itemId, { host, username: login.username, account: login.account, password: login.password, update: offer.kind === 'save' ? null : offer.id, naming: offer.kind === 'name' });
      } else if (pending.card) {
        if (!mayOffer(place)) return;
        const offer = cardOffer(pending.card, this.deps.cards.list().length ? this.deps.cards.opened() : []);
        if (!offer || again(`card\n${pending.card.number.slice(-4)}`)) return;
        this.deps.offerCard(itemId, { card: pending.card, update: offer.kind === 'update' ? offer.id : null });
      }
    } catch {
      // The Keychain said no: nothing is offered, nothing is kept.
    }
  }

  // ----- the list under a field -------------------------------------------------------------

  private async focused(watch: Watch, doc: Doc, note: Extract<PageNote, { t: 'focus' }>): Promise<void> {
    if (!this.deps.allowed(watch.itemId) || Date.now() - watch.lastInput > FOCUS_MS) return;
    let rows: FillRow[];
    let ids: string[];
    if (note.kind === 'login') {
      const matches = (await this.deps.logins.forPage(note.url)).slice(0, 5);
      if (matches.length === 0) return;
      rows = matches.map((m) => ({ kind: 'login', title: m.entry.username || '(no username)', detail: [m.entry.account ? `Account ${m.entry.account}` : '', m.exact ? '' : `Saved for ${m.entry.host}`].filter(Boolean).join(' · '), other: !m.exact }));
      ids = matches.map((m) => m.entry.id);
    } else {
      // A card is offered only where it could be filled: an https page (or this machine's), all the way up.
      if (!secureChain(this.chain(watch, doc, note.url))) return;
      const cards = this.deps.cards.list().slice(0, 5);
      if (cards.length === 0) return;
      rows = cards.map((c) => ({ kind: 'card', title: `${c.brand} •••• ${c.last4}`, detail: [expiryWords(c.expMonth, c.expYear), c.nickname].filter(Boolean).join(' · '), other: false }));
      ids = cards.map((c) => c.id);
    }
    const offset = doc.top ? { x: 0, y: 0 } : await this.offsetOf(watch, doc.frame, note.vw, note.vh);
    const view = this.deps.viewBounds(watch.itemId);
    if (!offset || !view || watch.contents.isDestroyed()) return;
    const zoom = watch.contents.getZoomFactor();
    const field = { x: (offset.x + note.rect.x) * zoom, y: (offset.y + note.rect.y) * zoom, width: note.rect.width * zoom, height: note.rect.height * zoom };
    const place = listPlace(field, view, rows.length);
    if (!place) return;
    const id = `fill${(this.counter += 1)}`;
    this.list = { id, watch, doc, url: note.url, token: note.token, kind: note.kind, ids, active: -1 };
    this.deps.list.show({ id, kind: note.kind, rows, card: place.card, above: place.above, active: -1, still: note.byKey }, place.bounds, watch.itemId);
    void this.run(watch, doc, listedScript(this.keyOf(doc), note.token)).catch(() => undefined);
  }

  private hideListOf(watch: Watch): void {
    if (this.list?.watch === watch) this.hideList();
  }

  /**
   * Where a frame of another site stands in the page, in the page's CSS pixels: each frame above
   * it says where its frames stand, by their place in `window.frames`; a frame whose size is not
   * the one it says it has is not trusted to be the one (no list then).
   */
  private async offsetOf(watch: Watch, frame: WebFrameMain, width: number, height: number): Promise<{ x: number; y: number } | null> {
    let x = 0;
    let y = 0;
    let child = frame;
    let size: { width: number; height: number } | null = { width, height };
    for (let parent = child.parent; parent; parent = parent.parent) {
      const top = parent === watch.contents.mainFrame;
      const parentDoc = top ? { frame: parent, node: parent.frameTreeNodeId, top: true, generation: 0 } : watch.frames.get(frameKey(parent));
      if (!parentDoc) return null;
      const index = parent.frames.findIndex((f) => frameKey(f) === frameKey(child));
      const raw = await this.run(watch, parentDoc, framesScript(this.keyOf(parentDoc))).catch(() => null);
      if (!Array.isArray(raw)) return null;
      const boxes = raw.map((b: unknown) => {
        const o = (typeof b === 'object' && b !== null ? b : {}) as Record<string, unknown>;
        const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
        return { index: n(o['index']), x: n(o['x']), y: n(o['y']), width: n(o['width']), height: n(o['height']) };
      });
      const fits = (b: { width: number; height: number }): boolean => size === null || (Math.abs(b.width - size.width) <= 2 && Math.abs(b.height - size.height) <= 2);
      const box = boxes.find((b) => b.index === index && fits(b)) ?? (boxes.filter(fits).length === 1 && size !== null ? boxes.find(fits) : undefined);
      if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) return null;
      x += box.x;
      y += box.y;
      child = parent;
      size = null;
      if (top) return { x, y };
    }
    return null;
  }

  /** A key in the tab while its list is up: true when the list took it. */
  private listKey(key: string, input: Electron.Input): boolean {
    const list = this.list;
    if (!list || input.meta || input.control || input.alt) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const count = list.ids.length;
      list.active = list.active < 0 ? (key === 'ArrowDown' ? 0 : count - 1) : (list.active + (key === 'ArrowDown' ? 1 : -1) + count) % count;
      this.deps.list.active(list.id, list.active);
      return true;
    }
    if (key === 'Enter' && list.active >= 0) {
      void this.pick(list, list.active);
      return true;
    }
    if (key === 'Escape') {
      this.hideList();
      return true;
    }
    if (key === 'Tab') this.hideList();
    return false;
  }

  private async pick(list: ListState, index: number): Promise<void> {
    const id = list.ids[index];
    this.hideList();
    if (!id) return;
    const { watch, doc } = list;
    if (watch.contents.isDestroyed() || doc.frame.isDestroyed()) return;
    // Asked again at the pick: the tab may have been lent to an agent while the list was up.
    if (!this.deps.allowed(watch.itemId)) return;
    if (list.kind === 'login') {
      if (!(await this.deps.logins.forPage(list.url)).some((m) => m.entry.id === id)) return;
      if (watch.contents.isDestroyed() || doc.frame.isDestroyed() || !this.deps.allowed(watch.itemId)) return;
      // Asked again, against the document that is there now: the frame may have gone elsewhere since the list was drawn.
      const now = doc.top ? watch.contents.mainFrame.url : doc.frame.url;
      if (originOf(now) !== originOf(list.url)) return;
      const login = this.deps.logins.reveal(id);
      if (!login) return;
      await this.run(watch, doc, fillScript(this.keyOf(doc), list.token, { username: login.username, ...(login.account ? { account: login.account } : {}), password: login.password })).catch(() => undefined);
      watch.contents.focus();
      return;
    }
    const card = this.deps.cards.list().find((c) => c.id === id);
    if (!card || !(await this.deps.proveCard(card))) {
      if (!watch.contents.isDestroyed()) watch.contents.focus();
      return;
    }
    const opened = this.deps.cards.reveal(id);
    if (!opened || watch.contents.isDestroyed()) return;
    await this.fillCard(watch, list, { ...opened, expMonth: card.expMonth, expYear: card.expYear });
    watch.contents.focus();
  }

  /** The card goes where `cardParts` allows: all of it into the field's own frame, parts into the frames beside it. */
  private async fillCard(watch: Watch, list: ListState, card: { number: string; name: string; expMonth: number; expYear: number }): Promise<void> {
    const top = watch.contents.mainFrame;
    const page = { origin: top.origin, secure: secureChain([top.url]) };
    const focusedOrigin = list.doc.top ? originOf(list.url) : list.doc.frame.origin;
    const values = (parts: Array<'number' | 'name' | 'exp'>): FillValues => ({
      ...(parts.includes('number') ? { number: card.number } : {}),
      ...(parts.includes('name') ? { name: card.name } : {}),
      ...(parts.includes('exp') && card.expMonth > 0 ? { month: card.expMonth, year: card.expYear } : {}),
    });
    const filled: string[] = [];
    const focusedParts = cardParts({ origin: focusedOrigin, secure: secureChain(this.chain(watch, list.doc, list.url)), focused: true }, page, focusedOrigin);
    if (focusedParts.length === 0) return;
    filled.push(...readFilled(await this.run(watch, list.doc, fillScript(this.keyOf(list.doc), list.token, values(focusedParts))).catch(() => [])));
    // The other documents of the page: its own frame (when the field was in another), and each frame of another site.
    const others: Doc[] = [...(list.doc.top ? [] : [{ frame: top, node: top.frameTreeNodeId, top: true, generation: 0 }]), ...[...watch.frames.values()].filter((d) => d !== list.doc && !d.frame.isDestroyed())];
    for (const doc of others) {
      const origin = doc.top ? top.origin : doc.frame.origin;
      const parts = cardParts({ origin, secure: secureChain(this.chain(watch, doc, doc.top ? top.url : doc.frame.url)), focused: false }, page, focusedOrigin);
      const wanted = values(parts.filter((part) => !filled.includes(part)));
      if (Object.keys(wanted).length === 0) continue;
      filled.push(...readFilled(await this.run(watch, doc, fillScript(this.keyOf(doc), 0, wanted)).catch(() => [])));
    }
  }
}
