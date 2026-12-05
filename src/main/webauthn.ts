// Security keys: the sheet Chrome shows while a page waits for a security key, drawn by Mozel beside
// the tab's address. Chromium does WebAuthn itself: it finds the key, makes the origin and
// relying-party checks, sends the request and takes the answer. Electron 45 gives it no dialog and
// tells the main process nothing while a request waits (no event, no permission check), so without
// this a page that waits for a touch would wait with nothing on screen.
//
// - Every document of a tab on a secure origin gets the watcher of shared/webauthn-page.ts in its
//   own world, as it commits and again when it is ready. Main long-polls it for its notes: a modal
//   request began, a request ended (and how).
// - A request still waiting after SHOW_AFTER_MS is said: "Touch your security key", with Cancel
//   (it aborts the request through the watcher; the page is told NotAllowedError) and, where the
//   default browser is another app, "Open in Default Browser".
// - Electron's `select-webauthn-account` (a key with several accounts for the site) is answered on
//   the same card, by a row for each account; the request waits until one is chosen or Cancel.
// - Electron cancels a request whose key wants its PIN (it has no way to ask for one) and says so
//   in the page's console (PIN_WARNING): heard here, and said after the request ends.
// - What the page's world writes is checked (readNotes) and decides nothing beyond its own card:
//   the words are Mozel's, the site is the frame's origin as main knows it. docs/SECURITY.md
//   "Security keys".

