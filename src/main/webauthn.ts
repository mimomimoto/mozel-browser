// Security keys: a card beside the tab's address while a page waits for a security key. Chromium does WebAuthn
// itself (finding the key, origin and relying-party checks, the request and the answer), but Electron 45 shows no
// dialog and tells the main process nothing while a request waits (no event, no permission check). Without this, a
// page waiting for a touch would show nothing.
//
// - Every document of a tab on a secure origin gets the watcher from shared/webauthn-page.ts in an isolated world,
//   at commit and again when ready. Main long-polls it for notes: a modal request began or ended (and how).
// - A request still waiting after SHOW_AFTER_MS shows "Touch your security key" ("Insert your security key" while none is
//   plugged in) with Cancel (which aborts the request through the watcher, so the page gets NotAllowedError) and, when
//   another app is the default browser, "Open in Default Browser". Not before it is known whose the request is: a key that
//   wants its PIN is asked for that first.
// - Electron's `select-webauthn-account` (several accounts on one key) is answered on the same card with a row per
//   account. The request waits until one is chosen or Cancel.
// - Electron cancels a request whose key needs a PIN (it cannot ask for one) and logs PIN_WARNING to the page's
//   console. Main listens for it and says so after the request ends.
// - Notes from the page's world are validated (readNotes) and affect only its own card: the wording is Mozel's, and
//   the site shown is the frame's origin as main knows it. docs/SECURITY.md, "Security keys".
// - Mozel's own path: a request waits for main's word before Chromium hears of it (`choose`). Main looks at the keys
//   plugged in (main/key-path.ts, `look`); where one of them would be asked for its PIN, Mozel does the request: its card
//   asks for the PIN, main/key-path.ts speaks to the key, and the page gets the answer (`resultScript`), or the error a
//   browser would give and a card that says why. Otherwise Chromium does it, as ever. Only one of the two speaks to a key
//   at a time: when a key is plugged in while Chromium waits, its request is taken back first (`keyPlugged`). And when
//   Chromium ends a request with NotAllowedError all the same, main looks once more (`decide`).
// - A frame's request goes to Chromium for a moment first (`vet`), which refuses one that the pages above the frame do not
//   allow (their permissions policy): only one that Chromium let in is taken for Mozel to do.
// - Each request leaves a few lines in a log on this computer, without the site or the account (main/key-trace.ts).

