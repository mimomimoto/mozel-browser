// The security-key sheet: what Mozel says while a page waits for a security key, and after. Chromium does WebAuthn
// itself (the key, origin and relying-party checks, the answer). Electron 45 has no dialog for it and tells the app
// nothing while a request waits, so Mozel watches the page's call (shared/webauthn-page.ts) and shows a card beside the
// tab's address. Pure.
//
// Electron 45 cannot ask for a key's PIN (shell/browser/webauthn/ in v45.5.0, device/fido/ in Chromium 156): its
// delegate supports none, and where Chromium would ask anyway (a locked fingerprint) it cancels with a console warning
// (`PIN_WARNING`). A request that needs user verification (a passkey on the key, `userVerification: 'required'`) works
// with a fingerprint key and fails after the touch with a PIN-only key. Mozel then does the request itself: its card
// asks for the PIN, main speaks to the key (main/fido/, through main/key-link.ts) and the page gets the answer. The
// questions of that path are here too (`pinQuestion`, `insertQuestion`, `touchQuestion`, `keyFailureQuestion`).

import { siteName, type AskAction, type AskChoice, type Question } from './ask.ts';
import type { WebAuthnEnd } from './webauthn-page.ts';

/** A request that ends within this time never shows the sheet (a key that answers at once, a page error). */
export const SHOW_AFTER_MS = 300;

/** The console warning Electron's WebAuthn delegate logs, before it cancels, when the key wants its PIN. */
export const PIN_WARNING = 'The security key needs its PIN to continue';

/** An origin WebAuthn runs in, where the watcher goes: https, or this machine. */
export function secureOrigin(origin: string): boolean {
  return /^https:\/\/[^/]+$/.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/** The ask id of a tab's security-key card (one per tab). */
export const keyAskId = (contentsId: number): string => `webauthn-${Math.max(0, Math.floor(contentsId))}`;

export interface KeyRequest {
  kind: 'create' | 'get';
  uv: 'required' | 'preferred' | 'discouraged';
  discoverable: boolean;
  timeout: number | null;
}

/**
 * Whether the request needs user verification (PIN or fingerprint). Chromium requires it for a sign-in with no allow
 * list whatever the page says, for a key asked to store the account, and where the page requires it
 * (fido_device_authenticator.cc, PINUVDisposition).
 */
export function needsVerification(request: KeyRequest): boolean {
  return request.discoverable || request.uv === 'required';
}

/** Chromium 156 waits at least 3 minutes and at most 20 hours for a key (fido_constants.cc); its testing API uses the page's own timeout. */
const LEAST_WAIT_MS = 180_000;
const MOST_WAIT_MS = 72_000_000;

/** Whether the request ran out of time: the page's timeout clamped to Chromium's bounds. */
export function timedOut(timeout: number | null, elapsedMs: number): boolean {
  const asked = timeout ?? MOST_WAIT_MS;
  const ends = [asked, Math.min(MOST_WAIT_MS, Math.max(LEAST_WAIT_MS, asked))];
  return ends.some((end) => elapsedMs >= end - 1_500 && elapsedMs <= end + 5_000);
}

/** Endings the user should be told about. */
type KeyNotice = 'pin' | 'unverified' | 'unknown-key' | 'not-registered' | 'timeout' | 'registered';

/**
 * The notice, if any, after a request ends. None when it succeeded, the user cancelled, the page ended it, or the sheet
 * was never shown. A key that wanted its PIN gets its own notice; the rest go by the error name.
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

/**
 * While Chromium waits for the key: a card beside the tab's address with Cancel (and the default browser when that is not
 * Mozel). `onKey`: whether a security key can answer at all (shared/webauthn-request.ts, `forSecurityKey`); a request
 * for a passkey of this computer or a phone would wait for a touch that changes nothing. `noKey`: none is plugged in, so
 * that comes first; one that wants its PIN is asked for it then.
 */
export function waitingQuestion(request: KeyRequest, origin: string, options: { elsewhere: boolean; onKey: boolean; noKey: boolean }): Question {
  const actions = options.elsewhere ? [CANCEL, ELSEWHERE] : [CANCEL];
  if (!options.onKey) {
    const other = options.elsewhere ? ' Cancel and use another way, or open the page in your default browser.' : ' Cancel and use another way.';
    return {
      kind: 'notice',
      raised: 'page',
      icon: 'key',
      title: ['Mozel can’t use this passkey yet'],
      detail: [site(origin), request.kind === 'get' ? ` asks for a passkey kept on this Mac or a phone.${other}` : ` wants to save a passkey on this Mac.${other}`],
      note: null,
      remember: null,
      actions,
      start: 'out',
    };
  }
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
    title: [options.noKey ? 'Insert your security key' : 'Touch your security key'],
    detail: [site(origin), `${what} ${options.noKey ? 'Plug it in, and touch it when it blinks.' : 'Touch it when it blinks.'}`],
    note: needsVerification(request) ? 'Passkeys on this Mac or a phone can’t be used in Mozel yet.' : null,
    remember: null,
    actions,
    // The card takes the keyboard so Escape cancels, as in Chrome.
    start: 'out',
  };
}

/** The most accounts a card lists (the ask card's schema allows twelve). */
export const MOST_ACCOUNTS = 12;

/**
 * The key holds several accounts for the site (Electron's `select-webauthn-account`). Keys return them in their own
 * order (a virtual key by random credential id), so rows sort by name with unnamed ones last; each row's id is the
 * account's index in Electron's list.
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

/** The account index a choice of `accountQuestion` names; null for anything else. */
export function chosenAccount(action: string, count: number): number | null {
  const match = /^account-(\d{1,2})$/.exec(action);
  if (!match) return null;
  const index = Number(match[1]);
  return index < Math.min(count, MOST_ACCOUNTS) ? index : null;
}

