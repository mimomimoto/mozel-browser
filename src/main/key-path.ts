// Mozel's own path to a security key, as main/webauthn.ts uses it: Chromium gave up on a request because the key needs
// its PIN (Electron cannot ask for one), so Mozel opens the key through the chrome page (main/key-link.ts), speaks
// CTAP2 to it (main/fido/) with the PIN its card asked for, and hands the page the answer. This file is the seam
// between the two: what the watcher may ask of the path, and how the path says why it ended without an answer.

import type { WebContents } from 'electron';
import { isPublicSuffix, registrableDomain } from '../shared/public-suffix.ts';
import type { KeyFailure } from '../shared/webauthn.ts';
import type { KeyOptions, KeyResult } from '../shared/webauthn-request.ts';
import { KeyRequestError, runCreate, runGet, type KeyErrorKind } from './fido/client.ts';
import { CtapHid } from './fido/ctaphid.ts';
import type { KeyLinks } from './key-link.ts';

/** What the path is told while it works: where the request comes from, how to ask the user, and when to stop. */
export interface KeyPathContext {
  /** The requesting frame's origin, as main knows it (never a name from the page). */
  origin: string;
  /** Asks for the PIN on Mozel's card; null when the user cancelled. */
  askPin: (state: { retries: number | null; wrong: boolean }) => Promise<string | null>;
  /** No key is plugged in: the card says to insert one, and the first one plugged in is used. */
  onWaiting: () => void;
  /** The key waits for a touch. */
  onTouch: () => void;
  signal: AbortSignal;
}

export interface KeyPath {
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

/** Mozel's own path: a link to the key through the chrome page, CTAPHID on it, and the WebAuthn client (main/fido/). */
export function createKeyPath(links: KeyLinks): KeyPath {
  return {
    async run(chrome, options, context) {
      const transport = await links.open(chrome, { signal: context.signal, onWaiting: context.onWaiting });
      try {
        const device = await CtapHid.open(transport, { signal: context.signal });
        const request = { origin: context.origin, isPublicSuffix: notASite, askPin: context.askPin, onTouch: context.onTouch, signal: context.signal };
        return options.kind === 'get' ? await runGet(device, options, request) : await runCreate(device, options, request);
      } catch (error) {
        if (error instanceof KeyRequestError) throw new KeyPathError(FAILURE_OF[error.kind], error.domName, error.message);
        throw new KeyPathError(context.signal.aborted ? null : 'failed', 'NotAllowedError', error instanceof Error ? error.message : 'The security key did not answer.');
      } finally {
        transport.close();
      }
    },
  };
}

