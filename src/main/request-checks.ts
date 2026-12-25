// Looks at every web-session request before it is sent: whether it goes at all, and with which headers. Electron keeps
// one `onBeforeRequest` listener per session (a second replaces the first), so all checks of a session share the one
// listener installed here: the tracker blocker's (blocker.ts) and the door's second guard (sessions.ts).
//
// While a session has any listener of Electron's `webRequest`, Electron leaves out Chromium's own request path for
// extensions (measured with 45.8.2: an extension's chrome.webRequest hears nothing and its declarativeNetRequest rules
// do nothing). So a session can stand aside: its listeners go, and what they did is done by rules in the engine
// (main/request-path.ts).

import type { OnBeforeRequestListenerDetails, Session } from 'electron';

/** True cancels the request. */
type RequestCheck = (details: OnBeforeRequestListenerDetails) => boolean;
/** Changes a request's headers in place. */
type HeaderChange = (url: string, headers: Record<string, string>) => void;

/**
 * The URL filter of the one listener. `*://` covers only http and https (in Electron 45 it misses WebSockets), so
 * WebSockets are listed too; a check that is about pages only looks at the scheme.
 */
const URLS = ['*://*/*', 'ws://*/*', 'wss://*/*'];

interface Looked {
  checks: RequestCheck[];
  headers: HeaderChange | null;
  aside: boolean;
}

const looked = new WeakMap<Session, Looked>();

const of = (ses: Session): Looked => {
  let known = looked.get(ses);
  if (!known) looked.set(ses, (known = { checks: [], headers: null, aside: false }));
  return known;
};

/** Adds a check to a session's requests; the session's first check installs the listener. */
export function addRequestCheck(ses: Session, check: RequestCheck): void {
  const here = of(ses);
  here.checks.push(check);
  if (here.checks.length === 1 && !here.aside) listenBefore(ses, here);
}

/** Says how the headers of a session's requests are changed. */
export function changeRequestHeaders(ses: Session, change: HeaderChange): void {
  const here = of(ses);
  here.headers = change;
  if (!here.aside) listenHeaders(ses, here);
}

/** Takes the session's listeners away (`aside`), so that Chromium's own path for extensions is taken, or puts them back. */
export function standAside(ses: Session, aside: boolean): void {
  const here = of(ses);
  if (here.aside === aside) return;
  here.aside = aside;
  if (aside) {
    ses.webRequest.onBeforeRequest(null);
    ses.webRequest.onBeforeSendHeaders(null);
    return;
  }
  if (here.checks.length > 0) listenBefore(ses, here);
  if (here.headers) listenHeaders(ses, here);
}

/** Whether the session's requests go past Mozel's listeners unseen now. */
export function standsAside(ses: Session): boolean {
  return looked.get(ses)?.aside === true;
}

function listenBefore(ses: Session, here: Looked): void {
  ses.webRequest.onBeforeRequest({ urls: URLS }, (details, callback) => {
    let cancel = false;
    for (const one of here.checks) {
      try {
        if (one(details)) {
          cancel = true;
          break;
        }
      } catch (error) {
        console.warn('[web] a request check failed:', error instanceof Error ? error.message : error);
      }
    }
    callback({ cancel });
  });
}

function listenHeaders(ses: Session, here: Looked): void {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    here.headers?.(details.url, headers);
    callback({ requestHeaders: headers });
  });
}
