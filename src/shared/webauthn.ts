// The security-key sheet: what Mozel says while a page waits for a security
// key, and after. Chromium does WebAuthn itself (the key, the origin and relying-party checks, the
// answer); Electron 45 gives it no dialog and tells the app nothing while a request waits, so Mozel
// watches the page's call (shared/webauthn-page.ts) and says it beside the tab's address. Pure: the
// questions and the rule that turns the end of a request into a word or into nothing.
//
// What Electron 45 cannot do, read in its source (shell/browser/webauthn/, v45.5.0) and in
// Chromium 156's (device/fido/): ask for a key's PIN. Its delegate says it supports none, and the
// one place Chromium asks for a PIN all the same (a fingerprint that is locked) cancels the request
// with a console warning (`PIN_WARNING`). A request that needs the key to verify its user (a passkey
// on the key, `userVerification: 'required'`) therefore works with a key that verifies by
// fingerprint and fails, after the touch, with a key that has a PIN only. The words say so.

import { siteName, type AskAction, type AskChoice, type Question } from './ask.ts';
import type { WebAuthnEnd } from './webauthn-page.ts';

/** A request that ends within this time never shows the sheet (a key that answers at once, a page's mistake). */
export const SHOW_AFTER_MS = 300;

/** The warning Electron's WebAuthn delegate adds to the page's console when the key wants its PIN, before it cancels. */
export const PIN_WARNING = 'The security key needs its PIN to continue';

/** A document WebAuthn can run in, where the watcher goes: https, or this machine. */
export function secureOrigin(origin: string): boolean {
  return /^https:\/\/[^/]+$/.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/** The ask id of a tab's security-key card (one at a time in a tab). */
export const keyAskId = (contentsId: number): string => `webauthn-${Math.max(0, Math.floor(contentsId))}`;

export interface KeyRequest {
  kind: 'create' | 'get';
  uv: 'required' | 'preferred' | 'discouraged';
  discoverable: boolean;
  timeout: number | null;
}

/**
 * The request needs the key to verify its user, by PIN or by fingerprint. Chromium asks that of a
 * sign-in with no list of keys whatever the page says, of a key asked to keep the account (no U2F
 * way round), and wherever the page requires it (fido_device_authenticator.cc, PINUVDisposition…).
 */
export function needsVerification(request: KeyRequest): boolean {
  return request.discoverable || request.uv === 'required';
}

/** Chromium 156 waits at least three minutes and at most twenty hours for a key (fido_constants.cc); under its testing API the page's own time holds. */
const LEAST_WAIT_MS = 180_000;
const MOST_WAIT_MS = 72_000_000;

/** The request ran out of time: it ended when Chromium's clock for it did (as the page set it, or as Chromium bounds it). */
export function timedOut(timeout: number | null, elapsedMs: number): boolean {
  const asked = timeout ?? MOST_WAIT_MS;
  const ends = [asked, Math.min(MOST_WAIT_MS, Math.max(LEAST_WAIT_MS, asked))];
  return ends.some((end) => elapsedMs >= end - 1_500 && elapsedMs <= end + 5_000);
}

/** What is said when a request ended in a way the user should hear of. */
export type KeyNotice = 'pin' | 'unverified' | 'unknown-key' | 'not-registered' | 'timeout' | 'registered';

/**
 * Which word, if any, follows a request's end. Nothing where it went through, where the user
 * cancelled it, where the page ended it itself, or where its sheet was never on screen (the page
 * says what it says). A key that wanted its PIN is said as such; the rest by the error's name.
 */
export function outcome(input: { request: KeyRequest; how: WebAuthnEnd; name: string | null; elapsedMs: number; shown: boolean; needsPin: boolean; byUser: boolean }): KeyNotice | null {
  const { request, how, name } = input;
  if (how !== 'error' || input.byUser || !input.shown) return null;
  if (input.needsPin) return 'pin';
  if (name === 'InvalidStateError' && request.kind === 'create') return 'registered';
  if (name !== 'NotAllowedError') return null;
  if (timedOut(request.timeout, input.elapsedMs)) return 'timeout';
  if (needsVerification(request)) return 'unverified';
  return request.kind === 'get' ? 'unknown-key' : 'not-registered';
}

const CANCEL: AskAction = { id: 'cancel', label: 'Cancel', role: 'out' };
const ELSEWHERE: AskAction = { id: 'elsewhere', label: 'Open in Default Browser', role: 'other' };
const site = (origin: string): { site: string } => ({ site: siteName(origin).slice(0, 120) });

/** While Chromium waits for the key: beside the tab's address, with Cancel (and the default browser, where that is not Mozel). */
export function waitingQuestion(request: KeyRequest, origin: string, options: { elsewhere: boolean }): Question {
  const what =
    request.kind === 'get'
      ? request.discoverable
        ? ' asks for a passkey on your security key.'
        : ' asks for your security key.'
      : request.discoverable
        ? ' wants to save a passkey on your security key.'
        : ' wants to register your security key.';
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: ['Touch your security key'],
    detail: [site(origin), `${what} Insert it and touch it when it blinks.`],
    note: needsVerification(request) ? 'Keys that ask for a PIN, and passkeys on this Mac or a phone, can’t be used in Mozel yet.' : null,
    remember: null,
    actions: options.elsewhere ? [CANCEL, ELSEWHERE] : [CANCEL],
    // The page waits on the user, not on the keyboard: the card takes it, so that Escape cancels, as in Chrome.
    start: 'out',
  };
}

