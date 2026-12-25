// The WebAuthn client Mozel becomes for a security key that wants its PIN. Electron cannot ask for a key's PIN
// (docs/SECURITY.md, "Security keys"), so when Chromium gives up on such a request, the page's request is done again
// here: the chrome page opens the key (WebHID) and relays its reports, and this layer does what Chromium's WebAuthn
// client would have done, over CTAP2 (fido/ctap2.ts):
//
// - The origin and the relying party are checked first, before the key hears anything: an https origin (or http on
//   this machine), and an RP ID that is the origin's host or a parent domain of it that is not a public suffix (the
//   HTML spec's "registrable domain suffix of or equal to"; the public suffix list is injected).
// - The client data is serialised exactly as WebAuthn's "JSON-compatible serialization" writes it, and its SHA-256 is
//   what the key signs over. A request of a frame inside a page of another origin says so (crossOrigin, topOrigin).
// - User verification follows Chromium: the PIN is asked for when the page requires or prefers verification and the
//   key has a PIN, when no allow list is given or a passkey is to be stored (Chromium verifies the user for both), and
//   when the key insists (a CTAP2.0 key with a PIN makes no credential without it). A wrong PIN is asked again with
//   the retries the key has left; a blocked PIN ends the request with a kind the card can word.
// - Which requests are Mozel's at all is `wantsPin`: where a browser that can ask for a PIN would ask for it.
// - Allow and exclude lists are cut to what the key takes (maxCredentialIdLength, maxCredentialCountInList, and the
//   bytes of one message: maxMsgSize) and, when they need more than one request, probed silently (no touch, as Chromium
//   does) to find the batch the key knows.
// - An account registered the keys' older way (U2F) is found by the AppID the page names (`appid`, `appidExclude`) where
//   the key knows none of the accounts the newer way, as Chromium does (fido/u2f.ts).
// - Several passkeys for the site and no allow list: the key hands them over one by one and the user says which.
// - A passkey is protected as Chromium protects it (credProtect), so that it cannot be listed without the PIN.
// - The answer is checked (RP ID hash, user presence, verification when required, the credential's algorithm) and
//   mapped to the page's result; for a registration whose page asked for no attestation, the attestation is replaced by
//   "none" and the AAGUID zeroed, as Chromium does for a security key.
//
// Errors reach the page as the DOMException names Chromium uses (NotAllowedError for almost everything, so a site
// learns nothing about the key), with a kind for Mozel's own card. The PIN, its hash and the token are filled with
// zeros once used (the PIN as the page's sheet typed it is a JS string and cannot be). No Electron here.

import { createPublicKey } from 'node:crypto';
import { MOST_ACCOUNTS } from '../../shared/webauthn.ts';
import { CHROMIUMS_EXTENSIONS, toBase64url, type CreateOptions, type CreateResult, type GetOptions, type GetResult, type KeyOptions, type Protection, type Verification } from '../../shared/webauthn-request.ts';
import { CborError, encode, isBytes, type CborMap, type CborValue } from './cbor.ts';
import {
  AAGUID_OFFSET,
  CtapError,
  Flag,
  getAssertion,
  getInfo,
  getNextAssertion,
  getPinRetries,
  getPinToken,
  getPinUvAuthTokenUsingPinWithPermissions,
  makeCredential,
  MalformedAnswer,
  option,
  parseAuthData,
  Permission,
  sha256,
  Status,
  statusName,
  type AssertionResult,
  type AuthenticatorData,
  type AuthenticatorInfo,
  type MakeCredentialResult,
  type PinUvAuth,
} from './ctap2.ts';
import { HidError, KeepaliveStatus, type CtapDevice, type TransactionOptions } from './ctaphid.ts';
import { pinBytes, pinUvAuthProtocol, PinProtocolError, type PinUvAuthProtocol } from './pin-protocol.ts';
import { madeTheOlderWay, signTheOlderWay } from './u2f.ts';

// ----- errors -------------------------------------------------------------------------------------------

/** What the page is told: the DOMException's name. */
type DomErrorName = 'NotAllowedError' | 'InvalidStateError' | 'NotSupportedError' | 'SecurityError';

/** What Mozel's card says. */
export type KeyErrorKind =
  /** The user (Cancel, or no PIN given) or the page ended the request, or the key reported it cancelled. */
  | 'cancelled'
  /** The page's time ran out, or the key's own wait for a touch. */
  | 'timeout'
  /** The key refused the PIN more times than Mozel asks in one request. */
  | 'wrong-pin'
  /** No PIN tries are left: the key must be reset. */
  | 'pin-blocked'
  /** Three wrong PINs in a row: the key wants to be unplugged and plugged in again. */
  | 'pin-auth-blocked'
  /** The request needs the key to verify its user and the key has no PIN set. */
  | 'pin-not-set'
  /** The key wants its PIN changed before it is used (forcePINChange). */
  | 'pin-change'
  /** The key holds none of the credentials the page asked for. */
  | 'no-credentials'
  /** The key already holds a credential the page excluded. */
  | 'excluded'
  /** The key cannot do what was asked: no algorithm in common, no way to verify the user, no discoverable credentials. */
  | 'unsupported'
  /** The key declined (its own timeout or refusal). */
  | 'denied'
  /** The origin may not use this relying party. */
  | 'invalid-rp'
  /** The key said something Mozel cannot use: a protocol error, a malformed answer, a failure it does not name. */
  | 'device';

export class KeyRequestError extends Error {
  readonly domName: DomErrorName;
  readonly kind: KeyErrorKind;
  /** The CTAP status that ended the request, when one did. */
  readonly status: number | null;