/** After a request ended in a way the user should hear about: shown beside the address until answered or the page is left. */
export function noticeQuestion(notice: KeyNotice, origin: string, options: { elsewhere: boolean }): Question {
  const other = options.elsewhere ? ' Sign in another way, or open the page in your default browser.' : ' Sign in another way.';
  const words: Record<KeyNotice, { title: string; detail: Question['detail'] }> = {
    pin: { title: 'This security key needs its PIN', detail: ['Mozel couldn’t ask for its PIN here, so ', site(origin), ` got no answer.${other}`] },
    unverified: { title: 'Your security key couldn’t verify you here', detail: ['It may not be registered with ', site(origin), `.${other}`] },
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

// ----- Mozel's own path: a key that needs its PIN -------------------------------------------------------

/** A PIN as CTAP takes it: at least 4 characters, at most 63 bytes of UTF-8 (the key checks its own policy too). */
const PIN_LENGTH = { min: 4, max: 63 } as const;

/** Why Mozel's own path ended without an answer, as the card says it. */
export type KeyFailure = 'pin-blocked' | 'pin-auth-blocked' | 'pin-not-set' | 'pin-change' | 'no-credentials' | 'excluded' | 'timeout' | 'no-algorithm' | 'in-use' | 'failed';

/**
 * The key wants its PIN (Chromium gave up for want of it). `wrong`: the last one was wrong, with `retries` left when the
 * key said. The field holds the PIN; Continue sends it, Cancel ends the request.
 */
export function pinQuestion(origin: string, state: { retries: number | null; wrong: boolean }): Question {
  const left = state.retries === null ? '' : state.retries === 1 ? ' 1 try left before the key locks.' : ` ${state.retries} tries left.`;
  return {
    kind: 'offer',
    raised: 'page',
    icon: 'key',
    title: ['Enter your security key’s PIN'],
    detail: [site(origin), ' asks for your security key, and the key needs its PIN.'],
    note: null,
    remember: null,
    field: { label: 'PIN', secret: true, minLength: PIN_LENGTH.min, maxLength: PIN_LENGTH.max, error: state.wrong ? `Wrong PIN.${left}` : null },
    actions: [CANCEL, { id: 'pin', label: 'Continue', role: 'go' }],
    start: 'go',
  };
}

/** No key is plugged in yet: the first one plugged in is used. */
export function insertQuestion(origin: string): Question {
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: ['Insert your security key'],
    detail: [site(origin), ' asks for your security key. Plug it in to continue.'],
    note: null,
    remember: null,
    actions: [CANCEL],
    start: 'out',
  };
}

/** Another app or tab waits for the key: Mozel's turn comes after it. */
export function busyQuestion(origin: string): Question {
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: ['Your security key is in use'],
    detail: ['Another app or tab is waiting for it. Finish there, and ', site(origin), ' is next.'],
    note: null,
    remember: null,
    actions: [CANCEL],
    start: 'out',
  };
}

/** The key took the PIN and waits for a touch. */
export function touchQuestion(origin: string, kind: 'create' | 'get'): Question {
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: ['Touch your security key'],
    detail: [site(origin), kind === 'get' ? ' gets your sign-in when you touch it.' : ' registers your key when you touch it.'],
    note: null,
    remember: null,
    actions: [CANCEL],
    start: 'out',
  };
}

/** Mozel's own path ended without an answer: what happened, in a card answered with OK. */
export function keyFailureQuestion(failure: KeyFailure, origin: string, kind: 'create' | 'get'): Question {
  const words: Record<KeyFailure, { title: string; detail: Question['detail'] }> = {
    'pin-blocked': { title: 'Your security key’s PIN is locked', detail: ['Too many wrong PINs. Reset the key with its maker’s app to use it again.'] },
    'pin-auth-blocked': { title: 'Unplug your security key and plug it in again', detail: ['It stopped taking PINs after three wrong ones in a row. Then try ', site(origin), ' again.'] },
    'pin-not-set': { title: 'Your security key has no PIN', detail: [site(origin), ' needs a key with a PIN. Set one with the key’s maker’s app, then try again.'] },
    'pin-change': { title: 'Your security key wants a new PIN', detail: ['Change its PIN with the key’s maker’s app, then try ', site(origin), ' again.'] },
    'no-credentials': { title: 'This security key didn’t sign you in', detail: ['It may not be registered with ', site(origin), '. Try another key, or another way to sign in.'] },
    excluded: { title: 'This security key is registered already', detail: [site(origin), ' knows this key already. Use another key, or sign in with it.'] },
    timeout: { title: 'Time ran out', detail: [site(origin), ' stopped waiting for your security key.'] },
    'no-algorithm': { title: 'This security key can’t be used here', detail: [site(origin), ' asks for a kind of key it doesn’t support. Try another key.'] },
    'in-use': { title: 'Your security key is in use', detail: ['Another app or tab is waiting for it. Finish there, then try ', site(origin), ' again.'] },
    failed: { title: kind === 'get' ? 'Your security key didn’t sign you in' : 'Your security key wasn’t registered', detail: ['Something went wrong talking to it. Try again, or try another key.'] },
  };
  return {
    kind: 'notice',
    raised: 'page',
    icon: 'key',
    title: [words[failure].title],
    detail: words[failure].detail,
    note: null,
    remember: null,
    actions: [{ id: 'ok', label: 'OK', role: 'go' }],
    start: 'go',
  };
}

