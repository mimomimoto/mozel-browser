// Session partitions and their hardening. The chrome UI lives on an in-memory partition
// that is the only place the mozel: scheme exists; web tabs live on persist:web.

import { app, session, type Session, type WebContents } from 'electron';
import { acceptLanguages, lowEntropyHints, plainUserAgent, sendsClientHints } from '../shared/browser-identity.ts';
import { saysWhatItIs, type EngineHints } from '../shared/own-agent.ts';
import { refusedForDoor } from '../shared/door.ts';
import type { DownloadManager } from './downloads.ts';
import type { PermissionBroker } from './permissions.ts';
import { addRequestCheck } from './request-checks.ts';
import { noteMainFrameRequest } from './reconnect.ts';
import { isKeptPartition } from './kept-sign-ins.ts';
import { chromeCheckGranted, chromeRequestGranted } from './chrome-permissions.ts';

export const CHROME_PARTITION = 'mozel-chrome';
export const WEB_PARTITION = 'persist:web';

export function chromeSession(): Session {
  return session.fromPartition(CHROME_PARTITION);
}

export function webSession(): Session {
  return session.fromPartition(WEB_PARTITION);
}

/**
 * The profile of an agent's tabs: its conversation's own, never the user's. In memory (`agent-<conversation>`), unless
 * the conversation keeps its sign-ins (main/kept-sign-ins.ts): then `kept`, a `persist:agent-…` profile of
 * its own on disk. Every lent tab gets its profile here, through the tab manager's `sessionFor` in main/app.ts.
 */
export function agentSession(threadId: string, kept: string | null = null): Session {
  if (kept !== null && !isKeptPartition(kept)) throw new Error('not a kept lend’s profile');
  return session.fromPartition(kept ?? `agent-${threadId}`);
}

/** One memory-only session per private space (no `persist:` prefix → nothing touches disk). */

export function privateSession(spaceId: string): Session {
  return session.fromPartition(`private-${spaceId}`);
}

/**
 * For the few requests Mozel makes by itself on the user's behalf (search suggestions): Chromium's
 * network stack, so the system's proxy applies as it does to pages, in a partition that lives
 * in memory and keeps nothing. No page is ever shown in it.
 */
export function serviceSession(): Session {
  if (!service) {
    service = session.fromPartition('service');
    // The same plain browser name pages see: a request of Mozel's own does not say which browser sent it.
    service.setUserAgent(cleanUserAgent(service.getUserAgent()));
    service.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    service.setPermissionCheckHandler(() => false);
  }
  return service;
}
let service: Session | null = null;

/** A page's request to see a screen, a window or its tab: answered with what the user chose, or with nothing. */
export type ShareChooser = (request: Electron.DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Electron.Streams | null) => void, options: { private?: boolean }) => void;

/** Until the app says how to choose, nothing is shared. */
let shareChooser: ShareChooser = (_request, callback) => callback(null);

/** How a web session's pages are given a screen, a window or their tab (the app's card, main/display-share.ts). */
export function chooseSharesWith(chooser: ShareChooser): void {
  shareChooser = chooser;
}

/** Where the door listens while it is open; null while it is closed (main/door.ts `listening`, given by the app). */
let doorPort: () => number | null = () => null;

/** Tells the web sessions where the door is, for its second guard (`guardDoor`). */
export function watchDoor(port: () => number | null): void {
  doorPort = port;
}

/**
 * The door's second guard on a web session (shared/door.ts `refusedForDoor`): no request of its pages reaches this
 * machine at the door's port. The web, a private space's, an agent's tabs' and the page check's sessions have it;
 * the chrome's own session never shows a web page and does not.
 */
export function guardDoor(ses: Session): void {
  addRequestCheck(ses, (details) => refusedForDoor(details.url, doorPort()));
}

/**
 * A dev server's page checked after a turn (main/page-check.ts): a partition in memory of its own, so that nothing of the
 * user's (sign-ins, sites' storage) is in it; every permission refused, no download kept.
 */
export function checkSession(): Session {
  if (!checked) {
    checked = session.fromPartition('page-check');
    guardDoor(checked);
    checked.setUserAgent(cleanUserAgent(checked.getUserAgent()));
    checked.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    checked.setPermissionCheckHandler(() => false);
    checked.on('will-download', (event) => event.preventDefault());
  }
  return checked;
}
let checked: Session | null = null;

const agents = new WeakMap<Session, { own: string; plain: string }>();

/** The user agent Electron gives the app, kept from before the start made the plain one the default. */
let engineAgent: string | null = null;

/**
 * Makes the plain user agent the app's default, before the first session exists (shared/browser-identity.ts). A
 * session's own user agent does not reach a frame of another site or a shared or service worker; the default does.
 */