  constructor(domName: DomErrorName, kind: KeyErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'KeyRequestError';
    this.domName = domName;
    this.kind = kind;
    this.status = status;
  }
}

const notAllowed = (kind: KeyErrorKind, message: string, status: number | null = null): KeyRequestError => new KeyRequestError('NotAllowedError', kind, message, status);

/** A key's status as the page and the card hear it. */
function fromStatus(status: number): KeyRequestError {
  const say = (kind: KeyErrorKind): KeyRequestError => notAllowed(kind, `the security key answered ${statusName(status)}`, status);
  switch (status) {
    case Status.CREDENTIAL_EXCLUDED:
      return new KeyRequestError('InvalidStateError', 'excluded', 'the security key already holds a credential the page excluded', status);
    case Status.UNSUPPORTED_ALGORITHM:
      return new KeyRequestError('NotSupportedError', 'unsupported', 'the security key makes no credential of the algorithms the page named', status);
    case Status.NO_CREDENTIALS:
      return say('no-credentials');
    case Status.PIN_INVALID:
      return say('wrong-pin');
    case Status.PIN_BLOCKED:
      return say('pin-blocked');
    case Status.PIN_AUTH_BLOCKED:
      return say('pin-auth-blocked');
    case Status.PIN_NOT_SET:
      return say('pin-not-set');
    case Status.PIN_POLICY_VIOLATION:
      return say('pin-change');
    case Status.OPERATION_DENIED:
    case Status.UV_BLOCKED:
    case Status.UV_INVALID:
      return say('denied');
    case Status.USER_ACTION_TIMEOUT:
    case Status.ACTION_TIMEOUT:
      return say('timeout');
    case Status.KEEPALIVE_CANCEL:
      return say('cancelled');
    default:
      return say('device');
  }
}

// ----- the origin and the relying party ------------------------------------------------------------------

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The host of an origin this path serves: https, or http on this machine (as shared/webauthn.ts `secureOrigin`).
 * Null for anything else, also an origin not written as browsers serialise one.
 */
export function originHost(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.protocol === 'https:') return url.hostname;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url.hostname;
  return null;
}

/** The URL spec's test: a host whose last label is a number is an IPv4 address (or no host at all); brackets are IPv6. */
const isIpAddress = (host: string): boolean => host.startsWith('[') || /^(\d+|0x[0-9a-f]*)$/i.test(host.slice(host.lastIndexOf('.') + 1));

const isDomain = (name: string): boolean => name.length > 0 && name.length <= 253 && name.split('.').every((label) => /^[a-z0-9_-]{1,63}$/.test(label));

/**
 * Whether an origin whose host is `originHost` may use `rpId`: the host itself, or a parent domain of it at a label
 * boundary that is neither a public suffix nor inside the host's public suffix (the HTML spec's "is a registrable
 * domain suffix of or is equal to"). Never an IP address, except on this machine, where the RP ID must be the host.
 * Lower case and no trailing dot, on both.
 */
export function validRpId(rpId: string, originHost: string, isPublicSuffix: (host: string) => boolean): boolean {
  if (rpId.length === 0 || rpId !== rpId.toLowerCase() || originHost !== originHost.toLowerCase()) return false;
  if (rpId.endsWith('.') || originHost.endsWith('.')) return false;
  if (LOOPBACK.has(originHost)) return rpId === originHost;
  if (isIpAddress(originHost) || isIpAddress(rpId) || !isDomain(originHost) || !isDomain(rpId)) return false;
  // The host itself is always its own RP ID, as in the HTML spec and Chromium; a host that is itself a public suffix
  // (or a single label, which the list's implicit "*" rule makes one) can name no parent, below.
  if (rpId === originHost) return true;
  if (!originHost.endsWith(`.${rpId}`)) return false;
  // Every name from the host down to the RP ID must not be a public suffix: then the RP ID is neither a public suffix
  // nor a suffix of the host's public suffix (bucket.s3.amazonaws.com may not name amazonaws.com).
  const labels = originHost.split('.');
  const rpLabels = rpId.split('.').length;
  for (let i = 0; i <= labels.length - rpLabels; i += 1) if (isPublicSuffix(labels.slice(i).join('.'))) return false;
  return true;
}

/** The registrable domain of a host, by the injected list of public suffixes; null for a host that is one, or no domain. */
function siteOf(host: string, isPublicSuffix: (host: string) => boolean): string | null {
  if (isIpAddress(host) || !isDomain(host) || isPublicSuffix(host)) return null;
  const labels = host.split('.');
  for (let i = 1; i < labels.length; i += 1) if (isPublicSuffix(labels.slice(i).join('.'))) return labels.slice(i - 1).join('.');
  return null;
}

/** Two AppIDs of Google's that its sites may name although they stand on another domain (Chromium and Firefox allow them). */
const GOOGLES_APPIDS = new Set(['https://www.gstatic.com/securitykey/origins.json', 'https://www.gstatic.com/securitykey/a/google.com/origins.json']);

/**
 * The AppID a page's origin may name for accounts of the older way (Chromium's ValidateAppIdExtension): an https URL of
 * the origin's own host or site; the empty one stands for the origin itself. Null for any other.
 */
export function appIdFor(appid: string, origin: string, isPublicSuffix: (host: string) => boolean): string | null {
  const host = originHost(origin);
  const named = appid === '' ? origin : appid;
  let url: URL;
  try {
    url = new URL(named);
  } catch {
    return null;
  }
  if (host === null || url.protocol !== 'https:' || !origin.startsWith('https:')) return null;
  if (url.hostname === host) return named;
  const site = siteOf(host, isPublicSuffix);
  if (site !== null && siteOf(url.hostname, isPublicSuffix) === site) return named;
  return (host === 'google.com' || host.endsWith('.google.com')) && GOOGLES_APPIDS.has(named) ? named : null;
}

