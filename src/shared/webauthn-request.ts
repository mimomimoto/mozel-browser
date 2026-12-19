// A page's WebAuthn request as Mozel carries it when it does the request itself (a key that needs its PIN, which
// Electron cannot ask for: shared/webauthn.ts). The page's watcher (shared/webauthn-page.ts) writes the request's
// options as plain JSON with every byte string in base64url; main reads them back here and drops anything of another
// shape, since the page's world can write anything. The answer goes back the same way. Pure.
//
// Only what Mozel's own path uses is carried: the challenge, the relying party, the accounts allowed or excluded, user
// verification, resident keys, attestation, the timeout, and the one extension it answers (`credProps`). The site never
// names its origin here: main takes that from the frame.

/** A credential the page allows (a sign-in) or excludes (a registration). */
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
  /** Milliseconds, as the page asked; null when it named none. */
  timeout: number | null;
}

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
  /** The page asked for the `credProps` extension. */
  credProps: boolean;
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

/** Bounds a page's request is held to (WebAuthn and Chromium allow no more in practice). */
export const LIMITS = {
  challenge: { min: 16, max: 4096 },
  credentialId: { min: 1, max: 1023 },
  credentials: 64,
  userId: { min: 1, max: 64 },
  name: 256,
  rpId: 253,
  algs: 32,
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const bytes = (value: unknown, min: number, max: number): Uint8Array | null => {
  if (typeof value !== 'string' || value.length > Math.ceil((max * 4) / 3) + 4) return null;
  const out = fromBase64url(value);
  return out && out.length >= min && out.length <= max ? out : null;
};

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null);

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
    const id = bytes(item['id'], LIMITS.credentialId.min, LIMITS.credentialId.max);
    const transports = item['transports'];
    if (!id || !Array.isArray(transports) || transports.length > 8) return null;
    out.push({ id, transports: transports.filter((t): t is string => typeof t === 'string' && TRANSPORTS.has(t)) });
  }
  return out;
};

/** A relying party id as written: a host name, lower case, no port; checked against the origin elsewhere (main). */
const rpIdOf = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.rpId) return undefined;
  return /^[a-z0-9.-]+$/i.test(value) ? value.toLowerCase() : undefined;
};

/** The request as main accepts it from the page's world; null for anything of another shape. */
export function readKeyOptions(raw: unknown): KeyOptions | null {
  if (!isRecord(raw)) return null;
  const challenge = bytes(raw['challenge'], LIMITS.challenge.min, LIMITS.challenge.max);
  const timeout = timeoutOf(raw['timeout']);
  const uv = verification(raw['uv']);
  if (!challenge || timeout === undefined || !uv) return null;
  if (raw['kind'] === 'get') {
    const rpId = rpIdOf(raw['rpId']);
    const allow = credentialList(raw['allow']);
    if (rpId === undefined || !allow) return null;
    return { kind: 'get', challenge, rpId, allow, uv, timeout };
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
  const rpName = text(rp['name'], LIMITS.name);
  const userId = bytes(user['id'], LIMITS.userId.min, LIMITS.userId.max);
  const userName = text(user['name'], LIMITS.name);
  const displayName = text(user['displayName'], LIMITS.name);
  if (rpId === undefined || rpName === null || !userId || userName === null || displayName === null) return null;
  if (!Array.isArray(algs) || algs.length === 0 || algs.length > LIMITS.algs || !algs.every((a) => Number.isInteger(a) && Math.abs(a as number) < 2 ** 31)) return null;
  if (attestation !== 'none' && attestation !== 'indirect' && attestation !== 'direct' && attestation !== 'enterprise') return null;
  if (typeof raw['credProps'] !== 'boolean') return null;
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
    credProps: raw['credProps'],
    timeout,
  };
}
