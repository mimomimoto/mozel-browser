// A page's WebAuthn request as Mozel carries it when it does the request itself (a key that needs its PIN, which
// Electron cannot ask for: shared/webauthn.ts). The page's watcher (shared/webauthn-page.ts) writes the request's
// options as plain JSON with every byte string in base64url; main reads them back here and drops anything of another
// shape, since the page's world can write anything. The answer goes back the same way. Pure.
//
// Only what Mozel's own path uses is carried: the challenge, the relying party, the accounts allowed or excluded, user
// verification, resident keys, the kind of authenticator, attestation, the timeout, the extensions it answers
// (`credProps`, `credentialProtectionPolicy`, `appid`, `appidExclude`) and the names of all of them, since a request
// whose extensions it cannot answer is better left to Chromium where that can do without the PIN. The site never names
// its origin here: main takes that from the frame.

/** A credential the page allows (a sign-in) or excludes (a registration). */
import { isRecord } from './json.ts';

export interface KeyCredentialRef {
  id: Uint8Array;
  /** As the page gave them; only known names are kept. */
  transports: string[];
}

export type Verification = 'required' | 'preferred' | 'discouraged';

export interface GetOptions {
  kind: 'get';
  challenge: Uint8Array;
  /** The relying party the page named; null means the origin's own host. */
  rpId: string | null;
  allow: KeyCredentialRef[];
  uv: Verification;
  /** The name the site had with the keys' older way (U2F), for accounts registered then; null when the page gave none. */
  appid: string | null;
  /** The names of the extensions the page asked for. */
  extensions: string[];
  /** Milliseconds, as the page asked; null when it named none. */
  timeout: number | null;
}

/** How far a credential is to be protected (the credProtect extension's levels 1 to 3), as WebAuthn names them. */
export type Protection = 'userVerificationOptional' | 'userVerificationOptionalWithCredentialIDList' | 'userVerificationRequired';

export interface CreateOptions {
  kind: 'create';
  challenge: Uint8Array;
  rp: { id: string | null; name: string };
  user: { id: Uint8Array; name: string; displayName: string };
  /** The COSE algorithms of the page's `pubKeyCredParams` of type `public-key`, in the page's order. */
  algs: number[];
  exclude: KeyCredentialRef[];
  residentKey: Verification;
  uv: Verification;
  attestation: 'none' | 'indirect' | 'direct' | 'enterprise';
  /** The kind of authenticator the page wants; null when it takes any. */
  attachment: 'platform' | 'cross-platform' | null;
  /** The page asked for the `credProps` extension. */
  credProps: boolean;
  /** The page's `credentialProtectionPolicy`, and whether it takes no key that cannot keep to it. */
  protection: Protection | null;
  enforceProtection: boolean;
  /** The site's name with the older way (U2F), when accounts registered then are excluded too; null when it gave none. */
  appidExclude: string | null;
  /** The names of the extensions the page asked for. */
  extensions: string[];
  timeout: number | null;
}

export type KeyOptions = GetOptions | CreateOptions;

/** A sign-in's answer, every byte string in base64url. */
export interface GetResult {
  kind: 'get';
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  userHandle: string | null;
  /** Whether the account was one of the older way (U2F); null when the page did not ask (`appid`). */
  appid: boolean | null;
}

/** A registration's answer, every byte string in base64url. */
export interface CreateResult {
  kind: 'create';
  id: string;
  clientDataJSON: string;
  attestationObject: string;
  authenticatorData: string;
  /** The credential's public key as SubjectPublicKeyInfo (DER); null for an algorithm Mozel cannot express so. */
  publicKey: string | null;
  publicKeyAlgorithm: number;
  transports: string[];
  /** Present when the page asked for `credProps`. */
  credProps: { rk: boolean } | null;
}

export type KeyResult = GetResult | CreateResult;

/**
 * Bounds a page's request is held to. A request that is refused here is Chromium's, which asks for no PIN: so they are no
 * tighter than Chromium's own (a challenge may be of any length there, however short a site makes it).
 */
export const LIMITS = {
  challenge: 65_536,
  credentialId: { min: 1, max: 1023 },
  credentials: 64,
  userId: { min: 1, max: 64 },
  name: 256,
  rpId: 253,
  appid: 2048,
  algs: 32,
  extensions: 32,
} as const;

const TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal', 'cable']);

// ----- base64url ----------------------------------------------------------------------------------

export function toBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Bytes from base64url (padding optional); null when the text is not base64url. */
export function fromBase64url(text: string): Uint8Array | null {
  const bare = text.replace(/={1,2}$/, '');
  if (!/^[A-Za-z0-9_-]*$/.test(bare) || bare.length % 4 === 1) return null;
  const padded = bare.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (bare.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// ----- reading what the page wrote ------------------------------------------------------------------

const bytes = (value: unknown, min: number, max: number): Uint8Array | null => {
  if (typeof value !== 'string' || value.length > Math.ceil((max * 4) / 3) + 4) return null;
  const out = fromBase64url(value);
  return out && out.length >= min && out.length <= max ? out : null;
};

/** A name as the key keeps it: a longer one is cut (a key cuts it again, to 64 bytes and more), never through a character. */
const name = (value: unknown): string | null => (typeof value === 'string' ? value.slice(0, LIMITS.name).replace(/[\uD800-\uDBFF]$/, '') : null);

/** An AppID of the older way as the page wrote it; null when it named none. Whether the site may use it is main's to say. */
const appidOf = (value: unknown): string | null | undefined => {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' && value.length <= LIMITS.appid ? value : undefined;
};

const verification = (value: unknown): Verification | null => (value === 'required' || value === 'preferred' || value === 'discouraged' ? value : null);

const timeoutOf = (value: unknown): number | null | undefined => {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 1e10) : undefined;
};

const credentialList = (value: unknown): KeyCredentialRef[] | null => {
  if (!Array.isArray(value) || value.length > LIMITS.credentials) return null;
  const out: KeyCredentialRef[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const id = bytes(item['id'], 0, 65_535);
    const transports = item['transports'];
    if (!id || !Array.isArray(transports) || transports.length > 8) return null;
    // An id no key can have made is passed over; the others still name accounts.
    if (id.length < LIMITS.credentialId.min || id.length > LIMITS.credentialId.max) continue;
    out.push({ id, transports: transports.filter((t): t is string => typeof t === 'string' && TRANSPORTS.has(t)) });
  }
  // (A list of nothing else is not "no list", which would ask for any passkey of the site.)
  return out.length === 0 && value.length > 0 ? null : out;
};

/** A relying party id as written: a host name, lower case, no port; checked against the origin elsewhere (main). */
const rpIdOf = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.rpId) return undefined;
  return /^[a-z0-9.-]+$/i.test(value) ? value.toLowerCase() : undefined;
};