import { randomBytes } from 'node:crypto';
import { webContents as webContentsOf, webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import type { About, Answer, Question } from '../shared/ask.ts';
import { cancelScript, readNotes, waitScript, watchScript, type WebAuthnNote } from '../shared/webauthn-page.ts';
import { accountQuestion, chosenAccount, keyAskId, noticeQuestion, outcome, PIN_WARNING, secureOrigin, SHOW_AFTER_MS, waitingQuestion, type KeyRequest } from '../shared/webauthn.ts';

/** Requests one tab may have at a time (a page cannot fill main with them). */
const MOST_REQUESTS = 8;

export interface WebAuthnDeps {
  ask: (question: Question, about: About, options: { id: string; still?: boolean; onShown?: () => void }) => Promise<Answer | null>;
  cancel: (id: string) => void;
  itemIdFor: (contents: WebContents) => string | null;
  /** The default browser is another app: the page can be opened there. */
  elsewhere: () => boolean;
  openElsewhere: (url: string) => void;
}

/** One document's watcher. */
interface Doc {
  frame: WebFrameMain;
  /** The frame's place in the page: the same across its documents, readable after the frame is gone. */
  node: number;
  token: string;
}

interface Request extends KeyRequest {
  doc: Doc;
  id: number;
  origin: string;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Its card was put (it waited long enough). */
  asked: boolean;
  /** Its card has been on screen (a tab in view). */
  shown: boolean;
  /** Electron said the key wants its PIN. */
  needsPin: boolean;
  /** The user ended it (Cancel, or the default browser). */
  byUser: boolean;
}

interface Tab {
  contents: WebContents;
  requests: Request[];
  /** The request whose card is up (or waits for its tab to come into view). */
  asking: Request | null;
  /** An account is being chosen: the request it is for, and Electron's answer, given once. */
  choosing: { request: Request | null; finish: (credentialId?: string) => void } | null;
}

export class WebAuthnWatch {
  /** The name of the event main speaks to the watchers through: made here, at start, so that no page can know it beforehand. */
  private readonly nonce = `mozel-${randomBytes(12).toString('hex')}`;
  private readonly deps: WebAuthnDeps;
  private readonly tabs = new Map<number, Tab>();
  private readonly sessions = new WeakSet<Session>();

  constructor(deps: WebAuthnDeps) {
    this.deps = deps;
  }

  /** A web session: its account choices come here. */
  attach(session: Session): void {
    if (this.sessions.has(session)) return;
    this.sessions.add(session);
    session.on('select-webauthn-account', (_event, details, callback) => this.chooseAccount(details, callback));
  }

  /** A tab's page was made (main/tabs.ts `onView`): its documents get the watcher. */
  watch(contents: WebContents): void {
    if (this.tabs.has(contents.id)) return;
    const tab: Tab = { contents, requests: [], asking: null, choosing: null };
    this.tabs.set(contents.id, tab);
    contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
      const frame = frameOf(processId, routingId);
      if (isMainFrame) {
        // Another page: whatever the one before asked or was told goes with it.
        this.dropAll(tab);
        this.deps.cancel(keyAskId(contents.id));
      } else if (frame) this.dropFrame(tab, frame.frameTreeNodeId);
      if (frame) this.install(tab, frame);
    });
    contents.on('dom-ready', () => this.install(tab, contents.mainFrame));
    contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
      if (isMainFrame) return;
      const frame = frameOf(processId, routingId);
      if (frame) this.install(tab, frame);
    });
    contents.on('console-message', (details) => {
      if (details.level !== 'warning' || !details.message.startsWith(PIN_WARNING)) return;
      let node: number | null = null;
      try {
        node = details.frame?.frameTreeNodeId ?? null;
      } catch {
        node = null;
      }
      const request = [...tab.requests].reverse().find((r) => node === null || r.doc.node === node) ?? tab.requests.at(-1);
      if (request) request.needsPin = true;
    });
    contents.on('render-process-gone', () => {
      this.dropAll(tab);
      this.deps.cancel(keyAskId(contents.id));
    });
    contents.once('destroyed', () => {
      this.dropAll(tab);
      this.tabs.delete(contents.id);
    });
    // A page that was there before its tab was watched.
    if (contents.getURL() && !contents.isLoadingMainFrame()) for (const frame of contents.mainFrame.framesInSubtree) this.install(tab, frame);
  }

  // ----- the watcher in each document --------------------------------------------------------

  private install(tab: Tab, frame: WebFrameMain): void {
    let origin: string;
    let node: number;
    try {
      if (frame.isDestroyed() || tab.contents.isDestroyed()) return;
      origin = frame.origin;
      node = frame.frameTreeNodeId;
    } catch {
      return;
    }
    if (!secureOrigin(origin)) return;
    const doc: Doc = { frame, node, token: randomBytes(9).toString('hex') };
    frame
      .executeJavaScript(watchScript(this.nonce, doc.token))
      .then((answer: unknown) => {
        if (answer === 'set') this.poll(tab, doc);
      })
      .catch(() => undefined);
  }

  /** Asks the document's watcher for its notes, again after every answer, for as long as the document is there. */
  private poll(tab: Tab, doc: Doc): void {
    const loop = (): void => {
      if (doc.frame.isDestroyed() || tab.contents.isDestroyed()) return;
      doc.frame.executeJavaScript(waitScript(this.nonce, doc.token)).then(
        (raw: unknown) => {
          if (raw === null || raw === undefined) return;
          for (const note of readNotes(raw)) this.heard(tab, doc, note);
          loop();
        },
        () => undefined,
      );
    };
    loop();
  }

  private heard(tab: Tab, doc: Doc, note: WebAuthnNote): void {
    if (note.t === 'start') {
      if (tab.requests.length >= MOST_REQUESTS || tab.requests.some((r) => r.doc === doc && r.id === note.id)) return;
      let origin: string;
      try {
        origin = doc.frame.origin;
      } catch {
        return;
      }
      const request: Request = { kind: note.kind, uv: note.uv, discoverable: note.discoverable, timeout: note.timeout, doc, id: note.id, origin, at: Date.now(), timer: null, asked: false, shown: false, needsPin: false, byUser: false };
      tab.requests.push(request);
      request.timer = setTimeout(() => {
        request.timer = null;
        this.showWaiting(tab, request);
      }, SHOW_AFTER_MS);
      return;
    }
    const request = tab.requests.find((r) => r.doc === doc && r.id === note.id);
    if (!request) return;
    this.forget(tab, request);
    const notice = outcome({ request, how: note.how, name: note.name, elapsedMs: Date.now() - request.at, shown: request.shown, needsPin: request.needsPin, byUser: request.byUser });
    if (notice) this.say(tab, noticeQuestion(notice, request.origin, { elsewhere: this.deps.elsewhere() }));
  }

  // ----- what is said --------------------------------------------------------------------------

  private about(tab: Tab): About | null {
    if (tab.contents.isDestroyed()) return null;
    const itemId = this.deps.itemIdFor(tab.contents);
    return itemId ? { at: 'address', itemId } : null;
  }

  private showWaiting(tab: Tab, request: Request): void {
    const about = this.about(tab);
    if (!about || !tab.requests.includes(request) || tab.choosing) return;
    tab.asking = request;
    request.asked = true;
    const question = waitingQuestion(request, request.origin, { elsewhere: this.deps.elsewhere() });
    void this.deps.ask(question, about, { id: keyAskId(tab.contents.id), onShown: () => (request.shown = true) }).then((answer) => {
      if (!answer) return;
      if (tab.asking === request) tab.asking = null;
      if (answer.action === 'cancel' || answer.action === 'elsewhere') this.end(request);
      if (answer.action === 'elsewhere') this.openPage(tab);
    });
  }

  /** A word after a request ended: on the same card, which does not move in again. */
  private say(tab: Tab, question: Question): void {
    const about = this.about(tab);
    if (!about) return;
    void this.deps.ask(question, about, { id: keyAskId(tab.contents.id), still: true }).then((answer) => {
      if (answer?.action === 'elsewhere') this.openPage(tab);
    });
  }

  private openPage(tab: Tab): void {
    if (tab.contents.isDestroyed()) return;
    const url = tab.contents.getURL();
    if (/^https?:\/\//.test(url)) this.deps.openElsewhere(url);
  }

  /** The user ended the request: the watcher aborts it, and the page is told it was not allowed. */
  private end(request: Request): void {
    request.byUser = true;
    try {
      if (!request.doc.frame.isDestroyed()) void request.doc.frame.executeJavaScript(cancelScript(this.nonce, request.doc.token, request.id)).catch(() => undefined);
    } catch {
      // The frame went as the answer came: so did its request.
    }
  }

  // ----- choosing an account ---------------------------------------------------------------------

  private chooseAccount(details: Electron.SelectWebauthnAccountDetails, callback: (credentialId?: string | null) => void): void {
    let done = false;
    const finish = (credentialId?: string): void => {
      if (done) return;
      done = true;
      callback(credentialId);
    };
    let contents: WebContents | undefined;
    let node: number | null = null;
    let origin = '';
    try {
      const frame = details.frame;
      if (frame && !frame.isDestroyed()) {
        contents = webContentsOf.fromFrame(frame);
        node = frame.frameTreeNodeId;
        origin = frame.origin;
      }
    } catch {
      contents = undefined;
    }
    const tab = contents ? this.tabs.get(contents.id) : undefined;
    const about = tab ? this.about(tab) : null;
    if (!tab || !about || details.accounts.length === 0 || !secureOrigin(origin)) return finish();
    const request = [...tab.requests].reverse().find((r) => r.doc.node === node) ?? null;
    const wasUp = tab.asking !== null;
    if (request?.timer) clearTimeout(request.timer);
    if (request) {
      request.timer = null;
      request.asked = true;
    }
    tab.asking = null;
    const choosing = { request, finish };
    tab.choosing = choosing;
    const accounts = details.accounts.map((account) => ({ credentialId: account.credentialId, name: account.name, displayName: account.displayName }));
    void this.deps
      .ask(accountQuestion(origin, accounts), about, {
        id: keyAskId(tab.contents.id),
        ...(wasUp ? { still: true } : {}),
        onShown: () => {
          if (request) request.shown = true;
        },
      })
      .then((answer) => {
        if (tab.choosing === choosing) tab.choosing = null;
        const index = answer ? chosenAccount(answer.action, accounts.length) : null;
        const chosen = index === null ? undefined : accounts[index];
        if (chosen) return finish(chosen.credentialId);
        if (answer && request) request.byUser = true;
        finish();
      });
  }

  // ----- requests that are over --------------------------------------------------------------

  /** A request ended or its document went: its card goes (a word about it may follow). */
  private forget(tab: Tab, request: Request): void {
    tab.requests = tab.requests.filter((r) => r !== request);
    if (request.timer) clearTimeout(request.timer);
    request.timer = null;
    if (tab.asking === request) {
      tab.asking = null;
      this.deps.cancel(keyAskId(tab.contents.id));
    }
    if (tab.choosing?.request === request) {
      const { finish } = tab.choosing;
      tab.choosing = null;
      this.deps.cancel(keyAskId(tab.contents.id));
      finish();
    }
  }

  private dropFrame(tab: Tab, node: number): void {
    for (const request of tab.requests.filter((r) => r.doc.node === node)) this.forget(tab, request);
  }

  private dropAll(tab: Tab): void {
    for (const request of [...tab.requests]) this.forget(tab, request);
    if (tab.choosing) {
      const { finish } = tab.choosing;
      tab.choosing = null;
      finish();
    }
  }
}

const frameOf = (processId: number, routingId: number): WebFrameMain | null => {
  try {
    return webFrameMain.fromId(processId, routingId) ?? null;
  } catch {
    return null;
  }
};
