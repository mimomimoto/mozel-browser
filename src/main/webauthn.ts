// Security keys: a card beside the tab's address while a page waits for a security key. Chromium does WebAuthn
// itself (finding the key, origin and relying-party checks, the request and the answer), but Electron 45 shows no
// dialog and tells the main process nothing while a request waits (no event, no permission check). Without this, a
// page waiting for a touch would show nothing.
//
// - Every document of a tab on a secure origin gets the watcher from shared/webauthn-page.ts in an isolated world,
//   at commit and again when ready. Main long-polls it for notes: a modal request began or ended (and how).
// - A request still waiting after SHOW_AFTER_MS shows "Touch your security key" with Cancel (which aborts the request
//   through the watcher, so the page gets NotAllowedError) and, when another app is the default browser, "Open in
//   Default Browser".
// - Electron's `select-webauthn-account` (several accounts on one key) is answered on the same card with a row per
//   account. The request waits until one is chosen or Cancel.
// - Electron cancels a request whose key needs a PIN (it cannot ask for one) and logs PIN_WARNING to the page's
//   console. Main listens for it and says so after the request ends.
// - Notes from the page's world are validated (readNotes) and affect only its own card: the wording is Mozel's, and
//   the site shown is the frame's origin as main knows it. docs/SECURITY.md, "Security keys".
// - Mozel's own path: when Chromium ends a top-level document's request with NotAllowedError and the key wanted its
//   PIN (the warning, or a request that needs user verification), the watcher waits for main's word (`decide`). Main
//   takes the request over: its card asks for the PIN, main/key-path.ts does the request with the key, and the page
//   gets the answer (`resultScript`), or the error a browser would give and a card that says why.