const extensionNames = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= LIMITS.extensions && value.every((name): name is string => typeof name === 'string' && name.length <= 64) ? value : null;

const PROTECTIONS: ReadonlySet<unknown> = new Set<Protection>(['userVerificationOptional', 'userVerificationOptionalWithCredentialIDList', 'userVerificationRequired']);

/**
 * What a page may want of the key besides, by the names Chromium 156 knows (authentication_extensions_client_inputs.idl):
 * what Mozel's own path answers, or passes over as Chromium does, and what only Chromium answers. A name on neither side
 * is passed over by both: sites go on sending names no browser answers.
 */
export const OWN_EXTENSIONS: ReadonlySet<string> = new Set(['appid', 'appidExclude', 'credProps', 'credentialProtectionPolicy', 'enforceCredentialProtectionPolicy', 'minPinLength', 'uvm']);
export const CHROMIUMS_EXTENSIONS: ReadonlySet<string> = new Set(['cmtgKey', 'credBlob', 'getCredBlob', 'hmacCreateSecret', 'largeBlob', 'payment', 'prf', 'remoteClientDataJSON', 'remoteDesktopClientOverride']);

/** Transports a key that is plugged in can answer for; a credential that names none may be anywhere. */
const ON_A_KEY = new Set(['usb', 'nfc', 'ble', 'smart-card']);

/** Whether a security key can answer the request at all: not one for this device's own passkeys, or a phone's. */
export function forSecurityKey(options: KeyOptions): boolean {
  if (options.kind === 'create') return options.attachment !== 'platform';
  return options.allow.length === 0 || options.allow.some((ref) => ref.transports.length === 0 || ref.transports.some((t) => ON_A_KEY.has(t)));
}

/** The request as main accepts it from the page's world; null for anything of another shape. */
export function readKeyOptions(raw: unknown): KeyOptions | null {
  if (!isRecord(raw)) return null;
  const challenge = bytes(raw['challenge'], 0, LIMITS.challenge);
  const timeout = timeoutOf(raw['timeout']);
  const uv = verification(raw['uv']);
  const extensions = extensionNames(raw['extensions']);
  if (!challenge || timeout === undefined || !uv || !extensions) return null;
  if (raw['kind'] === 'get') {
    const rpId = rpIdOf(raw['rpId']);
    const allow = credentialList(raw['allow']);
    const appid = appidOf(raw['appid']);
    if (rpId === undefined || !allow || appid === undefined) return null;
    return { kind: 'get', challenge, rpId, allow, uv, appid, extensions, timeout };
  }
  if (raw['kind'] !== 'create') return null;
  const rp = raw['rp'];
  const user = raw['user'];
  const algs = raw['algs'];
  const exclude = credentialList(raw['exclude']);
  const residentKey = verification(raw['residentKey']);
  const attestation = raw['attestation'];
  if (!isRecord(rp) || !isRecord(user) || !exclude || !residentKey) return null;
  const rpId = rpIdOf(rp['id']);
  const rpName = name(rp['name']);
  const userId = bytes(user['id'], LIMITS.userId.min, LIMITS.userId.max);
  const userName = name(user['name']);
  const displayName = name(user['displayName']);
  const appidExclude = appidOf(raw['appidExclude']);
  if (rpId === undefined || rpName === null || !userId || userName === null || displayName === null || appidExclude === undefined) return null;
  if (!Array.isArray(algs) || algs.length === 0 || algs.length > LIMITS.algs || !algs.every((a) => Number.isInteger(a) && Math.abs(a as number) < 2 ** 31)) return null;
  if (attestation !== 'none' && attestation !== 'indirect' && attestation !== 'direct' && attestation !== 'enterprise') return null;
  const attachment = raw['attachment'];
  const protection = raw['protection'];
  if (attachment !== 'platform' && attachment !== 'cross-platform' && attachment !== null) return null;
  if (protection !== null && !PROTECTIONS.has(protection)) return null;
  if (typeof raw['credProps'] !== 'boolean' || typeof raw['enforceProtection'] !== 'boolean') return null;
  return {
    kind: 'create',
    challenge,
    rp: { id: rpId, name: rpName },
    user: { id: userId, name: userName, displayName },
    algs: algs as number[],
    exclude,
    residentKey,
    uv,
    attestation,
    attachment,
    credProps: raw['credProps'],
    protection: protection as Protection | null,
    enforceProtection: raw['enforceProtection'],
    appidExclude,
    extensions,
    timeout,
  };
}
