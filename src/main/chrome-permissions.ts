// What the chrome session's pages are given (`hardenChromeSession`). Deny by default: only `mozel://app` gets the
// clipboard, a security key's FIDO interface (Mozel's own path for a key that needs its PIN: main/key-link.ts), and the
// microphone while a dictation the user began is listening. Every other document on the session
// (`about:blank`, `data:`, an agent's `mozel-page:`) is refused: a copied password stays on the clipboard for a minute.

import { fromAgentPage, isChromePageAddress } from './pages.ts';

const CLIPBOARD = new Set(['clipboard-read', 'clipboard-sanitized-write']);

/** A request (`setPermissionRequestHandler`): `mediaTypes` as Electron names them; `listening` is asked last. */
export function chromeRequestGranted(permission: string, requestingUrl: string | undefined, mediaTypes: readonly string[], listening: () => boolean): boolean {
  if (!isChromePageAddress(requestingUrl)) return false;
  if (CLIPBOARD.has(permission)) return true;
  return permission === 'media' && mediaTypes.length === 1 && mediaTypes[0] === 'audio' && listening();
}

/**
 * A check (`setPermissionCheckHandler`). While a stream is open Chromium also asks for "media" without a kind; refusing
 * it means the recording never ends, so it is allowed while a dictation listens. A camera asked for by name is refused.
 */
export function chromeCheckGranted(permission: string, origin: string, requestingUrl: string | undefined, mediaType: string | undefined, listening: () => boolean): boolean {
  if (fromAgentPage(origin) || fromAgentPage(requestingUrl) || !isChromePageAddress(origin) || (requestingUrl !== undefined && requestingUrl !== '' && !isChromePageAddress(requestingUrl))) return false;
  if (CLIPBOARD.has(permission) || permission === 'hid') return true;
  return permission === 'media' && mediaType !== 'video' && listening();
}

/** The FIDO alliance's HID usage page: the interface a security key answers CTAP on (not its keyboard, if it has one). */
const FIDO_USAGE_PAGE = 0xf1d0;

/**
 * A device check (`setDevicePermissionHandler`): Mozel's own pages may use a security key's FIDO interface, and nothing
 * else of any device. Web sessions refuse every device (main/sessions.ts).
 */
export function chromeDeviceGranted(details: { deviceType: string; origin: string; device: unknown }): boolean {
  if (details.deviceType !== 'hid' || fromAgentPage(details.origin) || !isChromePageAddress(details.origin)) return false;
  const collections = (details.device as { collections?: unknown } | null)?.collections;
  return Array.isArray(collections) && collections.some((c: unknown) => (c as { usagePage?: unknown } | null)?.usagePage === FIDO_USAGE_PAGE);
}
