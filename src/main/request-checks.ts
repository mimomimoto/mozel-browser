// Checks every web-session request before it is sent. Electron keeps one `onBeforeRequest` listener per session (a
// second replaces the first), so all checks of a session share the one listener installed here: the tracker blocker's
// (blocker.ts) and the door's second guard (sessions.ts).

import type { OnBeforeRequestListenerDetails, Session } from 'electron';

/** True cancels the request. */
type RequestCheck = (details: OnBeforeRequestListenerDetails) => boolean;

/**
 * The URL filter of the one listener. `*://` covers only http and https (in Electron 45 it misses WebSockets), so
 * WebSockets are listed too; a check that is about pages only looks at the scheme.
 */
const URLS = ['*://*/*', 'ws://*/*', 'wss://*/*'];

const checks = new WeakMap<Session, RequestCheck[]>();

/** Adds a check to a session's requests; the session's first check installs the listener. */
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
