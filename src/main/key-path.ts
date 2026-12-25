// Mozel's own path to a security key, as main/webauthn.ts uses it. Electron cannot ask for a key's PIN, so a request
// for which another browser would ask for it is Mozel's: it opens the key through the chrome page (main/key-link.ts),
// speaks CTAP2 to it (main/fido/) with the PIN its card asked for, and hands the page the answer. This file is the seam
// between the two: whose a request is with the keys that are plugged in (`look`), the request itself (`run`), and how
// the path says why it ended without an answer.

import type { WebContents } from 'electron';
import { isPublicSuffix, registrableDomain } from '../shared/public-suffix.ts';
import type { KeyFailure } from '../shared/webauthn.ts';
import type { KeyOptions, KeyResult } from '../shared/webauthn-request.ts';
import { holdsOneOf, KeyRequestError, mayUse, mayWantPin, runCreate, runGet, wantsPin, type KeyErrorKind, type RequestContext } from './fido/client.ts';
import { getInfo, option, type AuthenticatorInfo } from './fido/ctap2.ts';
import { CtapHid, HidError, isBusy } from './fido/ctaphid.ts';
import type { KeyLinks, KeyTransport } from './key-link.ts';

/** What the path is told while it works: where the request comes from, how to ask the user, and when to stop. */
export interface KeyPathContext {
  /** The requesting frame's origin, as main knows it (never a name from the page). */
  origin: string;
  /** The tab's page, where a frame of another origin inside it asks; null otherwise. */
  topOrigin: string | null;
  /** Which of the keys plugged in (`look`); the first when Chromium had it before. */
  nth: number;
  /** Asks for the PIN on Mozel's card; null when the user cancelled. */
  askPin: RequestContext['askPin'];
  /** Asks which of the key's accounts signs in; null when the user cancelled. */
  chooseAccount: RequestContext['chooseAccount'];
  /** No key is plugged in: the card says to insert one, and the first one plugged in is used. */
  onWaiting: () => void;
  /** Another app or tab has the key: it is waited for, and the card says so. */
  onBusy: () => void;
  /** The key waits for a touch. */
  onTouch: () => void;
  signal: AbortSignal;
}

/** Whose a request is: Mozel's with the `nth` key plugged in, Chromium's, or Chromium's as no key is there yet. */
export interface KeyUse {
  by: 'mozel' | 'chromium' | 'none';
  nth: number;
  /** What was seen, for the trace (main/key-trace.ts): a line for each key, or why none was asked. */
  seen: string[];
}

export interface KeyPath {
  /**
   * Looks at the keys plugged in, for `ms` at most: whether one of them would be asked for its PIN for this request. One
   * that is there and does not say (another app or tab has it, or it is slow) is Mozel's as well where a PIN may be wanted:
   * Mozel can do without one too, and Chromium not with it.
   */
  look(chrome: WebContents, options: KeyOptions, context: { origin: string; ms: number; signal: AbortSignal }): Promise<KeyUse>;
  /** Does the request with the key; resolves with the page's answer, rejects with a KeyPathError. */
  run(chrome: WebContents, options: KeyOptions, context: KeyPathContext): Promise<KeyResult>;
}

/** Why the path ended without an answer: what the card says (null: nothing to say, as after Cancel), and what the page gets. */
export class KeyPathError extends Error {
  readonly failure: KeyFailure | null;
  /** The DOMException name the page's request rejects with. */
  readonly domName: 'NotAllowedError' | 'InvalidStateError' | 'NotSupportedError' | 'SecurityError';

  constructor(failure: KeyFailure | null, domName: KeyPathError['domName'], message: string) {
    super(message);
    this.name = 'KeyPathError';
    this.failure = failure;
    this.domName = domName;
  }
}

/** What the card says after each way the client ends a request (null: nothing, as after Cancel). */
const FAILURE_OF: Record<KeyErrorKind, KeyFailure | null> = {
  cancelled: null,
  timeout: 'timeout',
  'wrong-pin': 'failed',
  'pin-blocked': 'pin-blocked',
  'pin-auth-blocked': 'pin-auth-blocked',
  'pin-not-set': 'pin-not-set',
  'pin-change': 'pin-change',
  'no-credentials': 'no-credentials',
  excluded: 'excluded',
  unsupported: 'no-algorithm',
  denied: 'failed',
  'invalid-rp': 'failed',
  device: 'failed',
};

/**
 * A host no relying party may be named after: a public suffix, or a name the list cannot place (it says false of an
 * invalid one, so a name it gives no registrable domain is refused too). The client lets an id equal to the origin's
 * own host through before it asks (as WebAuthn does: `localhost`).
 */
const notASite = (host: string): boolean => isPublicSuffix(host) || registrableDomain(host) === null;

