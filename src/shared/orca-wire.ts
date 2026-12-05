// The wire of Orca (Stably AI's desktop app): the names of its chats in Mozel, and the envelope every
// mutation of an agent session carries, as both of Orca's own peers compute it (its
// `agent-session-mutation-envelope.ts`; recorded against Orca 1.4.271 in tests/fixtures/orca/). Pure:
// nothing here opens a socket (main/orca/ does).

import { createHash, randomUUID } from 'node:crypto';
import { conversationIdOf, hostOfConversation } from './agent-hosts.ts';

export const ORCA_PRESET = 'orca';

/** A chat of Orca's (an agent session, a UUID) as Mozel's conversation, and back. */
export const orcaThreadId = (sessionId: string): string => conversationIdOf('orca', sessionId);
export function orcaSessionIdOf(threadId: string): string | null {
  const named = hostOfConversation(threadId);
  return named?.hostId === 'orca' ? named.own : null;
}

/** Orca's operation ids: a 13-digit millisecond time, a dash, 32 hex characters (its `agent-session-host-authority.ts`). */
export const OPERATION_ID = /^\d{13}-[0-9a-f]{32}$/;
export const operationId = (now = Date.now()): string => `${String(now).padStart(13, '0')}-${randomUUID().replace(/-/g, '')}`;

/** JSON with its keys sorted at every depth and `undefined` left out: what both peers hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The sha256 of the canonical `{method, sessionId, fields}`: Orca refuses a mutation whose fields do not match it. */
export const payloadFingerprint = (method: string, sessionId: string, fields: Record<string, unknown>): string => createHash('sha256').update(canonicalJson({ method, sessionId, fields })).digest('hex');

export interface OrcaEnvelope {
  sessionId: string;
  clientOperationId: string;
  /** The session's fence as the last history page said it (null before one was read): a stale one is refused in words. */
  expectedRuntimeFence: number | null;
  payloadFingerprint: string;
}

/**
 * The envelope of one mutation. `fingerprintMethod` is the name Orca hashes under, which is the RPC's name except for the
 * two answers: `agentSession.respondToApproval` hashes as `agentSession.respondTo:approval`, `respondToQuestion` as
 * `agentSession.respondTo:question` (accepted by Orca 1.4.271).
 */
export function envelope(fingerprintMethod: string, sessionId: string, fields: Record<string, unknown>, fence: number | null, now = Date.now()): OrcaEnvelope {
  return { sessionId, clientOperationId: operationId(now), expectedRuntimeFence: fence, payloadFingerprint: payloadFingerprint(fingerprintMethod, sessionId, fields) };
}

/** What says who sent a message and how it came, which Orca leaves out of a body's fingerprint (its `Ni` before `Pi`). */
const NOT_FINGERPRINTED = new Set(['from', 'typedBy', 'origin', 'asker', 'connectorConversation', 'leaveEligible', 'connectorDelivery', 'connectorClaim', 'carriedCards', 'carriedAskers', 'memorySource', 'triggeredBy', 'automationRun']);

/**
 * The fingerprint of a queued message's body, as Orca 1.4.284 keeps it and asks it back with a change
 * (`expectedBodyFingerprint`): the send's own fingerprint over the body without who sent it.
 */
export function queuedBodyFingerprint(sessionId: string, body: Record<string, unknown>): string {
  return payloadFingerprint('agentSession.send', sessionId, { body: Object.fromEntries(Object.entries(body).filter(([key]) => !NOT_FINGERPRINTED.has(key))) });
}

export const FINGERPRINT_METHOD: Readonly<Record<string, string>> = {
  'agentSession.respondToApproval': 'agentSession.respondTo:approval',
  'agentSession.respondToQuestion': 'agentSession.respondTo:question',
};

/** A cursor into a session's journal: its epoch (a UUID; a new one means the journal was rebuilt) and a sequence in it. */
export interface OrcaCursor {
  epoch: string;
  sequence: number;
}

