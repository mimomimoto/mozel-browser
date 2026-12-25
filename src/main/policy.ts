// Pure security policy decisions (no Electron import): what a tab may navigate to,
// what a popup may do, and how each permission is treated. Wired up in security.ts,
// sessions.ts, and tabs.ts; documented in docs/SECURITY.md.

import { blobMaker } from '../shared/url.ts';

type NavigationDecision =
  | { action: 'allow' }
  | { action: 'deny'; reason: string }
  | { action: 'external'; scheme: string };

const DENIED_SCHEMES = new Set([
  'javascript:',
  'data:',
  'blob:',
  'file:',
  'filesystem:',
  'mozel:',
  'devtools:',
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'view-source:',
  'ws:',
  'wss:',
  // Never handed to the system, not even after a question, as in Chrome (kDeniedSchemes in its external_protocol_handler.cc):
  // they mount a disk of somebody's, or run what they name.
  'afp:',
  'disk:',
  'disks:',
  'hcp:',
  'ie.http:',
  'mk:',
  'ms-help:',
  'nntp:',
  'res:',
  'shell:',
  'vbscript:',
  'vnd.ms.radio:',
  // And two of Windows' own that ran programs in attacks since.
  'ms-msdt:',
  'search-ms:',
]);

/** The folder key of a `mozel-page://<key>/...` address, or null for any other address. */
export function pageKeyOf(url: string): string | null {
  const key = /^mozel-page:\/\/([0-9a-f]{32})(?:[/?#]|$)/i.exec(url)?.[1];
  return key ? key.toLowerCase() : null;
}

/**
 * Top-level navigation policy for web tabs. `from`: the address of the page requesting the navigation (a link, a
 * script); `askers`: the origins of the documents that may be asking for it. Mozel's own loads pass neither.
 */
export function decideNavigation(url: string, from?: string, askers: readonly string[] = []): NavigationDecision {
  if (url === 'about:blank') return { action: 'allow' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { action: 'deny', reason: 'unparsable URL' };
  }
  const scheme = parsed.protocol;
  if (scheme === 'http:' || scheme === 'https:') return { action: 'allow' };
  // A page an agent made, under its folder's key (protocol.ts), loads only when Mozel itself navigates there. Such a page
  // may only navigate within its own folder: never to another folder's key, and no web page may navigate to one.
  if (scheme === 'mozel-page:') return from === undefined || (pageKeyOf(from) !== null && pageKeyOf(from) === pageKeyOf(url)) ? { action: 'allow' } : { action: 'deny', reason: 'a page of another folder' };
  if (scheme === 'about:') return { action: 'deny', reason: 'internal page' };
  // What a page put together itself (an invoice, an exported file), shown to whoever made it, as every browser does: the
  // same page may write anything into an empty window of its own already. Never another site's, nor one of a page with no
  // origin of its own, and never a load of Mozel's (the address field, a state file): it is there only while its maker is.
  if (scheme === 'blob:') {
    const maker = blobMaker(url);
    if (maker !== null && askers.includes(maker)) return { action: 'allow' };
  }
  // An extension's pages lead to its other pages (its settings, the next step), as in Chrome. No web page and no other
  // extension leads there.
  if (scheme === 'chrome-extension:' && askers.includes(`${scheme}//${parsed.host}`)) return { action: 'allow' };
  if (DENIED_SCHEMES.has(scheme)) return { action: 'deny', reason: `${scheme} is not allowed in a tab` };
  return { action: 'external', scheme: scheme.slice(0, -1) };
}

/**
 * What a subframe may navigate to. Besides web addresses it may show content the page made (data:, blob:, about:srcdoc),
 * as on the web; never the chrome's scheme or a local file. `external`: a link only another app can open.
 */
export function decideFrameNavigation(url: string): 'allow' | 'external' | 'deny' {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'deny';
  }
  switch (parsed.protocol) {
    case 'http:':
    case 'https:':
    case 'data:':
    case 'blob:':
      return 'allow';
    case 'about:':
      return parsed.pathname === 'blank' || parsed.pathname === 'srcdoc' ? 'allow' : 'deny';
    default:
      return decideNavigation(url).action === 'external' ? 'external' : 'deny';
  }
}

type PopupDecision = 'adopt' | 'external' | 'deny';

/** window.open / target=_blank policy. Empty URLs are "open then navigate" popups. `from`, `askers`: as for a navigation. */
export function decidePopup(url: string, from?: string, askers: readonly string[] = []): PopupDecision {
  if (url === '' || url === 'about:blank') return 'adopt';
  const decision = decideNavigation(url, from, askers);
  if (decision.action === 'allow') return 'adopt';
  if (decision.action === 'external') return 'external';
  return 'deny';
}

type PermissionDecision = 'allow' | 'ask' | 'deny';

const AUTO_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'persistent-storage', 'screen-wake-lock']);

const ASK = new Set([
  'media',
  'geolocation',
  'geolocation-approximate',
  'notifications',
  'clipboard-read',
  'display-capture',
  'midi',
  'midiSysex',
  'pointerLock',
  'idle-detection',
  'local-fonts',
  'local-network',
  'local-network-access',
  'window-management',
  'keyboardLock',
]);

/** Everything not listed is denied: hid, usb, serial, nfc, payment, storage-access, ... */
export function decidePermission(permission: string): PermissionDecision {
  if (AUTO_ALLOW.has(permission)) return 'allow';
  if (ASK.has(permission)) return 'ask';
  return 'deny';
}

/** Permissions the user may remember per origin. Transient ones are asked every time. */
export function isRememberable(permission: string): boolean {
  return permission !== 'display-capture' && permission !== 'pointerLock' && permission !== 'keyboardLock';
}

export function isHttpOrigin(origin: string): boolean {
  return origin.startsWith('https://') || origin.startsWith('http://');
}
