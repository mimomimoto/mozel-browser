// The wire of T3 Code's server as Mozel speaks it (docs/decisions/0014-t3-code.md), without I/O: the frames of its
// WebSocket (Effect RPC as JSON text), the names Mozel gives T3's things, and a pairing link read from what the user
// pasted. What is here was taken from recorded traffic (tests/fixtures/t3/) and from T3 Code 0.1.11's source, read only.

import { conversationIdOf, ownIdOf } from './agent-hosts.ts';

/** The orchestration protocol Mozel speaks; T3's server answers 426 to any other at the socket's door. */
export const T3_PROTOCOL = 2;

/** A frame Mozel sends. `Ack` follows every `Chunk` of a stream; `Pong` answers a `Ping`; `Interrupt` ends a stream. */
export type T3Out =
  | { _tag: 'Request'; id: number; tag: string; payload: unknown; traceId: string; spanId: string; sampled: false; headers: [] }
  | { _tag: 'Ack'; requestId: number }
  | { _tag: 'Interrupt'; requestId: number }
  | { _tag: 'Ping' }
  | { _tag: 'Pong' };

/** What the server ended a request with. A failure's cause is kept as it came (Effect's Cause, as JSON). */
export type T3Exit = { ok: true; value: unknown } | { ok: false; error: string; cause: unknown };

/** A frame the server sends, as Mozel reads it. */
export type T3In =
  | { kind: 'chunk'; requestId: number; values: unknown[] }
  | { kind: 'exit'; requestId: number; exit: T3Exit }
  | { kind: 'ping' }
  | { kind: 'pong' }
  | { kind: 'defect'; text: string }
  | { kind: 'other'; tag: string };

const hex = (bytes: number): string => {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return [...out].map((b) => b.toString(16).padStart(2, '0')).join('');
};

export function requestFrame(id: number, tag: string, payload: unknown): T3Out {
  return { _tag: 'Request', id, tag, payload, traceId: hex(16), spanId: hex(8), sampled: false, headers: [] };
}

/** The words of a failure, from Effect's Cause as JSON (`Fail` with an error that has a message or a tag). */
export function causeWords(cause: unknown): string {
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number): string | null => {
    if (depth > 8 || node === null || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    const record = node as Record<string, unknown>;
    for (const key of ['message', 'reason', 'detail']) if (typeof record[key] === 'string' && record[key] !== '') return record[key];
    for (const key of ['error', 'defect', 'failure', 'cause', 'left', 'right']) {
      const found = walk(record[key], depth + 1);
      if (found) return found;
    }
    if (Array.isArray(node)) for (const item of node) {
      const found = walk(item, depth + 1);
      if (found) return found;
    }
    if (typeof record['_tag'] === 'string' && record['_tag'] !== 'Fail' && record['_tag'] !== 'Die' && record['_tag'] !== 'Failure') return record['_tag'];
    return null;
  };
  return walk(cause, 0) ?? 'T3 Code refused it';
}

function readOne(frame: unknown): T3In {
  if (!frame || typeof frame !== 'object') return { kind: 'other', tag: typeof frame };
  const record = frame as Record<string, unknown>;
  const tag = typeof record['_tag'] === 'string' ? record['_tag'] : '';
  const requestId = Number(record['requestId']);
  if (tag === 'Chunk' && Number.isFinite(requestId)) return { kind: 'chunk', requestId, values: Array.isArray(record['values']) ? record['values'] : [] };
  if (tag === 'Exit' && Number.isFinite(requestId)) {
    const exit = record['exit'] && typeof record['exit'] === 'object' ? (record['exit'] as Record<string, unknown>) : {};
    if (exit['_tag'] === 'Success') return { kind: 'exit', requestId, exit: { ok: true, value: exit['value'] } };
    return { kind: 'exit', requestId, exit: { ok: false, error: causeWords(exit['cause']), cause: exit['cause'] ?? null } };
  }
  if (tag === 'Ping') return { kind: 'ping' };
  if (tag === 'Pong') return { kind: 'pong' };
  if (tag === 'Defect') return { kind: 'defect', text: causeWords(record['defect']) };
  return { kind: 'other', tag };
}

/**
 * The frames in a text message of the socket. One message holds one frame or an array of them; a message that is not
 * whole JSON yet is kept (`rest`) and read with the next one, as the first client of T3's server did (the server sends
 * whole frames unless the client asks for parts, which Mozel does not).
 */
export function readFrames(rest: string, text: string): { frames: T3In[]; rest: string } {
  const all = rest + text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(all);
  } catch {
    // A runaway that never closes would grow for ever: past 64 MB it is dropped.
    return { frames: [], rest: all.length > 64 * 1024 * 1024 ? '' : all };
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return { frames: list.map(readOne), rest: '' };
}

