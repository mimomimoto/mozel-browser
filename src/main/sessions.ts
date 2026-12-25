// Session partitions and their hardening. The chrome UI lives on an in-memory partition, the only place the mozel:
// scheme exists; web tabs live on persist:web.

import { app, session, type Session } from 'electron';
import { acceptLanguages, lowEntropyHints, plainUserAgent, sendsClientHints } from '../shared/browser-identity.ts';
import { saysWhatItIs, type EngineHints } from '../shared/own-agent.ts';
import { refusedForDoor } from '../shared/door.ts';
import type { DownloadManager } from './downloads.ts';
import type { PermissionBroker } from './permissions.ts';
import { addRequestCheck, changeRequestHeaders } from './request-checks.ts';
import { isKeptPartition } from './kept-sign-ins.ts';
import { chromeCheckGranted, chromeDeviceGranted, chromeRequestGranted } from './chrome-permissions.ts';

const CHROME_PARTITION = 'mozel-chrome';
export const WEB_PARTITION = 'persist:web';

export function chromeSession(): Session {
  return session.fromPartition(CHROME_PARTITION);
}

export function webSession(): Session {
  return session.fromPartition(WEB_PARTITION);
}

/**
 * The profile of an agent's tabs: its conversation's own, never the user's. In memory (`agent-<conversation>`) unless
 * the conversation keeps its sign-ins (kept-sign-ins.ts): then `kept`, a `persist:agent-...` profile on disk. Every
 * lent tab gets its profile here, through the tab manager's `sessionFor` in app.ts.
 */
export function agentSession(threadId: string, kept: string | null = null): Session {
  if (kept !== null && !isKeptPartition(kept)) throw new Error('not a kept lend’s profile');
  return session.fromPartition(kept ?? `agent-${threadId}`);
}

/** One memory-only session per private space (no `persist:` prefix, so nothing touches disk). */

export function privateSession(spaceId: string): Session {
  return session.fromPartition(`private-${spaceId}`);
}

/**
 * For the few requests Mozel makes by itself for the user (search suggestions): Chromium's network stack, so the
 * system proxy applies as it does to pages, in a memory-only partition that keeps nothing. No page is shown in it.
 */
export function serviceSession(): Session {
  if (!service) {
    service = session.fromPartition('service');
    // The same plain browser name pages see: Mozel's own requests do not identify the browser.
    service.setUserAgent(cleanUserAgent(service.getUserAgent()));
    service.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    service.setPermissionCheckHandler(() => false);
  }
  return service;
}
let service: Session | null = null;

/** A page's request to capture a screen, window or tab: answered with what the user chose, or with nothing. */
export type ShareChooser = (request: Electron.DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Electron.Streams | null) => void, options: { private?: boolean }) => void;

/** Until the app installs a chooser, nothing is shared. */
let shareChooser: ShareChooser = (_request, callback) => callback(null);

/** How a web session's pages get a screen, window or tab (the app's card, display-share.ts). */
export function chooseSharesWith(chooser: ShareChooser): void {
  shareChooser = chooser;
}

/** The door's port while it is open; null while closed (door.ts `listening`, supplied by the app). */
let doorPort: () => number | null = () => null;

/** Tells the web sessions where the door is, for its second guard (`guardDoor`). */
export function watchDoor(port: () => number | null): void {
  doorPort = port;
}

/**
 * The door's second guard on a web session (shared/door.ts `refusedForDoor`): no request from its pages reaches this
 * machine at the door's port. The web, private-space and agent-tab sessions have it; the chrome session
 * never shows a web page and does not.
 */
function guardDoor(ses: Session): void {
  addRequestCheck(ses, (details) => refusedForDoor(details.url, doorPort()));
}

const agents = new WeakMap<Session, { own: string; plain: string }>();

/** Electron's default user agent for the app, saved before startup replaced it with the plain one. */
let engineAgent: string | null = null;

/**
 * Makes the plain user agent the app's default before the first session exists (shared/browser-identity.ts). A
 * session's own user agent does not reach cross-site frames or shared and service workers; the app default does.
 */