// ----- client data -------------------------------------------------------------------------------------

const BACKSLASH = String.fromCharCode(0x5c);
const QUOTE = String.fromCharCode(0x22);

/** WebAuthn's CCDToString: a JSON string, escaping only `"`, `\` and what is below U+0020 (as \u00xx, lower case). */
function ccdToString(value: string): string {
  let out = QUOTE;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code === 0x22 || code === 0x5c) out += BACKSLASH + char;
    else if (code >= 0x20) out += char;
    else out += `${BACKSLASH}u${code.toString(16).padStart(4, '0')}`;
  }
  return out + QUOTE;
}

/**
 * The client data JSON as WebAuthn serialises it ("JSON-compatible serialization of client data"): type, challenge
 * (base64url), origin, and whether the request comes from a frame inside a page of another origin (`topOrigin`: that
 * page's, null for none), with nothing after. Its bytes are what the key's signature covers.
 */
export function clientDataJSON(type: 'webauthn.get' | 'webauthn.create', challenge: Uint8Array, origin: string, topOrigin: string | null = null): Uint8Array {
  const across = topOrigin === null ? '"crossOrigin":false' : `"crossOrigin":true,"topOrigin":${ccdToString(topOrigin)}`;
  const json = `{"type":${ccdToString(type)},"challenge":${ccdToString(toBase64url(challenge))},"origin":${ccdToString(origin)},${across}}`;
  return new TextEncoder().encode(json);
}

// ----- the request's time and its end ----------------------------------------------------------------------

/** Chromium's bounds for a page's timeout (as in shared/webauthn.ts): at least 3 minutes, at most 20 hours. */
const LEAST_WAIT_MS = 180_000;
const MOST_WAIT_MS = 72_000_000;

/** How long a request may take: the page's timeout within Chromium's bounds; the longest when it named none. */
export function requestDeadlineMs(timeout: number | null): number {
  return timeout === null ? MOST_WAIT_MS : Math.min(MOST_WAIT_MS, Math.max(LEAST_WAIT_MS, timeout));
}

export interface PinAsk {
  /** PIN tries the key has left, when it said. */
  retries: number | null;
  /** The PIN before this one was refused (by the key, or because it is too short or too long to send). */
  wrong: boolean;
}

export interface RequestContext {
  /** The requesting frame's origin, as main knows it (never a name from the page). */
  origin: string;
  /** The tab's page, where a frame of another origin inside it asks; null otherwise. */
  topOrigin: string | null;
  /** Whether a host name is a public suffix (the Public Suffix List, private registries included). */
  isPublicSuffix: (host: string) => boolean;
  /** Asks the user for the key's PIN; null when the user cancelled. */
  askPin: (state: PinAsk) => Promise<string | null>;
  /** Asks the user which of the key's accounts for the site signs in: its place in the list, or null when cancelled. */
  chooseAccount: (accounts: Array<{ name: string | null; displayName: string | null }>) => Promise<number | null>;
  /** The key waits for a touch. */
  onTouch: () => void;
  /** Another application has the key: its turn is waited for. */
  onBusy: () => void;
  /** The user's Cancel, the page's abort, or the tab going away. */
  signal: AbortSignal;
}

/** One request's end: the caller's signal or the deadline aborts everything the request is waiting on. */
class Ceremony {
  private readonly controller = new AbortController();
  private readonly context: RequestContext;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onCallerAbort = (): void => this.end('cancelled');
  ended: 'cancelled' | 'timeout' | null = null;

  constructor(context: RequestContext, timeout: number | null) {
    this.context = context;
    if (context.signal.aborted) this.end('cancelled');
    else context.signal.addEventListener('abort', this.onCallerAbort, { once: true });
    this.timer = setTimeout(() => this.end('timeout'), requestDeadlineMs(timeout));
  }

  private end(why: 'cancelled' | 'timeout'): void {
    if (this.ended) return;
    this.ended = why;
    this.controller.abort();
  }

  close(): void {
    clearTimeout(this.timer);
    this.context.signal.removeEventListener('abort', this.onCallerAbort);
  }

  stopped(): KeyRequestError {
    return this.ended === 'timeout' ? notAllowed('timeout', 'the request ran out of time') : notAllowed('cancelled', 'the request was cancelled');
  }

  check(): void {
    if (this.ended) throw this.stopped();
  }

  /**
   * Options for a command that wants no touch. (A key that another application waits on may say "touch me" on whatever
   * channel spoke last: a Solo 1 does. Before the PIN that is not this request's touch.)
   */
  get quiet(): TransactionOptions {
    return { signal: this.controller.signal, onBusy: this.context.onBusy };
  }

  /** Options for the others: the abort, and a touch reported when the key starts waiting for one. */
  get options(): TransactionOptions {
    return {
      ...this.quiet,
      onKeepalive: (status) => {
        if (status === KeepaliveStatus.UP_NEEDED) this.context.onTouch();
      },
    };
  }

  /** The user's PIN, or null for Cancel. */
  askPin(state: PinAsk): Promise<string | null> {
    return this.ask(() => this.context.askPin(state));
  }

  /** The account chosen (its place in the list), or null for Cancel. */
  chooseAccount(accounts: Array<{ name: string | null; displayName: string | null }>): Promise<number | null> {
    return this.ask(() => this.context.chooseAccount(accounts));
  }