import { randomBytes } from 'node:crypto';
import { webContents as webContentsOf, webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import type { About, Answer, Question } from '../shared/ask.ts';
import { cancelScript, decideScript, readNotes, resultScript, waitScript, watchScript, type WebAuthnEnd, type WebAuthnNote } from '../shared/webauthn-page.ts';
import { readKeyOptions, type KeyOptions, type KeyResult } from '../shared/webauthn-request.ts';
import { accountQuestion, chosenAccount, insertQuestion, keyAskId, keyFailureQuestion, needsVerification, noticeQuestion, outcome, PIN_WARNING, pinQuestion, secureOrigin, SHOW_AFTER_MS, timedOut, touchQuestion, waitingQuestion, type KeyFailure, type KeyRequest } from '../shared/webauthn.ts';
import { KeyPathError, type KeyPath } from './key-path.ts';

/** Most concurrent requests per tab, so a page cannot flood main. */
const MOST_REQUESTS = 8;
/** How long main waits after a request ended for Electron's warning that the key wants its PIN (it may come after). */
const PIN_GRACE_MS = 300;
/** What the page is told when the request did not succeed, as Chromium says it. */
const NOT_ALLOWED = 'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.';

interface WebAuthnDeps {
  ask: (question: Question, about: About, options: { id: string; still?: boolean; onShown?: () => void }) => Promise<Answer | null>;
  cancel: (id: string) => void;
  itemIdFor: (contents: WebContents) => string | null;
  /** Another app is the default browser, so the page can be opened there. */
  elsewhere: () => boolean;
  openElsewhere: (url: string) => void;
  /** The chrome page of the window the tab is in: Mozel's own path reaches the key through it. */
  chromeFor: (contents: WebContents) => WebContents | null;
  /** Mozel's own path for a key that needs its PIN; null where it cannot run. */
  keyPath: KeyPath | null;
}

/** One document's watcher. */
interface Doc {
  frame: WebFrameMain;
  /** The frame's tree node id: stable across its documents and readable after the frame is gone. */
  node: number;
  token: string;
}

interface Request extends KeyRequest {
  doc: Doc;
  id: number;
  origin: string;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Its card was requested (it waited long enough). */
  asked: boolean;
  /** Its card has been on screen (its tab was in view). */
  shown: boolean;
  /** Electron reported that the key needs its PIN. */
  needsPin: boolean;
  /** The user ended it (Cancel, or opening in the default browser). */
  byUser: boolean;
  /** Its options for Mozel's own path (validated), null when the page's could not be read. */
  options: KeyOptions | null;
  /** Asked by the tab's top-level document: only those are taken over. */
  top: boolean;
  /** Taken over by Mozel's own path: ends it (Cancel, the page's abort, the page going). */
  taken: AbortController | null;
}

interface Tab {
  contents: WebContents;
  requests: Request[];
  /** The request whose card is up, or waiting for its tab to come into view. */
  asking: Request | null;
  /** An account choice in progress: its request and Electron's callback, called once. */
  choosing: { request: Request | null; finish: (credentialId?: string) => void } | null;
}

export class WebAuthnWatch {
  /** The event name main uses to talk to the watchers, random per launch so no page can know it in advance. */
  private readonly nonce = `mozel-${randomBytes(12).toString('hex')}`;
  private readonly deps: WebAuthnDeps;
  private readonly tabs = new Map<number, Tab>();
  private readonly sessions = new WeakSet<Session>();

  constructor(deps: WebAuthnDeps) {
    this.deps = deps;
  }

  /** Registers a web session so its account choices come here. */
  attach(session: Session): void {
    if (this.sessions.has(session)) return;
    this.sessions.add(session);
    session.on('select-webauthn-account', (_event, details, callback) => this.chooseAccount(details, callback));
  }

  /** A tab's page was created (`onView` in main/tabs.ts): its documents get the watcher. */
  watch(contents: WebContents): void {
    if (this.tabs.has(contents.id)) return;
    const tab: Tab = { contents, requests: [], asking: null, choosing: null };
    this.tabs.set(contents.id, tab);
    contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
      const frame = frameOf(processId, routingId);
      if (isMainFrame) {
        // A new page: drop whatever the previous one requested or was shown.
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
    // The page was already loaded before the tab was watched.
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

  /** Polls the document's watcher for notes, again after every answer, while the document exists. */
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
      let top: boolean;
      try {
        top = doc.frame.parent === null;
      } catch {
        top = false;
      }
      const request: Request = { kind: note.kind, uv: note.uv, discoverable: note.discoverable, timeout: note.timeout, doc, id: note.id, origin, at: Date.now(), timer: null, asked: false, shown: false, needsPin: false, byUser: false, options: readKeyOptions(note.options), top, taken: null };
      tab.requests.push(request);
      request.timer = setTimeout(() => {
        request.timer = null;
        this.showWaiting(tab, request);
      }, SHOW_AFTER_MS);
      return;
    }
    const request = tab.requests.find((r) => r.doc === doc && r.id === note.id);
    if (!request) return;
    if (note.t === 'abort') {
      request.taken?.abort();
      return;
    }
    if (request.taken) return;
    if (note.wait) {
      void this.decide(tab, request, note.how, note.name);
      return;
    }
    this.finish(tab, request, note.how, note.name);
  }

  /** The request is over: its card closes, and a message about how it ended may follow. */
  private finish(tab: Tab, request: Request, how: WebAuthnEnd, name: string | null): void {
    this.forget(tab, request);
    const notice = outcome({ request, how, name, elapsedMs: Date.now() - request.at, shown: request.shown, needsPin: request.needsPin, byUser: request.byUser });
    if (notice) this.say(tab, noticeQuestion(notice, request.origin, { elsewhere: this.deps.elsewhere() }));
  }

  // ----- Mozel's own path: a key that needs its PIN ------------------------------------------------

  /**
   * Chromium ended the request with NotAllowedError and the watcher waits: Mozel takes it over when the key wanted its
   * PIN (Electron's warning, or a request that needs user verification, which a PIN-only key fails after the touch),
   * the request is the top-level document's, its options were read, and it did not run out of time or get cancelled.
   */
  private async decide(tab: Tab, request: Request, how: WebAuthnEnd, name: string | null): Promise<void> {
    if (!request.needsPin && !needsVerification(request)) {
      const until = Date.now() + PIN_GRACE_MS;
      while (!request.needsPin && Date.now() < until && tab.requests.includes(request)) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const take =
      this.deps.keyPath !== null && request.options !== null && request.top && !request.byUser && tab.requests.includes(request) && (request.needsPin || needsVerification(request)) && !timedOut(request.timeout, Date.now() - request.at);
    try {
      if (!request.doc.frame.isDestroyed()) await request.doc.frame.executeJavaScript(decideScript(this.nonce, request.doc.token, request.id, take));
    } catch {
      // The frame went away with its request.
    }
    if (!take) return this.finish(tab, request, how, name);
    await this.takeOver(tab, request);
  }

  private async takeOver(tab: Tab, request: Request): Promise<void> {
    const controller = new AbortController();
    request.taken = controller;
    if (request.timer) clearTimeout(request.timer);
    request.timer = null;
    tab.asking = null;
    const id = keyAskId(tab.contents.id);
    // Each card takes the place of the one before it, without animating in again; Cancel on any of them ends the request.
    const show = (question: Question): Promise<Answer | null> => {
      const about = this.about(tab);
      if (!about || controller.signal.aborted) return Promise.resolve(null);
      return this.deps.ask(question, about, { id, still: true, onShown: () => (request.shown = true) });
    };
    const cancelled = (answer: Answer | null): void => {
      if (answer?.action === 'cancel') {
        request.byUser = true;
        controller.abort();
      }
    };
    const options = request.options!;
    let outcome: { ok: true; value: KeyResult } | { ok: false; name: string; message: string };
    let failure: KeyFailure | null = null;
    try {
      const chrome = this.deps.chromeFor(tab.contents);
      if (!chrome || !this.deps.keyPath) throw new KeyPathError('failed', 'NotAllowedError', 'No window to reach the key through.');
      const value = await this.deps.keyPath.run(chrome, options, {
        origin: request.origin,
        signal: controller.signal,
        onWaiting: () => void show(insertQuestion(request.origin)).then(cancelled),
        onTouch: () => void show(touchQuestion(request.origin, options.kind)).then(cancelled),
        askPin: async (state) => {
          const answer = await show(pinQuestion(request.origin, state));
          if (answer?.action === 'pin' && answer.value !== undefined) return answer.value;
          cancelled(answer ?? { action: 'cancel', remember: false });
          return null;
        },
      });
      outcome = { ok: true, value };
    } catch (error) {
      const known = error instanceof KeyPathError ? error : null;
      failure = request.byUser || controller.signal.aborted ? null : (known?.failure ?? 'failed');
      outcome = { ok: false, name: known?.domName ?? 'NotAllowedError', message: NOT_ALLOWED };
    }
    request.taken = null;
    try {
      if (!request.doc.frame.isDestroyed()) await request.doc.frame.executeJavaScript(resultScript(this.nonce, request.doc.token, request.id, outcome));
    } catch {
      // The page went away; nothing to tell it.
    }
    this.forget(tab, request);
    // The path's last card (the touch, the PIN) is not the tab's waiting card: it goes here, or a message takes its place.
    if (failure) this.say(tab, keyFailureQuestion(failure, request.origin, options.kind));
    else this.deps.cancel(id);
  }

  // ----- cards ---------------------------------------------------------------------------------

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

  /** A message after a request ended, on the same card without animating it in again. */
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

  /** The user ended the request: the watcher aborts it and the page gets NotAllowedError. */
  private end(request: Request): void {
    request.byUser = true;
    try {
      if (!request.doc.frame.isDestroyed()) void request.doc.frame.executeJavaScript(cancelScript(this.nonce, request.doc.token, request.id)).catch(() => undefined);
    } catch {
      // The frame went away with its request.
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

  /** A request ended or its document went away: its card closes (a message about it may follow). */
  private forget(tab: Tab, request: Request): void {
    tab.requests = tab.requests.filter((r) => r !== request);
    // What Mozel was doing with the key for it stops too.
    request.taken?.abort();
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
