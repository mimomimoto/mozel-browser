// What a web session's requests are held against before they are sent: Electron keeps one `onBeforeRequest` listener
// a session (a second one replaces the first), so every check of a session is made in one listener given here: the
// tracker blocker's (main/blocker.ts) and the door's second guard (main/sessions.ts).

import type { OnBeforeRequestListenerDetails, Session } from 'electron';

/** True cancels the request. */
export type RequestCheck = (details: OnBeforeRequestListenerDetails) => boolean;

/**
 * What the one listener is shown. `*://` is http and https only (in Electron 45 it misses WebSockets), so WebSockets
 * are named as well; a check that is about pages alone looks at the scheme.
 */
const URLS = ['*://*/*', 'ws://*/*', 'wss://*/*'];

const checks = new WeakMap<Session, RequestCheck[]>();

/** Adds a check to a session's requests; the first check of a session installs its listener. */
export function addRequestCheck(ses: Session, check: RequestCheck): void {
  const known = checks.get(ses);
  if (known) {
    known.push(check);
    return;
  }
  const list = [check];
  checks.set(ses, list);
  ses.webRequest.onBeforeRequest({ urls: URLS }, (details, callback) => {
    let cancel = false;
    for (const one of list) {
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