/** A key as it describes itself, for the trace: what it speaks and what it says of its PIN. Its model is not named. */
function saysOfItself(info: AuthenticatorInfo): string {
  const pin = option(info, 'clientPin');
  const flags = ['uv', 'alwaysUv', 'makeCredUvNotRqd', 'pinUvAuthToken'].map((id) => `${id}=${String(option(info, id) ?? '-')}`);
  return `${info.versions.join('+')} firmware=${String(info.firmwareVersion ?? '-')} pin=${pin === undefined ? 'none' : pin ? 'set' : 'not set'} ${flags.join(' ')}`;
}

/** The most keys looked at: more are not plugged in at once in practice. */
const MOST_KEYS = 4;
/** How long a look waits for a key another program holds. */
const LOOK_BUSY_MS = 400;

/** The request was cut short because the key was pulled out (its link is `gone`), not by an answer of the key's. */
const cutShort = (error: unknown): boolean => error instanceof HidError || (error instanceof KeyRequestError && (error.kind === 'cancelled' || error.kind === 'device'));

/** Mozel's own path: a link to the key through the chrome page, CTAPHID on it, and the WebAuthn client (main/fido/). */
export function createKeyPath(links: KeyLinks): KeyPath {
  return {
    async look(chrome, options, { origin, ms, signal: life }) {
      // A relying party (or an AppID) the origin may not name is refused by Chromium, in its own words.
      if (!mayUse(options, origin, notASite)) return { by: 'chromium', nth: 0, seen: ['not looked: the site names another as its relying party'] };
      const seen: string[] = [];
      const over = AbortSignal.timeout(ms);
      const signal = AbortSignal.any([life, over]);
      /** Something asked of the `nth` key plugged in; null when it is not there, or there is no time left. */
      const ask = async <T>(nth: number, question: (device: CtapHid) => Promise<T>): Promise<{ answer: T | null; quiet: boolean } | null> => {
        let transport: KeyTransport | null = null;
        try {
          transport = await links.find(chrome, { signal, nth });
          if (!transport) return null;
          return { answer: await question(await CtapHid.open(transport, { signal, busyWaitMs: LOOK_BUSY_MS })), quiet: false };
        } catch (error) {
          if (life.aborted) throw error;
          if (!transport && over.aborted) return null;
          // One that cannot be opened, or that speaks no CTAP2, is Chromium's.
          const quiet = transport !== null && (isBusy(error) || over.aborted);
          seen.push(`no answer: ${over.aborted ? 'no time left' : error instanceof Error ? error.message : String(error)}`);
          return { answer: null, quiet };
        } finally {
          transport?.close();
        }
      };
      const keys: Array<{ info: AuthenticatorInfo | null; quiet: boolean }> = [];
      while (keys.length < MOST_KEYS) {
        const key = await ask(keys.length, (device) => getInfo(device, { signal }));
        if (!key) break;
        keys.push({ info: key.answer, quiet: key.quiet });
        if (key.answer) seen.push(saysOfItself(key.answer));
      }
      const wants = (nth: number): boolean => {
        const key = keys[nth];
        return !!key && (key.info ? wantsPin(key.info, options) : key.quiet && mayWantPin(options));
      };
      const use = (nth: number): KeyUse => ({ by: wants(nth) ? 'mozel' : 'chromium', nth, seen });
      if (keys.length === 0) return { by: 'none', nth: 0, seen };
      // Several keys: a sign-in is for the one that knows the account, which a key says without a touch.
      if (keys.length > 1 && options.kind === 'get' && options.allow.length > 0) {
        for (const [nth, { info }] of keys.entries()) {
          if (info && (await ask(nth, (device) => holdsOneOf(device, info, options, origin, notASite, signal)))?.answer) return use(nth);
        }
      }
      return use(Math.max(0, keys.findIndex((_info, nth) => wants(nth))));
    },

    async run(chrome, options, context) {
      let nth = context.nth;
      for (;;) {
        const transport = await links.open(chrome, { signal: context.signal, nth, onWaiting: context.onWaiting });
        const signal = AbortSignal.any([context.signal, transport.gone]);
        try {
          const device = await CtapHid.open(transport, { signal, onBusy: context.onBusy });
          const request: RequestContext = { origin: context.origin, topOrigin: context.topOrigin, isPublicSuffix: notASite, askPin: context.askPin, chooseAccount: context.chooseAccount, onTouch: context.onTouch, onBusy: context.onBusy, signal };
          return options.kind === 'get' ? await runGet(device, options, request) : await runCreate(device, options, request);
        } catch (error) {
          if (transport.gone.aborted && !context.signal.aborted && !chrome.isDestroyed() && cutShort(error)) {
            // Pulled out in the middle: the card asks for it again, and the request begins anew with the key plugged in then.
            nth = 0;
            continue;
          }
          if (error instanceof KeyRequestError) throw new KeyPathError(FAILURE_OF[error.kind], error.domName, error.message);
          if (isBusy(error)) throw new KeyPathError('in-use', 'NotAllowedError', (error as HidError).message);
          throw new KeyPathError(context.signal.aborted ? null : 'failed', 'NotAllowedError', error instanceof Error ? error.message : 'The security key did not answer.');
        } finally {
          transport.close();
        }
      }
    },
  };
}

