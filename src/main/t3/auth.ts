// Mozel's credential for T3 Code's server (docs/decisions/0014-t3-code.md, docs/SECURITY.md "The link to T3 Code").
//
// The user copies a pairing link from T3 Code once (Settings › Sharing & access › Authorized clients, or `t3 pair`); Mozel
// exchanges its one-time token at the server's `/oauth/token` for an access token bound to a key of Mozel's own (DPoP,
// RFC 9449, ES256): a one-hour token on a session that renews for 30 days at each use, as T3's own devices pair. The key
// and the token are sealed together with Electron's safeStorage in the profile (`t3-link.json`); nothing of them is
// logged, sent anywhere but to the server on 127.0.0.1 that issued them, or given to a page.
//
// A token issued by T3's own CLI (`t3 auth session issue`, a plain bearer token) is taken too: the tests use it, and a
// user who has the CLI may.

import { createHash, generateKeyPairSync, randomUUID, sign, createPrivateKey } from 'node:crypto';
import { readJsonFile, writeJsonFileAtomic } from '../store.ts';
import { T3_SCOPES } from '../../shared/t3-wire.ts';

import type { Sealer } from '../host-kit/sealed-store.ts';
// Every host's, from the host kit (docs/decisions/0016-host-kit.md); re-exported here.

export interface T3Credential {
  /** The server it was issued by (an origin on this machine). */
  origin: string;
  kind: 'dpop' | 'bearer';
  token: string;
  /** When the token itself ends (epoch ms); a DPoP token is renewed after that, a bearer one cannot be. */
  expiresAt: number;
  /** The private key a DPoP token is bound to (a JWK of P-256); absent for a bearer token. */
  key?: JsonWebKey;
  scope: string;
  /** Which T3 environment issued it (its descriptor's id): another T3 on the same port is not this one. */
  environmentId?: string;
}