/**
 * Orca's permission modes of a chat (`AGENT_CHAT_PERMISSION_MODES`: ask, accept-edits, auto, full-access; its default for a
 * new chat is full access), and Mozel's access levels (shared/agent.ts) they stand for. `ask` asks for every tool.
 */
export const ORCA_PERMISSION_OF_ACCESS: Readonly<Record<'supervised' | 'accept-edits' | 'auto' | 'full', string>> = { supervised: 'ask', 'accept-edits': 'accept-edits', auto: 'auto', full: 'full-access' };
export const ACCESS_OF_ORCA_PERMISSION: Readonly<Record<string, 'supervised' | 'accept-edits' | 'auto' | 'full'>> = { ask: 'supervised', default: 'supervised', 'accept-edits': 'accept-edits', auto: 'auto', 'full-access': 'full', own: 'full' };

// ----- the access link -----------------------------------------------------------------------------------

/** What Orca's access link holds (its pairing offer, version 2): where its socket listens, the device's token, its key. */
export interface OrcaAccessLink {
  /** `ws://127.0.0.1:<port>`: a link that names any other address is refused. */
  endpoint: string;
  deviceToken: string;
  /** Orca's X25519 public key, standard base64 with padding (pinned: a host with another key is not this Orca). */
  publicKeyB64: string;
  pairedDeviceId: string | null;
  scope: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** What the user pasted into Orca's pairing field, read: the access link, or in words what was pasted and what to copy instead. */
export type AccessPaste = { ok: true; link: OrcaAccessLink } | { ok: false; why: string };

const COPY_ACCESS_LINK = 'In Orca, under Share this computer, choose This computer, press Create link, then press the copy button beside Access link';
const NOT_AN_ACCESS_LINK = `That is not an access link of Orca’s. ${COPY_ACCESS_LINK}`;

/**
 * Reads what the user copied from Orca (1.4.274: Settings › Remote Orca Servers › Share this computer, "This computer",
 * Create link, the Access link: `orca://pair?code=<base64url of the offer>`, also `orca://pair#<code>` or the bare code).
 * Only a link whose endpoint is this machine's loopback is taken: a link made for another device widens Orca's listener
 * to the network, and Mozel never follows one. Refused, it says why in words.
 */
export function readAccessPaste(text: string): AccessPaste {
  const trimmed = text.trim().replace(/^[<"'“‘]+|[>"'”’]+$/g, '');
  if (trimmed === '') return { ok: false, why: `Paste the access link from Orca. ${COPY_ACCESS_LINK}` };
  if (/^t3code(-[a-z]+)?:|\/pair[?#].*token=/i.test(trimmed)) return { ok: false, why: 'That is a pairing link of T3 Code’s: paste it into T3 Code’s block above' };
  if (/^https?:\/\//i.test(trimmed)) return { ok: false, why: `That is a web address (Orca’s Browser link, perhaps), not the Access link, which begins with orca://pair. ${COPY_ACCESS_LINK}` };
  let code = trimmed;
  if (/^orca:\/\/pair/i.test(trimmed)) {
    const query = /[?&]code=([^&#\s]+)/.exec(trimmed)?.[1];
    const hash = /#([^?&\s]+)$/.exec(trimmed)?.[1];
    code = query ?? hash ?? '';
    if (code === '') return { ok: false, why: `That Orca link holds no code (it was cut short?). ${COPY_ACCESS_LINK}` };
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return { ok: false, why: NOT_AN_ACCESS_LINK };
  if (code.length > 131_072 || !/^[A-Za-z0-9_+/=-]+$/.test(code)) return { ok: false, why: NOT_AN_ACCESS_LINK };
  let offer: Record<string, unknown>;
  try {
    const normalized = code.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    offer = JSON.parse(Buffer.from(normalized + '='.repeat((4 - (normalized.length % 4)) % 4), 'base64').toString('utf8')) as Record<string, unknown>;
  } catch {
    return { ok: false, why: `${NOT_AN_ACCESS_LINK} (what was pasted does not read as one; it may be cut short)` };
  }
  if (!offer || typeof offer !== 'object') return { ok: false, why: NOT_AN_ACCESS_LINK };
  if (offer['v'] !== 2) return { ok: false, why: `That access link is of another version than Mozel reads (${typeof offer['v'] === 'number' ? offer['v'] : 'none'}; Mozel reads 2). Update Orca, then make a new link` };
  const endpoint = typeof offer['endpoint'] === 'string' ? offer['endpoint'] : '';
  const deviceToken = typeof offer['deviceToken'] === 'string' ? offer['deviceToken'] : '';
  const publicKeyB64 = typeof offer['publicKeyB64'] === 'string' ? offer['publicKeyB64'] : '';
  if (!/^[0-9a-f]{48,128}$/.test(deviceToken) || !/^[A-Za-z0-9+/]{43}=$/.test(publicKeyB64)) return { ok: false, why: `${NOT_AN_ACCESS_LINK} (its token or key is not whole)` };
  let url: URL | null;
  try {
    url = new URL(endpoint);
  } catch {
    url = null;
  }
  const local = url !== null && url.protocol === 'ws:' && LOOPBACK_HOSTS.has(url.hostname) && url.pathname === '/' && url.search === '' && url.port !== '';
  if (offer['relay'] !== undefined || !local) {
    const where = url ? url.host : 'another address';
    return { ok: false, why: `That link was made for another device (it names ${where}), and Orca opened itself to the network for it. Make a new one for this computer: ${COPY_ACCESS_LINK.replace(/^In Orca, /, 'in Orca, ')}. Revoke the old one in Orca under Active links` };
  }
  const scope = typeof offer['scope'] === 'string' ? offer['scope'] : 'runtime';
  if (scope !== 'runtime') return { ok: false, why: `That link is for ${scope}, not for chats and projects. ${COPY_ACCESS_LINK}` };
  return { ok: true, link: { endpoint: `ws://127.0.0.1:${url!.port}`, deviceToken, publicKeyB64, pairedDeviceId: typeof offer['pairedDeviceId'] === 'string' ? offer['pairedDeviceId'] : null, scope } };
}

/** The access link the user copied from Orca, or null (`readAccessPaste` says why). */
export function readAccessLink(text: string): OrcaAccessLink | null {
  const paste = readAccessPaste(text);
  return paste.ok ? paste.link : null;
}

/**
 * What Mozel says it can read, in the first sealed frame (Orca's `clientCapabilities`): the structured chats and their
 * turn items as Orca's own clients get them, and `agent.launch.v2` (without it the real Orca 1.4.274 refuses `agent.launch`
 * as unsupported). Never `transport.compressed-frames.v1` (Mozel inflates nothing) and never
 * `caller.orca-cli.v1` (which would stamp Mozel's messages as an agent's; a paired device's are `typedBy: device`).
 */
export const ORCA_CLIENT_CAPABILITIES: readonly string[] = ['agent-session.structured.v1', 'agent-session.structured.claude.v1', 'agent-session.turn-item.v1', 'agent.launch.v2'];

/** The runtime protocol Orca 1.4.271 speaks (`status.get` → `runtimeProtocolVersion`); a newer one is said in Settings. */
export const ORCA_PROTOCOL = 3;

/** The words of a refusal of Orca's (`{code, message, details}`), for the toast. */
export function refusalWords(refusal: unknown): string {
  const r = refusal && typeof refusal === 'object' ? (refusal as Record<string, unknown>) : {};
  const details = r['details'] && typeof r['details'] === 'object' ? (r['details'] as Record<string, unknown>) : {};
  const reason = typeof details['reason'] === 'string' ? details['reason'] : '';
  const message = typeof r['message'] === 'string' ? r['message'] : typeof r['code'] === 'string' ? r['code'] : 'Orca refused it';
  return reason ? `${message} (${reason})` : message;
}
