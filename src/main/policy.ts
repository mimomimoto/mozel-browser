// Pure security policy decisions (no Electron import): what a tab may navigate to,
// what a popup may do, and how each permission is treated. Wired up in security.ts,
// sessions.ts, and tabs.ts; documented in docs/SECURITY.md.

export type NavigationDecision =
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
]);

/** The key of a page of Mozel's page scheme (`mozel-page://<key>/…`, its folder's), or null for any other address. */
export function pageKeyOf(url: string): string | null {
  const key = /^mozel-page:\/\/([0-9a-f]{32})(?:[/?#]|$)/i.exec(url)?.[1];
  return key ? key.toLowerCase() : null;
}

/**
 * Top-level navigation policy for web tabs. `from`: the address of the page that asks to go (a link, a script), when the
 * page asks; Mozel's own loads name none.
 */
export function decideNavigation(url: string, from?: string): NavigationDecision {
  if (url === 'about:blank') return { action: 'allow' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { action: 'deny', reason: 'unparsable URL' };
  }
  const scheme = parsed.protocol;
  if (scheme === 'http:' || scheme === 'https:') return { action: 'allow' };
  // A page an agent made, under its folder's key (main/protocol.ts): shown only where the key is Mozel's own. A page
  // goes on to the pages of its own folder only: never to another folder's key, and no web page goes to one.
  if (scheme === 'mozel-page:') return from === undefined || (pageKeyOf(from) !== null && pageKeyOf(from) === pageKeyOf(url)) ? { action: 'allow' } : { action: 'deny', reason: 'a page of another folder' };
  if (scheme === 'about:') return { action: 'deny', reason: 'internal page' };
  if (DENIED_SCHEMES.has(scheme)) return { action: 'deny', reason: `${scheme} is not allowed in a tab` };
  return { action: 'external', scheme: scheme.slice(0, -1) };
}

/**
 * What a frame inside a page may navigate to. Besides web addresses it may show what the page
 * itself made (data:, blob:, about:srcdoc), as on the web at large; it never leaves for another
 * app, the chrome's own scheme or a local file.
 */
export function decideFrameNavigation(url: string): 'allow' | 'deny' {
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
      return 'deny';
  }
}

export type PopupDecision = 'adopt' | 'external' | 'deny';

/** window.open / target=_blank policy. Empty URLs are "open then navigate" popups. `from`: the opener's address. */
export function decidePopup(url: string, from?: string): PopupDecision {
  if (url === '' || url === 'about:blank') return 'adopt';
  const decision = decideNavigation(url, from);
  if (decision.action === 'allow') return 'adopt';
  if (decision.action === 'external') return 'external';
  return 'deny';
}

export type PermissionDecision = 'allow' | 'ask' | 'deny';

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