  /** The user's answer to a card; an abort while the card is up ends the wait. */
  private ask<T>(question: () => Promise<T>): Promise<T> {
    this.check();
    const signal = this.controller.signal;
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(this.stopped());
      signal.addEventListener('abort', onAbort, { once: true });
      question().then(
        (answer) => {
          signal.removeEventListener('abort', onAbort);
          resolve(answer);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }

  /** Any error as the page and the card hear it. */
  failure(err: unknown): KeyRequestError {
    if (this.ended) return this.stopped();
    if (err instanceof KeyRequestError) return err;
    if (err instanceof CtapError) return fromStatus(err.status);
    if (err instanceof HidError && err.kind === 'aborted') return notAllowed('cancelled', 'the request was cancelled');
    if (err instanceof HidError || err instanceof MalformedAnswer || err instanceof PinProtocolError || err instanceof CborError) return notAllowed('device', err.message);
    return notAllowed('device', err instanceof Error ? err.message : String(err));
  }
}

// ----- user verification ---------------------------------------------------------------------------------

/** How the user is verified: the PIN (a pinUvAuthToken), the key's own sensor (the "uv" option), or not at all. */
type UvPlan = 'pin' | 'builtin' | 'none';

/**
 * `forced`: Chromium verifies the user for a sign-in with no allow list and for a passkey to be stored, whatever the
 * page says (shared/webauthn.ts `needsVerification`). `insists`: the key makes no credential without it.
 */
function planVerification(info: AuthenticatorInfo, uv: Verification, forced: boolean, insists: boolean): UvPlan {
  const clientPin = option(info, 'clientPin');
  const builtIn = option(info, 'uv') === true;
  const wanted = uv === 'required' || uv === 'preferred' || forced || insists;
  if (clientPin === true && wanted) return 'pin';
  if (builtIn && wanted) return 'builtin';
  if (uv === 'required') {
    if (clientPin === false) throw notAllowed('pin-not-set', 'the request needs a PIN and the security key has none');
    throw notAllowed('unsupported', 'the security key cannot verify its user');
  }
  return 'none';
}

const ES256 = -7;

/** A passkey is to be stored on the key: the page requires it, or prefers it and the key can. */
const storesPasskey = (info: AuthenticatorInfo, options: CreateOptions): boolean => options.residentKey === 'required' || (options.residentKey === 'preferred' && option(info, 'rk') === true);

/**
 * Whether a request is Mozel's to do with this key: where a browser that can ask for a PIN would ask for it (Chromium's
 * fido_device_authenticator.cc, PINUVDispositionForGetAssertion and …ForMakeCredential, with SupportsPIN() true). In
 * Electron SupportsPIN() is false: Chromium then fails the request after a touch, or, where the page only prefers
 * verification, answers without it, and a site that goes by the answer turns the user away.
 */
export function wantsPin(info: AuthenticatorInfo, options: KeyOptions): boolean {
  if (option(info, 'clientPin') !== true) return false;
  // The key's own sensor verifies the user, which Chromium can do; it says so when the sensor is locked.
  if (option(info, 'uv') === true) return false;
  let must = options.uv === 'required' || option(info, 'alwaysUv') === true;
  if (options.kind === 'get') must ||= options.allow.length === 0;
  else {
    // CTAP2.0: a key with a PIN makes no credential without it, but for one it makes the older way (U2F).
    const without = option(info, 'makeCredUvNotRqd') === true || (info.versions.includes('U2F_V2') && options.algs.includes(ES256));
    must ||= storesPasskey(info, options) || !without;
  }
  if (must) return true;
  // Only preferred: Chromium can go without the PIN, and that is better where the page wants what this path has not.
  return options.uv === 'preferred' && !options.extensions.some((name) => CHROMIUMS_EXTENSIONS.has(name));
}

/** Whether some key would be asked for its PIN for this request: all but a sign-in that names its accounts and wants none. */
export const mayWantPin = (options: KeyOptions): boolean => options.kind === 'create' || options.uv !== 'discouraged' || options.allow.length === 0;

/** Mozel asks for the PIN at most this many times in one request (a key that never counts down cannot loop it). */
const MOST_PIN_ASKS = 8;

/** The PIN/UV auth protocol to use: the first the key lists that Mozel speaks (protocol one for a CTAP2.0 key). */
function chooseProtocol(info: AuthenticatorInfo): PinUvAuthProtocol {
  const listed = info.pinUvAuthProtocols.length > 0 ? info.pinUvAuthProtocols : [1];
  for (const version of listed) {
    const protocol = pinUvAuthProtocol(version);
    if (protocol) return protocol;
  }
  throw notAllowed('unsupported', 'the security key speaks no PIN protocol Mozel knows');
}

interface Token {
  protocol: PinUvAuthProtocol;
  token: Uint8Array;
}

/** A pinUvAuthToken from the user's PIN: asked again on a wrong PIN, with the tries left; ended on a blocked one. */
async function tokenFromPin(device: CtapDevice, info: AuthenticatorInfo, ceremony: Ceremony, permissions: number, rpId: string): Promise<Token> {
  if (info.forcePINChange) throw notAllowed('pin-change', 'the security key wants its PIN changed first');
  const protocol = chooseProtocol(info);
  const withPermissions = option(info, 'pinUvAuthToken') === true;
  const readRetries = async (): Promise<number | null> => {
    try {
      const { retries, powerCycleState } = await getPinRetries(device, protocol.version, ceremony.quiet);
      if (powerCycleState === true) throw notAllowed('pin-auth-blocked', 'the security key wants to be unplugged and plugged in again');
      return retries;
    } catch (err) {
      // A key that does not say how many tries are left can still be asked for its PIN.
      if (err instanceof CtapError) return null;
      throw err;
    }
  };
  let retries = await readRetries();
  let wrong = false;
  for (let asked = 0; ; asked += 1) {
    if (retries === 0) throw notAllowed('pin-blocked', 'the security key has no PIN tries left', Status.PIN_BLOCKED);
    if (asked >= MOST_PIN_ASKS) throw notAllowed('wrong-pin', 'the PIN was refused too many times');
    const pin = await ceremony.askPin({ retries, wrong });
    if (pin === null) throw notAllowed('cancelled', 'no PIN was given');
    const bytes = pinBytes(pin);
    if (!bytes) {
      // Too short or too long to be any key's PIN: asked again without spending one of the key's tries.
      wrong = true;
      continue;
    }
    try {
      const token = withPermissions ? await getPinUvAuthTokenUsingPinWithPermissions(device, protocol, bytes, permissions, rpId, ceremony.options) : await getPinToken(device, protocol, bytes, ceremony.options);
      return { protocol, token };
    } catch (err) {
      if (!(err instanceof CtapError) || err.status !== Status.PIN_INVALID) throw err;
      wrong = true;
      retries = await readRetries();
    } finally {
      bytes.fill(0);
    }
  }
}

const pinUvAuth = (token: Token | null, clientDataHash: Uint8Array): PinUvAuth | null => (token ? { param: token.protocol.authenticate(token.token, clientDataHash), protocol: token.protocol.version } : null);

// ----- credential lists ------------------------------------------------------------------------------------

/** What a key takes in one message when it does not say (CTAP 2.1, maxMsgSize). */
const DEFAULT_MESSAGE = 1024;
/** A credential descriptor beside its id, in CBOR: the map, its two names, "public-key" and the lengths. */
const DESCRIPTOR = 24;
/** A request's bytes beside its list and the page's own texts: hashes, the PIN's parameter, options, CBOR's own. */
const REQUEST = 160;
const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/**
 * A list cut into what the key takes in one request, as Chromium cuts it: ids longer than the key's longest are left
 * out (the key cannot have made them); a key that does not give its longest id gets one id per request. Beyond that,
 * no request is longer than the key's messages may be (`rest`: the bytes of the request that are not the list): a real
 * key that names 16 ids of 70 bytes and messages of 1308 refuses the sixteen at once (ERR_INVALID_LEN).
 */
function batches(ids: Uint8Array[], info: AuthenticatorInfo, rest: number): Uint8Array[][] {
  const longest = info.maxCredentialIdLength;
  const most = longest !== null ? Math.max(info.maxCredentialCountInList ?? 1, 1) : 1;
  const room = (info.maxMsgSize ?? DEFAULT_MESSAGE) - rest;
  const out: Uint8Array[][] = [[]];
  let left = room;
  for (const id of ids) {
    if (longest !== null && id.length > longest) continue;
    const size = id.length + DESCRIPTOR;
    const last = out.at(-1)!;
    if (last.length === most || (last.length > 0 && size > left)) {
      out.push([]);
      left = room;
    }
    out.at(-1)!.push(id);
    left -= size;
  }
  return out;
}

/**
 * The one batch (or the one credential) of a list the key knows, by silent requests (no touch: "up" false), each with
 * the request's pinUvAuthParam so that credentials that need verification are found too. Null when it knows none.
 */
async function probe(device: CtapDevice, list: Uint8Array[][], rpId: string, clientDataHash: Uint8Array, auth: PinUvAuth | null, options: TransactionOptions): Promise<Uint8Array[] | null> {
  for (const batch of list) {
    if (batch.length === 0) continue;
    try {
      const found = await getAssertion(device, { rpId, clientDataHash, allowList: batch, up: false, uv: false, pinUvAuth: auth }, options);
      // Only an id of the batch is taken from the key's answer; one it names from elsewhere leaves the whole batch.
      const known = found.credentialId ? batch.find((id) => sameBytes(id, found.credentialId!)) : undefined;
      return known ? [known] : batch;
    } catch (err) {
      if (err instanceof CtapError && err.status === Status.NO_CREDENTIALS) continue;
      throw err;
    }
  }
  return null;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

// ----- the credential's public key ---------------------------------------------------------------------------

const COSE_ALG = 3;

/**
 * The credential's public key as SubjectPublicKeyInfo (DER), for the algorithms the page's getPublicKey() knows:
 * ES256 (EC2 P-256), EdDSA (Ed25519) and RS256. Null for any other algorithm; a key of a known algorithm that is
 * not well formed is a MalformedAnswer.
 */
export function coseToSpki(cose: CborMap): { alg: number; spki: Uint8Array | null } {
  const alg = cose.get(COSE_ALG);
  if (typeof alg !== 'number' || !Number.isSafeInteger(alg)) throw new MalformedAnswer('the credential public key names no algorithm');
  const b64 = (value: CborValue | undefined, size: number | null): string => {
    if (!isBytes(value) || value.length === 0 || (size !== null && value.length !== size)) throw new MalformedAnswer('the credential public key is not well formed');
    return Buffer.from(value).toString('base64url');
  };
  const kty = cose.get(1);
  const crv = cose.get(-1);
  let jwk: JsonWebKey | null = null;
  if (alg === -7) {
    if (kty !== 2 || crv !== 1) throw new MalformedAnswer('an ES256 credential key is not on P-256');
    jwk = { kty: 'EC', crv: 'P-256', x: b64(cose.get(-2), 32), y: b64(cose.get(-3), 32) };
  } else if (alg === -8) {
    if (kty !== 1) throw new MalformedAnswer('an EdDSA credential key is not an OKP key');
    if (crv !== 6) return { alg, spki: null };
    jwk = { kty: 'OKP', crv: 'Ed25519', x: b64(cose.get(-2), 32) };
  } else if (alg === -257) {
    if (kty !== 3) throw new MalformedAnswer('an RS256 credential key is not an RSA key');
    jwk = { kty: 'RSA', n: b64(cose.get(-1), null), e: b64(cose.get(-2), null) };
  }
  if (!jwk) return { alg, spki: null };
  try {
    return { alg, spki: new Uint8Array(createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'der' })) };
  } catch {
    throw new MalformedAnswer('the credential public key is not a valid key');
  }
}

// ----- before the request ----------------------------------------------------------------------------------

/** Whether the page's origin may name the relying party and the AppID of its request (checked again when it is made). */
export function mayUse(options: KeyOptions, origin: string, isPublicSuffix: (host: string) => boolean): boolean {
  const host = originHost(origin);
  const asked = options.kind === 'get' ? options.rpId : options.rp.id;
  const appid = options.kind === 'get' ? options.appid : options.appidExclude;
  return host !== null && validRpId(asked ?? host, host, isPublicSuffix) && (appid === null || appIdFor(appid, origin, isPublicSuffix) !== null);
}

/** The hash the older way knows a site by, where the page named an AppID and the key speaks that way at all. */
function olderSite(appid: string | null, info: AuthenticatorInfo, origin: string, isPublicSuffix: (host: string) => boolean): Uint8Array | null {
  if (appid === null) return null;
  const named = appIdFor(appid, origin, isPublicSuffix);
  if (named === null) throw new KeyRequestError('SecurityError', 'invalid-rp', 'the origin may not use this AppID');
  return info.versions.includes('U2F_V2') ? sha256(new TextEncoder().encode(named)) : null;
}

/** Whether the key says, without a touch or the PIN, that it holds a credential the page allows. */
export async function holdsOneOf(device: CtapDevice, info: AuthenticatorInfo, options: GetOptions, origin: string, isPublicSuffix: (host: string) => boolean, signal: AbortSignal): Promise<boolean> {
  const rpId = options.rpId ?? originHost(origin);
  if (rpId === null) return false;
  const ids = options.allow.map((ref) => ref.id);
  const anything = sha256(options.challenge);
  if ((await probe(device, batches(ids, info, REQUEST + bytesOf(rpId)), rpId, anything, null, { signal })) !== null) return true;
  const older = olderSite(options.appid, info, origin, isPublicSuffix);
  return older !== null && (await madeTheOlderWay(device, ids, older, anything, { signal })) !== null;
}

// ----- sign-in ------------------------------------------------------------------------------------------

/** Checks the RP and the origin; the RP ID to use. */
function relyingParty(asked: string | null, context: RequestContext): string {
  const host = originHost(context.origin);
  if (host === null) throw new KeyRequestError('SecurityError', 'invalid-rp', 'the origin is not one WebAuthn runs on');
  const rpId = asked ?? host;
  if (!validRpId(rpId, host, context.isPublicSuffix)) throw new KeyRequestError('SecurityError', 'invalid-rp', 'the origin may not use this relying party');
  return rpId;
}

/** The authenticator data of an answer, checked against the request; it is never trusted further than this. */
function checkedAuthData(bytes: Uint8Array, rpId: string, verified: boolean): AuthenticatorData {
  const data = parseAuthData(bytes);
  if (!sameBytes(data.rpIdHash, sha256(new TextEncoder().encode(rpId)))) throw new MalformedAnswer('the security key answered for another relying party');
  if (!(data.flags & Flag.UP)) throw new MalformedAnswer('the security key answered without the user present');
  if (verified && !(data.flags & Flag.UV)) throw new MalformedAnswer('the security key answered without verifying the user');
  return data;
}

/** Sends the request again with the PIN once, when a key answers that it needs one and none was given. */
async function withPinFallback<T>(attempt: (token: Token | null) => Promise<T>, token: Token | null, getToken: () => Promise<Token>, keep: (token: Token) => void): Promise<T> {
  try {
    return await attempt(token);
  } catch (err) {
    if (token || !(err instanceof CtapError) || err.status !== Status.PUAT_REQUIRED) throw err;
    const fresh = await getToken();
    keep(fresh);
    return await attempt(fresh);
  }
}

/** Several passkeys for the site: the rest are asked of the key (it lists them newest first), and the user says which. */
async function accountOf(device: CtapDevice, first: AssertionResult, ceremony: Ceremony): Promise<AssertionResult> {
  const count = Math.min(first.numberOfCredentials ?? 1, MOST_ACCOUNTS);
  if (count < 2 || first.userSelected) return first;
  const all = [first];
  while (all.length < count) all.push(await getNextAssertion(device, ceremony.options));
  const place = await ceremony.chooseAccount(all.map((one) => ({ name: one.user?.name ?? null, displayName: one.user?.displayName ?? null })));
  const chosen = place === null ? undefined : all[place];
  if (!chosen) throw notAllowed('cancelled', 'no account was chosen');
  return chosen;
}

/** A sign-in on `device` for the page's request. Rejects with KeyRequestError. */
export async function runGet(device: CtapDevice, options: GetOptions, context: RequestContext): Promise<GetResult> {
  const rpId = relyingParty(options.rpId, context);
  const clientData = clientDataJSON('webauthn.get', options.challenge, context.origin, context.topOrigin);
  const clientDataHash = sha256(clientData);
  const ceremony = new Ceremony(context, options.timeout);
  let token: Token | null = null;
  try {
    ceremony.check();
    const info = await getInfo(device, ceremony.quiet);
    const discoverable = options.allow.length === 0;
    if (discoverable && option(info, 'rk') !== true) throw notAllowed('unsupported', 'the security key keeps no passkeys');
    const plan = planVerification(info, options.uv, discoverable, option(info, 'alwaysUv') === true);
    const getToken = (): Promise<Token> => {
      if (option(info, 'clientPin') !== true) throw notAllowed(option(info, 'clientPin') === false ? 'pin-not-set' : 'unsupported', 'the security key wants a PIN it does not have');
      return tokenFromPin(device, info, ceremony, Permission.ga, rpId);
    };
    const ids = options.allow.map((ref) => ref.id);
    const cut = batches(ids, info, REQUEST + bytesOf(rpId));
    // An answer of the older way is never verified, so it is no answer to a page that requires that.
    const older = options.uv === 'required' ? null : olderSite(options.appid, info, context.origin, context.isPublicSuffix);
    // Before the PIN is asked for: nothing the page allows can be this key's.
    if (!discoverable && !older && cut.length === 1 && cut[0]!.length === 0) throw notAllowed('no-credentials', 'no credential the page allows can be on this security key');
    if (plan === 'pin') token = await getToken();

    let allowList: Uint8Array[] = [];
    if (!discoverable) {
      // (Which way the account was made is asked first, so that the one touch is for the right question.)
      allowList = cut.length === 1 && !older ? cut[0]! : ((await probe(device, cut, rpId, clientDataHash, pinUvAuth(token, clientDataHash), ceremony.options)) ?? []);
      if (allowList.length === 0) {
        const id = older && (await madeTheOlderWay(device, ids, older, clientDataHash, ceremony.options));
        if (!id) throw notAllowed('no-credentials', 'the security key holds none of the credentials the page allows', Status.NO_CREDENTIALS);
        const { authData, signature } = await signTheOlderWay(device, id, older, clientDataHash, context.onTouch, ceremony.options);
        return { kind: 'get', id: toBase64url(id), clientDataJSON: toBase64url(clientData), authenticatorData: toBase64url(authData), signature: toBase64url(signature), userHandle: null, appid: true };
      }
    }

    const signed: AssertionResult = await withPinFallback(
      (current) => getAssertion(device, { rpId, clientDataHash, allowList, up: true, uv: plan === 'builtin' && !current, pinUvAuth: pinUvAuth(current, clientDataHash) }, ceremony.options),
      token,
      getToken,
      (fresh) => (token = fresh),
    );
    const answer = discoverable ? await accountOf(device, signed, ceremony) : signed;
    const credentialId = answer.credentialId ?? (allowList.length === 1 ? allowList[0]! : null);
    if (!credentialId) throw new MalformedAnswer('the security key did not say which credential it used');
    if (!discoverable && !options.allow.some((ref) => sameBytes(ref.id, credentialId))) throw new MalformedAnswer('the security key used a credential the page did not allow');
    checkedAuthData(answer.authData, rpId, options.uv === 'required');
    if (discoverable && !answer.user) throw new MalformedAnswer('the security key named no user for a passkey');
    if (answer.signature.length === 0) throw new MalformedAnswer('the security key sent an empty signature');
    return {
      kind: 'get',
      id: toBase64url(credentialId),
      clientDataJSON: toBase64url(clientData),
      authenticatorData: toBase64url(answer.authData),
      signature: toBase64url(answer.signature),
      userHandle: answer.user ? toBase64url(answer.user.id) : null,
      appid: options.appid === null ? null : false,
    };
  } catch (err) {
    throw ceremony.failure(err);
  } finally {
    token?.token.fill(0);
    ceremony.close();
  }
}

// ----- registration --------------------------------------------------------------------------------------

const KNOWN_TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal']);

const LEVEL: Record<Protection, 1 | 2 | 3> = { userVerificationOptional: 1, userVerificationOptionalWithCredentialIDList: 2, userVerificationRequired: 3 };

/**
 * How far the new credential is protected (credProtect): as the page says, or as Chromium does for one that names
 * nothing (ProtectionPolicyToCredProtect): a passkey is not listed without the PIN (2), and one a page requires while it
 * only prefers verification signs for nobody without it (3). Null leaves it to the key.
 */
function protectionLevel(info: AuthenticatorInfo, options: CreateOptions): 1 | 2 | 3 | null {
  const known = info.extensions.includes('credProtect');
  if (!known) {
    if (options.enforceProtection && options.protection !== null && options.protection !== 'userVerificationOptional') throw notAllowed('unsupported', 'the security key cannot protect a credential as the page asks');
    return null;
  }
  if (options.protection) return LEVEL[options.protection];
  if (options.residentKey === 'discouraged') return null;
  return options.residentKey === 'required' && options.uv === 'preferred' ? 3 : 2;
}

/** The attestation object the page gets, and the authenticator data inside it. */
function conveyed(result: MakeCredentialResult, aaguid: Uint8Array, attestation: CreateOptions['attestation']): { attestationObject: Uint8Array; authData: Uint8Array } {
  // Self attestation (packed, no certificate, a zero AAGUID) identifies nothing and is passed on, as Chromium does.
  const selfAttestation = result.fmt === 'packed' && !result.attStmt.has('x5c') && aaguid.every((byte) => byte === 0);
  if (attestation === 'direct' || attestation === 'enterprise' || selfAttestation) {
    const object = new Map<string, CborValue>([
      ['fmt', result.fmt],
      ['attStmt', result.attStmt],
      ['authData', result.authData],
    ]);
    return { attestationObject: encode(object), authData: result.authData };
  }
  // 'none', and 'indirect' (which lets the client anonymise): a "none" statement and a zero AAGUID, as Chromium
  // gives a security key's registration that asked for no attestation (kEraseAttestationAndAaguid).
  const authData = result.authData.slice();
  authData.fill(0, AAGUID_OFFSET, AAGUID_OFFSET + 16);
  const object = new Map<string, CborValue>([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]);
  return { attestationObject: encode(object), authData };
}

/** A registration on `device` for the page's request. Rejects with KeyRequestError. */
export async function runCreate(device: CtapDevice, options: CreateOptions, context: RequestContext): Promise<CreateResult> {
  const rpId = relyingParty(options.rp.id, context);
  const clientData = clientDataJSON('webauthn.create', options.challenge, context.origin, context.topOrigin);
  const clientDataHash = sha256(clientData);
  const ceremony = new Ceremony(context, options.timeout);
  let token: Token | null = null;
  try {
    ceremony.check();
    const info = await getInfo(device, ceremony.quiet);
    // The page's algorithms in its order, cut to those the key says it makes (a CTAP2.0 key says nothing: all are sent).
    const algs = info.algorithms ? options.algs.filter((alg) => info.algorithms!.includes(alg)) : options.algs;
    if (algs.length === 0) throw new KeyRequestError('NotSupportedError', 'unsupported', 'the security key makes no credential of the algorithms the page named');
    if (options.residentKey === 'required' && option(info, 'rk') !== true) throw notAllowed('unsupported', 'the security key keeps no passkeys');
    const rk = storesPasskey(info, options);
    const credProtect = protectionLevel(info, options);
    // A key with some form of verification makes no credential without it unless it says makeCredUvNotRqd.
    const protectedKey = option(info, 'clientPin') === true || option(info, 'uv') === true;
    const insists = protectedKey && (option(info, 'makeCredUvNotRqd') !== true || option(info, 'alwaysUv') === true);
    const plan = planVerification(info, options.uv, rk, insists);
    const getToken = (): Promise<Token> => {
      if (option(info, 'clientPin') !== true) throw notAllowed(option(info, 'clientPin') === false ? 'pin-not-set' : 'unsupported', 'the security key wants a PIN it does not have');
      // ga as well: the exclude list may be probed with getAssertion under the same token.
      return tokenFromPin(device, info, ceremony, Permission.mc | Permission.ga, rpId);
    };
    const older = options.exclude.length > 0 ? olderSite(options.appidExclude, info, context.origin, context.isPublicSuffix) : null;
    if (plan === 'pin') token = await getToken();

    const excluded = options.exclude.map((ref) => ref.id);
    const cut = batches(
      excluded,
      info,
      REQUEST + 60 + bytesOf(rpId) + bytesOf(options.rp.name) + options.user.id.length + bytesOf(options.user.name) + bytesOf(options.user.displayName) + algs.length * 30,
    );
    const excludeList = cut.length === 1 ? cut[0]! : ((await probe(device, cut, rpId, clientDataHash, pinUvAuth(token, clientDataHash), ceremony.options)) ?? []);
    const theirs = older && (await madeTheOlderWay(device, excluded, older, clientDataHash, ceremony.options));
    if (theirs) {
      // The page hears of it after a touch, as of any account the key excludes itself.
      await signTheOlderWay(device, theirs, older, clientDataHash, context.onTouch, ceremony.options);
      throw fromStatus(Status.CREDENTIAL_EXCLUDED);
    }

    const result = await withPinFallback(
      (current) =>
        makeCredential(
          device,
          {
            clientDataHash,
            rp: { id: rpId, name: options.rp.name },
            user: { id: options.user.id, name: options.user.name, displayName: options.user.displayName },
            algs,
            excludeList,
            credProtect,
            rk,
            uv: plan === 'builtin' && !current,
            pinUvAuth: pinUvAuth(current, clientDataHash),
          },
          ceremony.options,
        ),
      token,
      getToken,
      (fresh) => (token = fresh),
    );
    const data = checkedAuthData(result.authData, rpId, options.uv === 'required');
    if (!data.attested) throw new MalformedAnswer('the security key made a credential without attested credential data');
    const { alg, spki } = coseToSpki(data.attested.publicKey);
    if (!algs.includes(alg)) throw new MalformedAnswer('the security key made a credential of an algorithm the page did not name');
    const { attestationObject, authData } = conveyed(result, data.attested.aaguid, options.attestation);
    const transports = [...new Set(['usb', ...info.transports.filter((t) => KNOWN_TRANSPORTS.has(t))])].sort();
    return {
      kind: 'create',
      id: toBase64url(data.attested.credentialId),
      clientDataJSON: toBase64url(clientData),
      attestationObject: toBase64url(attestationObject),
      authenticatorData: toBase64url(authData),
      publicKey: spki ? toBase64url(spki) : null,
      publicKeyAlgorithm: alg,
      transports,
      // Whether the key was asked to keep the credential as a passkey; a CTAP2.1 key makes it so exactly then.
      credProps: options.credProps ? { rk } : null,
    };
  } catch (err) {
    throw ceremony.failure(err);
  } finally {
    token?.token.fill(0);
    ceremony.close();
  }
}