export function presentPlainBrowser(): void {
  if (engineAgent !== null) return;
  engineAgent = app.userAgentFallback;
  app.userAgentFallback = plainUserAgent(engineAgent);
}

/** What the engine tells pages of its brands and platform, once Mozel's own page has read it (main/app.ts). */
let engineHintsNow: () => EngineHints | null = () => null;

/** Tells the web sessions where to find the engine's hints, for the headers that go with them. */
export function watchEngineHints(hints: () => EngineHints | null): void {
  engineHintsNow = hints;
}

/** The two user agents of a web session: Electron's own, and the plain one pages are told. Undefined for a session Mozel did not set up. */
export function userAgentsOf(ses: Session): { own: string; plain: string } | undefined {
  return agents.get(ses);
}

/** Removes the Electron and app tokens from the UA (shared/browser-identity.ts). */
export function cleanUserAgent(ua: string): string {
  return plainUserAgent(ua);
}

/** `private`: the session of a private space. Its requests are asked every time and nothing is remembered. */
export function hardenWebSession(ses: Session, broker: PermissionBroker, downloads: DownloadManager, options: { private?: boolean } = {}): void {
  // What Electron gives the session to say, before the two tokens are taken out: kept for the hosts where Mozel
  // says what it is (shared/own-agent.ts). A request to them carries it from the first one on.
  const own = agents.get(ses)?.own ?? engineAgent ?? ses.getUserAgent();
  const plain = cleanUserAgent(own);
  agents.set(ses, { own, plain });
  // The languages the requests ask for are the ones pages read in `navigator.languages`.
  const languages = acceptLanguages(app.getPreferredSystemLanguages());
  if (languages) ses.setUserAgent(plain, languages);
  else ses.setUserAgent(plain);
  guardDoor(ses);
  // Which method each page's own request used: a page that failed offline loads again by itself only if it was not a
  // posted form (main/reconnect.ts). It cancels nothing.
  addRequestCheck(ses, (details) => {
    noteMainFrameRequest(details);
    return false;
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    if (saysWhatItIs(details.url)) {
      for (const name of Object.keys(headers)) if (name.toLowerCase() === 'user-agent') delete headers[name];
      headers['User-Agent'] = own;
    }
    // The client hints Chromium browsers send and Electron does not, as the engine tells them to the page.
    const hints = engineHintsNow();
    if (hints && sendsClientHints(details.url)) {
      const present = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
      for (const [name, value] of Object.entries(lowEntropyHints(hints))) if (!present.has(name)) headers[name] = value;
    }
    callback({ requestHeaders: headers });
  });

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    broker.handleRequest(contents, permission, callback, details, options);
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => broker.check(permission, requestingOrigin, options, contents, (details as { mediaType?: string }).mediaType));
  ses.setDevicePermissionHandler(() => false);
  // A page's getDisplayMedia, once the user allowed it (the `display-capture` request above): what it may see is chosen
  // in Mozel's own card. Nothing is given without that choice.
  ses.setDisplayMediaRequestHandler((request, callback) => shareChooser(request, callback, options));

  ses.on('select-hid-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  ses.on('select-usb-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  ses.on('select-serial-port', (event, _portList, _contents, callback) => {
    event.preventDefault();
    callback('');
  });

  ses.on('will-download', (_event, item, contents) => {
    downloads.handle(item, contents);
  });

  // Spelling: macOS has its own checker. On Windows and Linux Chromium downloads Hunspell
  // dictionaries from a Google server the first time a text field is used; Mozel makes no
  // request the user did not ask for, so it stays off there until dictionaries ship with the app.
  ses.setSpellCheckerEnabled(process.platform === 'darwin');
}

/**
 * The chrome UI's own session. Its pages ask for nothing but the clipboard (copy and paste in
 * terminals); everything else is refused, so that even a fault in the chrome page could not
 * turn on a camera or hand a link to another app.
 *
 * One thing more, and only for a time: the microphone (never the camera), while a dictation
 * the user began is under way. `mayListen` says whether that is so for the page that asks
 * (main/dictation.ts): the window's own page, between the press that begins a dictation and
 * its end.
 */
export function hardenChromeSession(ses: Session, mayListen: (contents: WebContents | null) => boolean = () => false): void {
  // Only Mozel's own page is given anything; a page an agent showed, framed in the conversation, and every other
  // document on this session get nothing (main/chrome-permissions.ts).
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const kinds = permission === 'media' ? ((details as { mediaTypes?: string[] }).mediaTypes ?? []) : [];
    callback(chromeRequestGranted(permission, details.requestingUrl, kinds, () => mayListen(contents)));
  });
  ses.setPermissionCheckHandler((contents, permission, origin, details) => chromeCheckGranted(permission, origin, details.requestingUrl, (details as { mediaType?: string }).mediaType, () => mayListen(contents)));
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(process.platform === 'darwin');
}