/** The most accounts a card lists (the ask card's schema holds twelve). */
export const MOST_ACCOUNTS = 12;

/**
 * The key keeps more than one account for the site (Electron's `select-webauthn-account`). The key
 * gives them in an order of its own (a virtual key by credential id, which is random), so
 * the rows go by name, the unnamed last; each row keeps the account's place in Electron's list as its id.
 */
export function accountQuestion(origin: string, accounts: ReadonlyArray<{ name?: string | undefined; displayName?: string | undefined }>): Question {
  const rows = accounts.slice(0, MOST_ACCOUNTS).map((account, index) => {
    const named = account.displayName || account.name || '';
    const also = account.name && account.displayName && account.name !== account.displayName ? account.name.slice(0, 160) : null;
    return { index, named, label: (named || `Account ${index + 1}`).slice(0, 120), also };
  });
  rows.sort((a, b) => (a.named === '') !== (b.named === '') ? (a.named === '' ? 1 : -1) : a.named.localeCompare(b.named, 'en', { sensitivity: 'base' }) || a.index - b.index);
  const choices: AskChoice[] = rows.map((row) => (row.also ? { id: `account-${row.index}`, label: row.label, detail: row.also } : { id: `account-${row.index}`, label: row.label }));
  return {
    kind: 'offer',
    raised: 'page',
    icon: 'key',
    title: ['Choose an account'],
    detail: ['Your security key keeps more than one for ', site(origin), '.'],
    note: null,
    remember: null,
    choices,
    actions: [CANCEL],
    start: 'out',
  };
}

/** The account a choice of `accountQuestion` names, as its index; null for anything else. */
export function chosenAccount(action: string, count: number): number | null {
  const match = /^account-(\d{1,2})$/.exec(action);
  if (!match) return null;
  const index = Number(match[1]);
  return index < Math.min(count, MOST_ACCOUNTS) ? index : null;
}

/** After a request ended in a way the user should hear of: beside the address, until it is answered or the page is left. */
export function noticeQuestion(notice: KeyNotice, origin: string, options: { elsewhere: boolean }): Question {
  const other = options.elsewhere ? ' Sign in another way, or open the page in your default browser.' : ' Sign in another way.';
  const words: Record<KeyNotice, { title: string; detail: Question['detail'] }> = {
    pin: { title: 'This security key needs its PIN', detail: ['Mozel can’t ask for a security key’s PIN yet, so ', site(origin), ` got no answer.${other}`] },
    unverified: { title: 'Your security key couldn’t verify you here', detail: ['It may need its PIN, which Mozel can’t ask for yet, or it isn’t registered with ', site(origin), `.${other}`] },
    'unknown-key': { title: 'This security key didn’t sign you in', detail: ['It may not be registered with ', site(origin), '. Try another key, or another way to sign in.'] },
    'not-registered': { title: 'Your security key wasn’t registered', detail: [site(origin), ' got no answer from it. Try again, or try another key.'] },
    timeout: { title: 'Time ran out', detail: [site(origin), ' stopped waiting for your security key.'] },
    registered: { title: 'This security key is registered already', detail: [site(origin), ' knows this key already. Use another key, or sign in with it.'] },
  };
  const elsewhere = options.elsewhere && (notice === 'pin' || notice === 'unverified');
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: [words[notice].title],
    detail: words[notice].detail,
    note: null,
    remember: null,
    actions: elsewhere ? [{ id: 'stay', label: 'Not Now', role: 'out' }, { id: 'elsewhere', label: 'Open in Default Browser', role: 'go' }] : [{ id: 'ok', label: 'OK', role: 'go' }],
    start: elsewhere ? 'out' : 'go',
  };
}