export function presentPlainBrowser(): void {
  if (engineAgent !== null) return;
  engineAgent = app.userAgentFallback;
  app.userAgentFallback = plainUserAgent(engineAgent);
}

/** The engine's brand and platform hints as pages see them, once Mozel's own page has read them (app.ts). */
let engineHintsNow: () => EngineHints | null = () => null;

/** Tells the web sessions where to find the engine's hints, for the matching request headers. */
export function watchEngineHints(hints: () => EngineHints | null): void {
  engineHintsNow = hints;
}

/** A web session's two user agents: Electron's own and the plain one pages see. Undefined for a session Mozel did not set up. */
export function userAgentsOf(ses: Session): { own: string; plain: string } | undefined {
  return agents.get(ses);
}

/** Removes the Electron and app tokens from the UA (shared/browser-identity.ts). */
function cleanUserAgent(ua: string): string {
  return plainUserAgent(ua);
}

/**
 * `private`: a private space's session. Its permission requests are asked every time and nothing is remembered. `space`:
 * that space, for its downloads, which are named only there.
 */
export function hardenWebSession(ses: Session, broker: PermissionBroker, downloads: DownloadManager, options: { private?: boolean; space?: string } = {}): void {
  // The user agent Electron gives the session, before the two tokens are removed: kept for the hosts where Mozel
  // identifies itself (shared/own-agent.ts), so requests to them carry it from the first one.
  const own = agents.get(ses)?.own ?? engineAgent ?? ses.getUserAgent();
  const plain = cleanUserAgent(own);
  agents.set(ses, { own, plain });
  // Accept-Language matches what pages read in `navigator.languages`.
  const languages = acceptLanguages(app.getPreferredSystemLanguages());
  if (languages) ses.setUserAgent(plain, languages);
  else ses.setUserAgent(plain);
  guardDoor(ses);
  changeRequestHeaders(ses, (url, headers) => {
    if (saysWhatItIs(url)) {
      for (const name of Object.keys(headers)) if (name.toLowerCase() === 'user-agent') delete headers[name];
      headers['User-Agent'] = own;
    }
    // The client hints Chromium browsers send and Electron does not, taken from what the engine tells the page.
    const hints = engineHintsNow();
    if (hints && sendsClientHints(url)) {
      const present = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
      for (const [name, value] of Object.entries(lowEntropyHints(hints))) if (!present.has(name)) headers[name] = value;
    }
  });

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    broker.handleRequest(contents, permission, callback, details, options);
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => broker.check(permission, requestingOrigin, options, contents, (details as { mediaType?: string }).mediaType));
  ses.setDevicePermissionHandler(() => false);
  // A page's getDisplayMedia, once the user allowed `display-capture` above: what it may capture is chosen in Mozel's own
  // card. Nothing is given without that choice.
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

  ses.on('will-download', (_event, item) => downloads.handle(item, options.space ?? null, !options.private));

  // Spelling: macOS has its own checker. On Windows and Linux Chromium downloads Hunspell dictionaries from a Google server
  // the first time a text field is used; Mozel makes no request the user did not ask for, so spellcheck stays off there
  // until dictionaries ship with the app.
  ses.setSpellCheckerEnabled(process.platform === 'darwin');
}

/**
 * The chrome UI's session. Its pages get only the clipboard (copy and paste in terminals); everything else is refused,
 * so even a bug in the chrome page cannot turn on a camera or a microphone or hand a link to another app.
 */
export function hardenChromeSession(ses: Session): void {
  // Only Mozel's own page gets anything; a page an agent showed, framed in the conversation, and any other document on
  // this session get nothing (chrome-permissions.ts).
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => callback(chromeRequestGranted(permission, details.requestingUrl)));
  ses.setPermissionCheckHandler((_contents, permission, origin, details) => chromeCheckGranted(permission, origin, details.requestingUrl));
  ses.setDevicePermissionHandler((details) => chromeDeviceGranted(details));
  ses.setSpellCheckerEnabled(process.platform === 'darwin');
}