// ----- names ---------------------------------------------------------------------------------------

/**
 * A conversation of Mozel's that is a thread of T3 Code's: `t3-` and T3's own id, where a character Mozel's ids do not
 * take is written `_` and its two hex digits (UTF-8 bytes; `_` itself is `_5f`). Reversible, and a UUID, what T3's own
 * clients make, stays as it is (so rows already kept under a UUID keep their ids). Threads made through T3's command line
 * or its MCP server are named `mcp:<uuid>` (T3 0.1.11): Mozel calls such a one `t3-mcp_3a<uuid>`.
 */
export const T3_THREAD_PREFIX = 't3-';
export const T3_PRESET = 't3';

/**
 * The scopes Mozel asks T3 for (docs/decisions/0015-engine-to-t3.md, "The scopes the link asks for"), each with what it
 * is for in Settings' words. Never `settings:write`, `providers:manage` or `filesystem:*`. T3 never widens a grant: a
 * credential paired before a scope was added lacks it until the user pairs again.
 */
export const T3_SCOPE_LIST: ReadonlyArray<{ scope: string; name: string; says: string }> = [
  { scope: 'orchestration:read', name: 'Read threads', says: 'The projects and threads, what was said, diffs, search, scheduled tasks, issue and pull request lists' },
  { scope: 'orchestration:operate', name: 'Act in threads', says: 'Messages, answers, modes, launches, settle and archive, scheduled tasks, projects' },
  { scope: 'source-control:write', name: 'Git through T3 Code', says: 'Closing and commenting issues, pull request actions, removing a worktree, commit and push through T3 Code' },
  { scope: 'diagnostics:read', name: 'Usage', says: 'The plans’ usage as T3 Code reads it, for the dashboard' },
];
export const T3_SCOPES = T3_SCOPE_LIST.map((one) => one.scope).join(' ');
/** The scopes a credential's `scope` string names. */
export const scopesOf = (scope: string): string[] => scope.split(/\s+/).filter((one) => one !== '');
/** The asked scopes a grant lacks (empty when it covers them all). */
export const scopesLacking = (granted: ReadonlyArray<string>): string[] => T3_SCOPE_LIST.map((one) => one.scope).filter((scope) => !granted.includes(scope));
// The writing rule is every host's (shared/agent-hosts.ts); T3's prefix and these names stay as the link was built with.
export const isT3Thread = (threadId: string): boolean => threadId.startsWith(T3_THREAD_PREFIX) && t3ThreadIdOf(threadId) !== null;
export const mozelThreadId = (t3ThreadId: string): string => conversationIdOf('t3', t3ThreadId);
export function t3ThreadIdOf(threadId: string): string | null {
  if (!threadId.startsWith(T3_THREAD_PREFIX)) return null;
  return ownIdOf(threadId.slice(T3_THREAD_PREFIX.length));
}

// Every host's, in the host kit (docs/decisions/0016-host-kit.md); re-exported here.
export { fitsMozelId, shortId } from './host-kit/ids.ts';

// ----- pairing -----------------------------------------------------------------------------------