const b64u = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** A DPoP proof for one request (RFC 9449, section 4.2): the method, the address without query, and the token's hash. */
export function dpopProof(key: JsonWebKey, method: string, url: string, token: string | null, now = Date.now()): string {
  // The public half only: never `d`.
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: key.kty, crv: key.crv, x: key.x, y: key.y } };
  const at = new URL(url);
  at.search = '';
  at.hash = '';
  const payload: Record<string, unknown> = { htm: method.toUpperCase(), htu: at.toString(), jti: randomUUID(), iat: Math.floor(now / 1000) };
  if (token) payload['ath'] = b64u(createHash('sha256').update(token).digest());
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64u(signature)}`;
}

export function newKey(): JsonWebKey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ format: 'jwk' });
}

const GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS = 'urn:ietf:params:oauth:token-type:access_token';
const BOOTSTRAP = 'urn:t3:params:oauth:token-type:environment-bootstrap';
/** What Mozel asks for (shared/t3-wire.ts, `T3_SCOPE_LIST`): the threads, acting in them, Git through T3, usage; nothing of the files, the terminal or access. */
export { T3_SCOPES };

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer>; headers?: { get(name: string): string | null } }>;

export class T3AuthError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function tokenCall(fetch: Fetch, origin: string, form: Record<string, string>, proof: string | null): Promise<{ token: string; kind: 'dpop' | 'bearer'; expiresAt: number; scope: string }> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (proof) headers['dpop'] = proof;
  const answer = await fetch(`${origin}/oauth/token`, { method: 'POST', headers, body: new URLSearchParams(form).toString() });
  if (!answer.ok) {
    // The server's own words for why (its error code), never the token.
    const said = await answer.text().catch(() => '');
    const code = /"(?:error|code|reason)"\s*:\s*"([a-z_]+)"/.exec(said)?.[1] ?? '';
    throw new T3AuthError(code === 'invalid_credential' || answer.status === 401 ? 'T3 Code did not take the link: it was used already or has expired. Make a new one in T3 Code' : `T3 Code refused it (${answer.status}${code ? ` ${code}` : ''})`, answer.status);
  }
  const body = (await answer.json()) as Record<string, unknown>;
  const token = typeof body['access_token'] === 'string' ? body['access_token'] : '';
  if (token === '') throw new T3AuthError('T3 Code gave no token', 500);
  const seconds = typeof body['expires_in'] === 'number' ? body['expires_in'] : 3600;
  return { token, kind: body['token_type'] === 'DPoP' ? 'dpop' : 'bearer', expiresAt: Date.now() + seconds * 1000, scope: typeof body['scope'] === 'string' ? body['scope'] : '' };
}

/** Exchanges a pairing link's one-time token for Mozel's own credential, bound to a new key. */
export async function pair(fetch: Fetch, origin: string, pairingToken: string, label: string): Promise<T3Credential> {
  const key = newKey();
  const proof = dpopProof(key, 'POST', `${origin}/oauth/token`, null);
  const made = await tokenCall(fetch, origin, { grant_type: GRANT, subject_token: pairingToken, subject_token_type: BOOTSTRAP, requested_token_type: ACCESS, scope: T3_SCOPES, client_label: label, client_device_type: 'desktop', client_os: process.platform === 'darwin' ? 'macOS' : process.platform }, proof).catch((error: unknown) => {
    // A pairing code works once and expires (its expiry is shown beside it in T3): say so, and where a new one is.
    if (error instanceof T3AuthError && error.status === 401) throw new T3AuthError('T3 Code did not take that code: each one works once, and it expires. Make a new one in T3 Code (or press Pair with T3 Code) and try again', 401);
    throw error;
  });
  return { origin, kind: made.kind, token: made.token, expiresAt: made.expiresAt, scope: made.scope, ...(made.kind === 'dpop' ? { key } : {}) };
}

/** Renews a DPoP token (also one that has expired, while its session lives): the same session, a fresh token. */
export async function renew(fetch: Fetch, credential: T3Credential): Promise<T3Credential> {
  if (credential.kind !== 'dpop' || !credential.key) throw new T3AuthError('This token cannot be renewed: pair Mozel with T3 Code again', 401);
  const proof = dpopProof(credential.key, 'POST', `${credential.origin}/oauth/token`, null);
  const made = await tokenCall(fetch, credential.origin, { grant_type: GRANT, subject_token: credential.token, subject_token_type: ACCESS, requested_token_type: ACCESS }, proof);
  return { ...credential, token: made.token, expiresAt: made.expiresAt, scope: made.scope || credential.scope };
}

/** A ticket for one socket (`/api/auth/websocket-ticket/rpc`), and the address the socket opens with it. */
export async function socketAddress(fetch: Fetch, credential: T3Credential, wsOrigin: string, protocol: number, client: { surface: string; version: string }): Promise<string> {
  const ticketUrl = `${credential.origin}/api/auth/websocket-ticket/rpc`;
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (credential.kind === 'dpop' && credential.key) {
    headers['authorization'] = `DPoP ${credential.token}`;
    headers['dpop'] = dpopProof(credential.key, 'POST', ticketUrl, credential.token);
  } else headers['authorization'] = `Bearer ${credential.token}`;
  const answer = await fetch(ticketUrl, { method: 'POST', headers, body: '{}' });
  if (!answer.ok) throw new T3AuthError(answer.status === 401 || answer.status === 403 ? 'T3 Code no longer knows Mozel' : `T3 Code refused a ticket (${answer.status})`, answer.status);
  const body = (await answer.json()) as Record<string, unknown>;
  const ticket = typeof body['ticket'] === 'string' ? body['ticket'] : '';
  if (ticket === '') throw new T3AuthError('T3 Code gave no ticket', 500);
  const url = new URL(`${wsOrigin}/ws`);
  url.searchParams.set('orchestrationProtocol', String(protocol));
  url.searchParams.set('wsTicket', ticket);
  if (credential.kind === 'dpop' && credential.key) url.searchParams.set('dpop', dpopProof(credential.key, 'GET', `${wsOrigin.replace(/^ws/, 'http')}/ws`, ticket));
  url.searchParams.set('clientSurface', client.surface);
  url.searchParams.set('clientAppVersion', client.version);
  return url.toString();
}

/** The credential as it is kept: sealed whole, in a file of the profile (0600, as every store file). */
export class CredentialStore {
  private readonly file: string;
  private readonly sealer: Sealer;
  private cached: T3Credential | null | undefined = undefined;

  constructor(file: string, sealer: Sealer) {
    this.file = file;
    this.sealer = sealer;
  }

  /** Whether one is kept, without opening it (no Keychain is asked). */
  async has(): Promise<boolean> {
    if (this.cached !== undefined) return this.cached !== null;
    const raw = await readJsonFile(this.file);
    return Boolean(raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>)['sealed'] === 'string');
  }

  async read(): Promise<T3Credential | null> {
    if (this.cached !== undefined) return this.cached;
    const raw = await readJsonFile(this.file);
    const sealed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['sealed'] : null;
    if (typeof sealed !== 'string' || !this.sealer.available()) return (this.cached = null);
    try {
      const value = JSON.parse(this.sealer.open(sealed)) as Partial<T3Credential>;
      if (typeof value.origin !== 'string' || typeof value.token !== 'string' || (value.kind !== 'dpop' && value.kind !== 'bearer')) return (this.cached = null);
      this.cached = { origin: value.origin, kind: value.kind, token: value.token, expiresAt: Number(value.expiresAt) || 0, scope: typeof value.scope === 'string' ? value.scope : '', ...(value.key ? { key: value.key } : {}), ...(typeof value.environmentId === 'string' ? { environmentId: value.environmentId } : {}) };
      return this.cached;
    } catch {
      return (this.cached = null);
    }
  }

  async write(credential: T3Credential | null): Promise<void> {
    this.cached = credential;
    if (credential === null) {
      await writeJsonFileAtomic(this.file, { version: 1 });
      return;
    }
    if (!this.sealer.available()) throw new Error('This Mac cannot seal the link to T3 Code (no Keychain): Mozel keeps no unsealed token');
    await writeJsonFileAtomic(this.file, { version: 1, sealed: this.sealer.seal(JSON.stringify(credential)) });
  }
}