import { randomBytes } from 'node:crypto';
import { webContents as webContentsOf, webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import type { About, Answer, Question } from '../shared/ask.ts';
import { cancelScript, decideScript, holdScript, readNotes, resultScript, waitScript, watchScript, type WebAuthnEnd, type WebAuthnNote } from '../shared/webauthn-page.ts';
import { forSecurityKey, readKeyOptions, type KeyOptions, type KeyResult } from '../shared/webauthn-request.ts';
import { accountQuestion, busyQuestion, chosenAccount, insertQuestion, keyAskId, keyFailureQuestion, needsVerification, noticeQuestion, outcome, PIN_WARNING, pinQuestion, secureOrigin, SHOW_AFTER_MS, timedOut, touchQuestion, waitingQuestion, type KeyFailure, type KeyRequest } from '../shared/webauthn.ts';
import { mayWantPin } from './fido/client.ts';
import { KeyPathError, type KeyPath, type KeyUse } from './key-path.ts';
import { howAsked } from './key-trace.ts';

/** Most concurrent requests per tab, so a page cannot flood main. */
const MOST_REQUESTS = 8;
/** How long main waits after a request ended for Electron's warning that the key wants its PIN (it may come after). */
const PIN_GRACE_MS = 300;
/** How long main looks at the keys plugged in before the request is Chromium's (the watcher waits a little longer). */
const LOOK_MS = 1_500;
/**
 * How long a frame's request is Chromium's to refuse, before Mozel does it. What the pages above the frame do not allow is
 * refused as the call is made, the rest of its checks take a few milliseconds.
 */
const VET_MS = 250;
/** How often a card that waits to know whose the request is looks again. */
const AGAIN_MS = 60;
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
  /** Keeps a line about a request (main/key-trace.ts). */
  trace: (line: string) => void;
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
  /** Its number in the trace. */
  number: number;
  origin: string;
  /** Asked in a frame. */
  framed: boolean;
  /** The tab's page, where the frame that asks is of another origin than a page above it; null otherwise. */
  topOrigin: string | null;
  /** A frame's: Chromium let it in, so the pages above it allow it to ask. */
  vetted: boolean;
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
  /** Who has it: the watcher, which waits for main's word; Chromium; or Mozel's own path. */
  by: 'nobody' | 'chromium' | 'mozel';
  /** Aborted when the request is over, or its document gone. */
  life: AbortController;
  /** Its options for Mozel's own path (validated), null when the page's could not be read. */
  options: KeyOptions | null;
  /** No key was plugged in when main looked. */
  noKey: boolean;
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
  private requests = 0;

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
      const place = placeOf(doc.frame);
      if (!place) return;
      const request: Request = { kind: note.kind, uv: note.uv, discoverable: note.discoverable, timeout: note.timeout, doc, id: note.id, number: (this.requests += 1), ...place, vetted: false, at: Date.now(), timer: null, asked: false, shown: false, needsPin: false, byUser: false, by: note.hold ? 'nobody' : 'chromium', life: new AbortController(), options: readKeyOptions(note.options), noKey: false, taken: null };
      tab.requests.push(request);
      this.trace(tab, request, howAsked(request, note.hold));
      this.showLater(tab, request, SHOW_AFTER_MS);
      if (note.hold) void this.choose(tab, request);
      return;
    }
    const request = tab.requests.find((r) => r.doc === doc && r.id === note.id);
    if (!request) return;
    if (note.t === 'abort') {
      // The page's own abort: Mozel's path ends it (and forgets it), or nobody had it yet.
      if (request.taken) request.taken.abort();
      else this.forget(tab, request);
      return;
    }
    if (request.taken) return;
    if (note.wait) {
      void this.decide(tab, request, note);
      return;
    }
    this.finish(tab, request, note.how, note.name);
  }

  /** The request is over: its card closes, and a message about how it ended may follow. */
  private finish(tab: Tab, request: Request, how: WebAuthnEnd, name: string | null): void {
    this.forget(tab, request);
    const elapsedMs = Date.now() - request.at;
    const notice = outcome({ request, how, name, elapsedMs, shown: request.shown, needsPin: request.needsPin, byUser: request.byUser });
    this.trace(tab, request, `Chromium ended it: ${name ?? how} after ${elapsedMs} ms${request.needsPin ? ', for want of the PIN' : ''}${notice ? `; the card says "${notice}"` : ''}`);
    if (notice) this.say(tab, noticeQuestion(notice, request.origin, { elsewhere: this.deps.elsewhere() }));
  }

  // ----- Mozel's own path: a key that needs its PIN ------------------------------------------------

  /** Whose the request is with the keys plugged in now. Chromium's where Mozel's path has no part in it. */
  private async look(tab: Tab, request: Request): Promise<KeyUse> {
    const from = Date.now();
    const use = await this.lookAt(tab, request);
    request.noKey = use.by === 'none';
    this.trace(tab, request, `looked for ${Date.now() - from} ms: ${use.seen.length > 0 ? use.seen.join(' | ') : 'no key'} -> ${use.by === 'mozel' ? 'Mozel asks for the PIN' : 'Chromium'}`);
    return use;
  }

  private async lookAt(tab: Tab, request: Request): Promise<KeyUse> {
    const chromium = (why: string): KeyUse => ({ by: 'chromium', nth: 0, seen: [`not looked: ${why}`] });
    const chrome = this.deps.chromeFor(tab.contents);
    if (!this.deps.keyPath || !chrome) return chromium('no window to reach a key through');
    if (!request.options) return chromium('the request could not be read');
    if (!forSecurityKey(request.options)) return chromium('not for a security key');
    try {
      return await this.deps.keyPath.look(chrome, request.options, { origin: request.origin, ms: LOOK_MS, signal: request.life.signal });
    } catch (error) {
      return chromium(error instanceof Error ? error.message : String(error));
    }
  }

  /** Tells the watcher who does the request; whether it was still waiting to hear it. */
  private async tell(request: Request, take: boolean): Promise<boolean> {
    try {
      if (request.doc.frame.isDestroyed()) return false;
      return (await request.doc.frame.executeJavaScript(decideScript(this.nonce, request.doc.token, request.id, take))) === true;
    } catch {
      // The frame went away with its request.
      return false;
    }
  }

  /** The page's call waits: Mozel does the request where the key will want its PIN, Chromium otherwise. */
  private async choose(tab: Tab, request: Request): Promise<void> {
    const use = await this.look(tab, request);
    const wanted = (): boolean => use.by === 'mozel' && !request.byUser && tab.requests.includes(request);
    // (Not let in: Chromium has said so to the page, or the request is over in another way.)
    if (wanted() && request.framed && !request.vetted && !(await this.vet(tab, request))) return;
    const take = wanted();
    // Chromium's clock for the request starts now (`timedOut`).
    request.at = Date.now();
    request.by = take ? 'mozel' : 'chromium';
    const waited = await this.tell(request, take);
    if (!tab.requests.includes(request)) return;
    if (take && waited) return this.takeOver(tab, request, use.nth);
    request.by = 'chromium';
    // A card that is up asks for a key to be plugged in or touched, as it is now.
    if (request.asked) this.showWaiting(tab, request);
  }

  /**
   * A frame's request that Mozel is to do goes to Chromium first: one the pages above the frame do not allow is refused
   * there, at once and in Chromium's words. One that still waits a moment later was let in, and is taken back. False when
   * it is over, or could not be taken back.
   */
  private async vet(tab: Tab, request: Request): Promise<boolean> {
    request.at = Date.now();
    if (!(await this.tell(request, false))) return false;
    await new Promise((resolve) => setTimeout(resolve, VET_MS));
    if (!tab.requests.includes(request) || request.byUser) return false;
    request.vetted = await this.hold(request);
    if (!request.vetted) request.by = 'chromium';
    return request.vetted;
  }

  /**
   * A key was plugged in, as the chrome page saw it: a request Chromium waits on is taken back and looked at again, so
   * that a key that wants its PIN is asked for it, whenever it comes. Chromium goes on with the others.
   */
  keyPlugged(chrome: WebContents): void {
    for (const tab of this.tabs.values()) {
      if (tab.contents.isDestroyed() || this.deps.chromeFor(tab.contents)?.id !== chrome.id) continue;
      for (const request of tab.requests) if (request.by === 'chromium' && request.options && forSecurityKey(request.options) && mayWantPin(request.options)) void this.takeBack(tab, request);
    }
  }

  private async takeBack(tab: Tab, request: Request): Promise<void> {
    this.trace(tab, request, 'a key was plugged in');
    request.by = 'nobody';
    // (A frame's that Chromium still had was let in: a refusal of the pages above it is there as soon as it is asked.)
    request.vetted = await this.hold(request);
    if (!tab.requests.includes(request)) return;
    if (request.vetted) await this.choose(tab, request);
    else request.by = 'chromium';
  }

  /** Takes the call back from Chromium; whether it had it still. The watcher waits for main's word then. */
  private async hold(request: Request): Promise<boolean> {
    try {
      return !request.doc.frame.isDestroyed() && (await request.doc.frame.executeJavaScript(holdScript(this.nonce, request.doc.token, request.id))) === true;
    } catch {
      return false;
    }
  }

  /**
   * Chromium ended the request with NotAllowedError and the watcher waits: Mozel takes it over when the key wanted its
   * PIN (Electron's warning, a request that needs user verification, which a PIN-only key fails after the touch, or a
   * key that is found to want it now), its options were read, it did not run out of time or get cancelled, and, for a
   * frame's, Chromium had let it in before (a refusal of the pages above it stands).
   */
  private async decide(tab: Tab, request: Request, { how, name, after }: { how: WebAuthnEnd; name: string | null; after: number }): Promise<void> {
    if (after >= VET_MS) request.vetted = true;
    const mayTake = (): boolean => this.deps.keyPath !== null && request.options !== null && forSecurityKey(request.options) && (!request.framed || request.vetted) && !request.byUser && tab.requests.includes(request);
    const late = timedOut(request.timeout, Date.now() - request.at);
    if (!request.needsPin && !needsVerification(request)) {
      const until = Date.now() + PIN_GRACE_MS;
      while (!request.needsPin && Date.now() < until && tab.requests.includes(request)) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    let take = mayTake() && !late;
    let nth = 0;
    if (take) {
      const use = await this.look(tab, request);
      if (use.by === 'mozel') nth = use.nth;
      else take = request.needsPin || needsVerification(request);
    }
    take &&= mayTake();
    request.by = take ? 'mozel' : 'chromium';
    const waited = await this.tell(request, take);
    if (!take || !waited) return this.finish(tab, request, how, name);
    await this.takeOver(tab, request, nth);
  }

  private async takeOver(tab: Tab, request: Request, nth: number): Promise<void> {
    const controller = new AbortController();
    request.taken = controller;
    request.by = 'mozel';
    // A card of this request is up already: the next one takes its place without animating in.
    let still = request.asked;
    if (request.timer) clearTimeout(request.timer);
    request.timer = null;
    tab.asking = null;
    const id = keyAskId(tab.contents.id);
    // Each card takes the place of the one before it, without animating in again; Cancel on any of them ends the request.
    let shown = 0;
    const show = async (question: Question): Promise<{ answer: Answer | null; replaced: boolean }> => {
      const about = this.about(tab);
      if (!about || controller.signal.aborted) return { answer: null, replaced: false };
      this.trace(tab, request, `the card says "${headOf(question)}"${question.field?.error ? `: ${question.field.error}` : ''}`);
      const turn = (shown += 1);
      const asked = this.deps.ask(question, about, { id, still, onShown: () => (request.shown = true) });
      still = true;
      const answer = await asked;
      // A card that another of this request took the place of (the key was pulled out) was not answered by the user.
      return { answer, replaced: answer === null && turn !== shown };
    };
    const cancel = (): void => {
      request.byUser = true;
      controller.abort();
    };
    const orCancel = ({ answer }: { answer: Answer | null }): void => {
      if (answer?.action === 'cancel') cancel();
    };
    const options = request.options!;
    let outcome: { ok: true; value: KeyResult } | { ok: false; name: string; message: string };
    let failure: KeyFailure | null = null;
    try {
      const chrome = this.deps.chromeFor(tab.contents);
      if (!chrome || !this.deps.keyPath) throw new KeyPathError('failed', 'NotAllowedError', 'No window to reach the key through.');
      const value = await this.deps.keyPath.run(chrome, options, {
        origin: request.origin,
        topOrigin: request.topOrigin,
        nth,
        signal: controller.signal,
        onWaiting: () => void show(insertQuestion(request.origin)).then(orCancel),
        onBusy: () => void show(busyQuestion(request.origin)).then(orCancel),
        onTouch: () => void show(touchQuestion(request.origin, options.kind)).then(orCancel),
        askPin: async (state) => {
          const { answer, replaced } = await show(pinQuestion(request.origin, state));
          if (answer?.action === 'pin' && answer.value !== undefined) return answer.value;
          if (!replaced) cancel();
          return null;
        },
        chooseAccount: async (accounts) => {
          const { answer, replaced } = await show(accountQuestion(request.origin, accounts.map((one) => ({ name: one.name ?? undefined, displayName: one.displayName ?? undefined }))));
          const place = answer ? chosenAccount(answer.action, accounts.length) : null;
          if (place === null && !replaced) cancel();
          return place;
        },
      });
      outcome = { ok: true, value };
      this.trace(tab, request, 'Mozel answered the page');
    } catch (error) {
      const known = error instanceof KeyPathError ? error : null;
      failure = request.byUser || controller.signal.aborted ? null : (known?.failure ?? 'failed');
      outcome = { ok: false, name: known?.domName ?? 'NotAllowedError', message: NOT_ALLOWED };
      this.trace(tab, request, `Mozel ended it: ${request.byUser ? 'Cancel' : controller.signal.aborted ? 'the page gave up' : (failure ?? outcome.name)} (${error instanceof Error ? error.message : String(error)})`);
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

  private showLater(tab: Tab, request: Request, ms: number): void {
    request.timer = setTimeout(() => {
      request.timer = null;
      this.showWaiting(tab, request);
    }, ms);
  }

  /** The card while Chromium has the request; again when what it asks for has changed (a key was plugged in). */
  private showWaiting(tab: Tab, request: Request): void {
    const about = this.about(tab);
    if (!about || !tab.requests.includes(request) || tab.choosing || request.taken) return;
    // Whose it is is not known yet: "Touch your security key" would be wrong for one that wants its PIN first.
    if (request.by === 'nobody') return this.showLater(tab, request, AGAIN_MS);
    const still = request.asked;
    tab.asking = request;
    request.asked = true;
    const question = waitingQuestion(request, request.origin, { elsewhere: this.deps.elsewhere(), onKey: !request.options || forSecurityKey(request.options), noKey: request.noKey });
    this.trace(tab, request, `the card says "${headOf(question)}"`);
    void this.deps.ask(question, about, { id: keyAskId(tab.contents.id), still, onShown: () => (request.shown = true) }).then((answer) => {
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

  /** A line about a request in the log on this computer; nothing of a private window's. */
  private trace(tab: Tab, request: Request, line: string): void {
    try {
      if (!tab.contents.isDestroyed() && tab.contents.session.isPersistent()) this.deps.trace(`#${request.number} ${line}`);
    } catch {
      // The tab went away meanwhile.
    }
  }

  // ----- requests that are over --------------------------------------------------------------

  /** A request ended or its document went away: its card closes (a message about it may follow). */
  private forget(tab: Tab, request: Request): void {
    tab.requests = tab.requests.filter((r) => r !== request);
    // What Mozel was doing with the key for it stops too.
    request.life.abort();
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

/** Where a document stands: its origin, and for a frame below a page of another origin the tab's page's; null when it is gone. */
function placeOf(frame: WebFrameMain): { origin: string; framed: boolean; topOrigin: string | null } | null {
  try {
    const { origin } = frame;
    let top = frame;
    let across = false;
    for (let above = frame.parent; above; above = above.parent) {
      top = above;
      across ||= above.origin !== origin;
    }
    return { origin, framed: top !== frame, topOrigin: across ? top.origin : null };
  } catch {
    return null;
  }
}

/** A card's title, for the trace: the titles of these cards are words alone, a site is named below them. */
const headOf = (question: Question): string => question.title.filter((part) => typeof part === 'string').join('');

const frameOf = (processId: number, routingId: number): WebFrameMain | null => {
  try {
    return webFrameMain.fromId(processId, routingId) ?? null;
  } catch {
    return null;
  }
};