/** What a pairing link of T3 Code's holds: where the server is, and the one-time token. */
export interface PairingLink {
  origin: string;
  token: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** A one-time pairing code of T3's: T3 Code 0.1.11 makes them 12 letters and digits (seen from `t3 auth pairing create`). */
export const PAIRING_CODE = /^[A-Za-z0-9._~-]{8,512}$/;

/**
 * What the user pasted into T3 Code's pairing field, read: the one-time code, and the loopback address the link named
 * (null for a bare code, or a link that names this Mac by a network address; Mozel then talks to the address in T3's own
 * runtime record). Refused, it says in words what was pasted and what to copy instead.
 */
export type PairingPaste = { ok: true; token: string; origin: string | null; from: 'link' | 'code' } | { ok: false; why: string };

const COPY_CODE = 'In T3 Code, press Copy code (behind Share, it is Copy code only) and paste that';
const isLoopback = (hostname: string): boolean => LOOPBACK.has(hostname) || LOOPBACK.has(`[${hostname}]`);

/**
 * Reads whatever T3 Code lets the user copy from Settings › Sharing & access › Authorized clients (T3 Code 0.1.11,
 * `AuthorizedClientsSettings.tsx`): **Copy code** or **Copy code only** (the bare code), **Copy link** (`http(s)://<address>/pair#token=…`,
 * where the address is 127.0.0.1, or this Mac's network address when T3 shares itself on the network), the hosted app's
 * link (`https://<app>/pair?host=<address>#token=…`), and the app link `t3code://pair?pairingUrl=…`. Only the code is
 * used, and only with the T3 server on this Mac: a link that names another machine is refused, since its code belongs to
 * that machine. `thisMac` holds the names and addresses this Mac answers to
 * (loopback alone when not given).
 */
export function readPairingPaste(text: string, thisMac: ReadonlySet<string> = LOOPBACK): PairingPaste {
  const value = text.trim().replace(/^[<"'“‘]+|[>"'”’]+$/g, '');
  if (value.length === 0) return { ok: false, why: `Paste the pairing code or link from T3 Code. ${COPY_CODE}` };
  if (value.length > 4096) return { ok: false, why: `That is far longer than a pairing code of T3 Code. ${COPY_CODE}` };
  // A bare code (Copy code, Copy code only): no scheme, no slash, no space.
  if (!/[:/\s]/.test(value)) {
    const code = value.replace(/^token=/, '');
    if (PAIRING_CODE.test(code)) return { ok: true, token: code, origin: null, from: 'code' };
    return { ok: false, why: `That is not a pairing code of T3 Code (it is ${code.length < 8 ? 'too short' : 'not letters and digits'}). ${COPY_CODE}` };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, why: `That is neither a pairing code nor a link of T3 Code. ${COPY_CODE}` };
  }
  if (/^t3code(-[a-z]+)?:$/.test(url.protocol)) {
    const inner = url.host === 'pair' ? url.searchParams.get('pairingUrl') : null;
    if (!inner || /^t3code/.test(inner)) return { ok: false, why: `That link of T3 Code’s holds no pairing code. ${COPY_CODE}` };
    return readPairingPaste(inner, thisMac);
  }
  if (url.protocol === 'orca:') return { ok: false, why: 'That is an access link of Orca’s: paste it into Orca’s block below' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, why: `That is not a link of T3 Code’s (it begins with ${url.protocol}//). ${COPY_CODE}` };
  if (url.pathname !== '/pair') return { ok: false, why: `That is an address, not a pairing link of T3 Code (those end in /pair#token=…). ${COPY_CODE}` };
  const token = (new URLSearchParams(url.hash.replace(/^#/, '')).get('token') ?? url.searchParams.get('token') ?? '').trim();
  if (token === '') return { ok: false, why: `That link holds no pairing code. ${COPY_CODE}` };
  if (!PAIRING_CODE.test(token)) return { ok: false, why: `The code in that link is not one of T3 Code’s (it is ${token.length < 8 ? 'too short' : 'not letters and digits'}). ${COPY_CODE}` };
  // The hosted app's link names the server in `host`; T3's own link names it as its address.
  const hosted = url.searchParams.get('host');
  let server: URL = url;
  if (hosted !== null) {
    try {
      server = new URL(hosted);
    } catch {
      return { ok: false, why: `That hosted link names no server. ${COPY_CODE}` };
    }
  }
  const hostname = server.hostname.toLowerCase();
  if (isLoopback(hostname)) return { ok: true, token, origin: hosted === null ? url.origin : server.origin, from: 'link' };
  if (thisMac.has(hostname) || thisMac.has(hostname.replace(/^\[|\]$/g, ''))) return { ok: true, token, origin: null, from: 'link' };
  return { ok: false, why: `That link is for T3 Code at ${server.host}, not on this Mac: Mozel pairs only with T3 Code on this Mac. ${COPY_CODE}` };
}

/**
 * A pairing link the user copied from T3 Code: `http://127.0.0.1:3773/pair#token=…`, or the app link `t3code://pair?pairingUrl=…`
 * that holds one. Only a link to this machine's loopback is taken. Null when the text is not such a link (a bare code
 * included: `readPairingPaste` reads those).
 */
export function readPairingLink(text: string): PairingLink | null {
  const paste = readPairingPaste(text);
  return paste.ok && paste.from === 'link' && paste.origin ? { origin: paste.origin, token: paste.token } : null;
}

/** Where a T3 server listens, as its own record says (`<home>/userdata/server-runtime.json`). */
export interface T3Runtime {
  origin: string;
  port: number;
  pid: number | null;
}

/** The server's record of itself, read like anything from disk: only a server on this machine is taken. */
export function readRuntime(raw: unknown): T3Runtime | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const port = Number(record['port']);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const pid = Number.isInteger(record['pid']) ? (record['pid'] as number) : null;
  // The origin it names, when it names one on this machine; else this machine at its port.
  let origin = `http://127.0.0.1:${port}`;
  if (typeof record['origin'] === 'string') {
    try {
      const url = new URL(record['origin']);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK.has(url.hostname)) origin = url.origin;
    } catch {
      /* the default stands */
    }
  }
  return { origin, port, pid };
}
