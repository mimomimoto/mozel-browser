// What the chrome session's pages are given (main/sessions.ts `hardenChromeSession`). Pure, so the rules are
// unit-tested. Deny by default: only Mozel's own page (`mozel://app`) is given anything, and only the clipboard and,
// while a dictation the user began listens, the microphone. Every other document on the session (`about:blank`,
// `data:`, an agent's `mozel-page:`) is refused, although none is expected there (the chrome page frames `mozel-page:`
// alone, sandboxed, and an agent's page frames nothing): a copied password stands on the clipboard for a minute.

import { fromAgentPage, isChromePageAddress } from './pages.ts';

const CLIPBOARD = new Set(['clipboard-read', 'clipboard-sanitized-write']);

/** A request (`setPermissionRequestHandler`): `mediaTypes` as Electron names them; `listening` is asked last. */
export function chromeRequestGranted(permission: string, requestingUrl: string | undefined, mediaTypes: readonly string[], listening: () => boolean): boolean {
  if (!isChromePageAddress(requestingUrl)) return false;
  if (CLIPBOARD.has(permission)) return true;
  return permission === 'media' && mediaTypes.length === 1 && mediaTypes[0] === 'audio' && listening();
}

/**
 * A check (`setPermissionCheckHandler`). While a stream is open Chromium also asks whether "media" is allowed without
 * saying which kind (refused, a recording never ends): yes while a dictation listens; a camera asked for by name is
 * refused.
 */
export function chromeCheckGranted(permission: string, origin: string, requestingUrl: string | undefined, mediaType: string | undefined, listening: () => boolean): boolean {
  if (fromAgentPage(origin) || fromAgentPage(requestingUrl) || !isChromePageAddress(origin) || (requestingUrl !== undefined && requestingUrl !== '' && !isChromePageAddress(requestingUrl))) return false;
  if (CLIPBOARD.has(permission)) return true;
  return permission === 'media' && mediaType !== 'video' && listening();
}
