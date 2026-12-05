// What Mozel and its keeper say to each other (docs/decisions/0012-agent-keeper.md, section 2): the frames on the
// socket, the shape of every message each way, the handshake that proves both sides hold the key, and where the
// socket lies. Pure but for node:crypto: unit-tested (tests/keeper-wire.test.ts), used by main/agent/keeper-client.ts
// and src/keeper/.
//
// A frame is a 4-byte big-endian length and that many bytes of UTF-8 JSON, one object with a type `t`. A longer
// length than FRAME_MAX closes the connection before anything is read into memory; so does a length of 0, bytes that
// are not JSON, JSON that is not an object, an unknown type and a field of the wrong kind (`toKeeper`, `fromKeeper`).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type { DriverLaunch } from '../main/agent/driver.ts';
import { DIFF_MAX, OUTPUT_MAX, TEXT_MAX, type AgentAnswer, type AgentCatalog, type AgentEvent, type AgentRequest } from './agent.ts';

export const KEEPER_PROTOCOL = 2;
/** The protocols this Mozel speaks with a keeper: its own and the one before. */
export const MOZEL_PROTOCOLS: readonly number[] = [2, 1];
/**
 * The first protocol whose keeper takes `run.askUsage` and asks a program for the plan's usage only when Mozel says so
 * A keeper of 1 closes its connection on a type it does not know, and asks by itself.
 */
export const USAGE_ASK_PROTOCOL = 2;
export const FRAME_MAX = 4 * 1024 * 1024;
/** Electron 45's Node refuses a socket path longer than 104 bytes; Mozel keeps to 100 (the limit moves with libuv). */
export const SOCKET_PATH_MAX = 100;
export const KEY_BYTES = 32;
export const NONCE_BYTES = 32;
/** A connection that has not proved the key this long after it opened is closed. */
export const AUTH_TIMEOUT_MS = 2_000;
/** What a message's `req` may be. */
const REQ_MAX = 2 ** 31;

export class WireError extends Error {
  readonly code: 'too-large' | 'empty' | 'not-json' | 'not-object' | 'bad-message';
  constructor(code: WireError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** One message as a frame. A message larger than FRAME_MAX is never sent. */
export function encodeFrame(message: ToKeeper | FromKeeper): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  if (body.length === 0 || body.length > FRAME_MAX) throw new WireError('too-large', `A message of ${body.length} bytes is not sent`);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Bytes in, whole frames out, whatever the chunks are. Throws a WireError for anything the connection must close on;
 * after that it takes nothing more. Holds at most one frame's bytes.
 */
export class FrameReader {
  private chunks: Buffer[] = [];
  private size = 0;
  private broken = false;

  push(chunk: Buffer): unknown[] {
    if (this.broken) throw new WireError('bad-message', 'The connection is closed');
    this.chunks.push(chunk);
    this.size += chunk.length;
    const out: unknown[] = [];
    for (;;) {
      if (this.size < 4) return out;
      const head = this.peek(4);
      const length = head.readUInt32BE(0);
      if (length === 0) return this.fail('empty', 'A frame of no bytes');
      // Before its body is read: a length past the most is the end of the connection, not a buffer to fill.
      if (length > FRAME_MAX) return this.fail('too-large', `A frame of ${length} bytes`);
      if (this.size < 4 + length) return out;
      const whole = this.take(4 + length);
      let text: string;
      try {
        text = utf8.decode(whole.subarray(4));
      } catch {
        return this.fail('not-json', 'A frame that is not UTF-8');
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return this.fail('not-json', 'A frame that is not JSON');
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return this.fail('not-object', 'A frame that is not an object');
      out.push(value);
    }
  }

  private fail(code: WireError['code'], message: string): never {
    this.broken = true;
    this.chunks = [];
    this.size = 0;
    throw new WireError(code, message);
  }

  private peek(bytes: number): Buffer {
    if (this.chunks[0]!.length >= bytes) return this.chunks[0]!.subarray(0, bytes);
    const joined = Buffer.concat(this.chunks);
    this.chunks = [joined];
    return joined.subarray(0, bytes);
  }

  private take(bytes: number): Buffer {
    const joined = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const head = joined.subarray(0, bytes);
    const rest = joined.subarray(bytes);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.size = rest.length;
    return head;
  }
}

// ----- the handshake --------------------------------------------------------------------------------

export const newNonce = (): string => randomBytes(NONCE_BYTES).toString('hex');
export const newKey = (): Buffer => randomBytes(KEY_BYTES);

const mac = (key: Buffer, who: 'keeper' | 'mozel', first: string, second: string): string => createHmac('sha256', key).update(who).update(Buffer.from(first, 'hex')).update(Buffer.from(second, 'hex')).digest('hex');

/** What the keeper answers `hello` with: it holds the key. */
export const keeperProof = (key: Buffer, nonceMozel: string, nonceKeeper: string): string => mac(key, 'keeper', nonceMozel, nonceKeeper);
/** What Mozel sends as `auth`: it holds the key. The key itself never crosses the socket. */
export const mozelProof = (key: Buffer, nonceKeeper: string, nonceMozel: string): string => mac(key, 'mozel', nonceKeeper, nonceMozel);

/** Compares two proofs in the same time whatever they hold. */
export function sameProof(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === 32 && y.length === 32 && timingSafeEqual(x, y);
}

// ----- where the socket lies -------------------------------------------------------------------------

/**
 * The socket's path: `<profile>/keeper/k.sock`, or, where that would be longer than SOCKET_PATH_MAX bytes (a profile in
 * a deep folder), `<tmp>/mozel-keeper-<12 hex of the profile's real path>/k.sock`. Both sides work it out the same way.
 */
export function socketPath(keeperDir: string, profileRealPath: string, tmp: string): string {
  const own = path.join(keeperDir, 'k.sock');
  if (Buffer.byteLength(own) <= SOCKET_PATH_MAX) return own;
  const mark = createHash('sha256').update(profileRealPath).digest('hex').slice(0, 12);
  return path.join(tmp, `mozel-keeper-${mark}`, 'k.sock');
}

// ----- the shapes ------------------------------------------------------------------------------------

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const str =
  (max: number, pattern?: RegExp): Check =>
  (value) =>
    typeof value === 'string' && value.length <= max && (pattern === undefined || pattern.test(value));
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const int =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const num: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const bool: Check = (value) => typeof value === 'boolean';
const oneOf =
  (...values: readonly unknown[]): Check =>
  (value) =>
    values.includes(value);
const list =
  (item: Check, max: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= max && value.every(item);
/** Any JSON of at most so many bytes: what Mozel does not look inside of here (it is told back to the same program). */
const json =
  (max: number): Check =>
  (value) => {
    try {
      return JSON.stringify(value).length <= max;
    } catch {
      return false;
    }
  };
/** An object with these fields, the ones named in `optional` may be absent; no other field. */
function shape(fields: Record<string, Check>, optional: readonly string[] = []): Check {
  return (value) => {
    if (!isObject(value)) return false;
    for (const key of Object.keys(value)) if (!(key in fields)) return false;
    for (const [key, check] of Object.entries(fields)) {
      if (!(key in value)) {
        if (optional.includes(key)) continue;
        return false;
      }
      if (value[key] === undefined && optional.includes(key)) continue;
      if (!check(value[key])) return false;
    }
    return true;
  };
}
/** An object with at least these fields; others are let through (what the shared types may grow by). */
function having(fields: Record<string, Check>, optional: readonly string[] = [], max = 1_000_000): Check {
  return (value) => {
    if (!isObject(value) || !json(max)(value)) return false;
    for (const [key, check] of Object.entries(fields)) {
      if (!(key in value) || value[key] === undefined) {
        if (optional.includes(key)) continue;
        return false;
      }
      if (!check(value[key])) return false;
    }
    return true;
  };
}

/** Mozel's own ids (a conversation's, a run's). */
const ID = /^[A-Za-z0-9-]{1,64}$/;
const id = str(64, ID);
/** An id a provider made (a tool call's, a request's, a session's): any short text. */
const ref = str(400);
const absolute: Check = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && path.isAbsolute(value) && !value.includes('\0');
const access = oneOf('supervised', 'accept-edits', 'auto', 'full');
const req = int(1, REQ_MAX);
const hex = (bytes: number): Check => str(bytes * 2, new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
const toolKind = oneOf('read', 'edit', 'command', 'search', 'fetch', 'web', 'agent', 'todo', 'question', 'plan', 'mcp', 'other');
const choice = having({ id: oneOf('allow', 'allow-session', 'deny'), label: str(400) }, ['option'], 10_000);

const request: Check = (value) => {
  if (!isObject(value)) return false;
  const common = { id: ref, entry: orNull(ref), at: num };
  if (value['kind'] === 'permission') return having({ ...common, kind: oneOf('permission'), tool: toolKind, name: str(400), title: str(4000), detail: str(TEXT_MAX), diff: str(DIFF_MAX + 1000), choices: list(choice, 10) }, ['reason', 'offer', 'reach'])(value);
  if (value['kind'] === 'question') return having({ ...common, kind: oneOf('question'), questions: list(having({ id: ref, header: str(400), question: str(4000), options: list(having({ label: str(400), description: str(4000) }), 50), multi: bool }), 20) })(value);
  if (value['kind'] === 'plan') return having({ ...common, kind: oneOf('plan'), plan: str(TEXT_MAX) }, ['choices'])(value);
  return false;
};

/** Where a conversation stands in its run in the keeper, as its thread file keeps it beside the thread; null for none. */
export function keptFromRecord(value: unknown): { run: string; n: number } | null {
  if (!isObject(value) || !id(value['run']) || !int(0, 2 ** 40)(value['n'])) return null;
  return { run: value['run'] as string, n: value['n'] as number };
}

/** A request as a thread file keeps it (read back for a conversation whose program runs in the keeper). */
export function requestFromRecord(value: unknown): AgentRequest | null {
  return request(value) ? (value as AgentRequest) : null;
}

const answer = shape(
  {
    requestId: ref,
    choice: oneOf('allow', 'allow-session', 'deny'),
    reach: str(40),
    text: str(TEXT_MAX),
    answers: (value) => isObject(value) && Object.keys(value).length <= 50 && Object.values(value).every(list(str(TEXT_MAX), 50)),
    access,
    option: str(400),
    plan: str(TEXT_MAX),
  },
  ['choice', 'reach', 'text', 'answers', 'access', 'option', 'plan'],
);

const option = having({ id: str(200), name: str(400), says: str(4000), category: str(200), kind: oneOf('select', 'boolean'), value: (v) => typeof v === 'string' || typeof v === 'boolean', values: list(having({ value: str(400), name: str(400), says: str(4000) }), 50) });
const launch = shape(
  {
    model: orNull(str(200)),
    effort: orNull(str(64)),
    access,
    plan: bool,
    resume: orNull(ref),
    rewind: orNull(shape({ keep: orNull(ref), drop: orNull(ref), fork: bool }, ['fork'])),
    suggest: bool,
    mode: orNull(str(200)),
    door: orNull(shape({ url: str(200, /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/), token: hex(24) })),
    gentle: bool,
    readDirs: list(absolute, 64),
    dirs: list(absolute, 64),
    sandboxed: bool,
    instructions: orNull(str(TEXT_MAX)),
    options: list(option, 8),
  },
  ['gentle', 'readDirs', 'dirs', 'sandboxed', 'instructions', 'options'],
);
const env: Check = (value) => isObject(value) && Object.keys(value).length <= 4096 && Object.entries(value).every(([name, one]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name.length <= 256 && typeof one === 'string' && one.length <= 128 * 1024);
const image = shape({ path: absolute, mediaType: oneOf('image/png', 'image/jpeg', 'image/gif', 'image/webp') });

/** What Mozel may say, by type. Every message but `hello` and `auth` carries `req` and is answered by `reply` or `error`. */
const TO_KEEPER: Record<string, Check> = {
  hello: shape({ t: str(16), protocols: list(int(1, 1000), 8), version: str(64), nonce: hex(NONCE_BYTES) }),
  auth: shape({ t: str(16), mac: hex(32) }),
  config: shape({ t: str(16), req, notify: shape({ asks: bool, done: bool, failed: bool }), awake: bool }),
  'run.start': shape({ t: str(16), req, run: id, thread: id, driver: oneOf('claude'), program: absolute, args: list(str(32 * 1024), 256), cwd: absolute, env, launch, title: str(200), agent: str(200) }),
  'run.send': shape({ t: str(16), req, run: id, id: ref, text: str(TEXT_MAX), images: list(image, 8), steer: bool }),
  'run.interrupt': shape({ t: str(16), req, run: id }),
  'run.answer': shape({ t: str(16), req, run: id, answer }),
  'run.setAccess': shape({ t: str(16), req, run: id, access, plan: bool }),
  'run.setModel': shape({ t: str(16), req, run: id, model: orNull(str(200)), effort: orNull(str(64)) }),
  'run.setMode': shape({ t: str(16), req, run: id, mode: str(200) }),
  'run.setOption': shape({ t: str(16), req, run: id, id: str(200), value: (v) => typeof v === 'boolean' || (typeof v === 'string' && v.length <= 400) }),
  'run.compact': shape({ t: str(16), req, run: id, id: ref }),
  'run.stopHelper': shape({ t: str(16), req, run: id, callId: ref }),
  'run.stopTask': shape({ t: str(16), req, run: id, taskId: ref }),
  'run.taskOutput': shape({ t: str(16), req, run: id, taskId: ref }),
  'run.forgetLeave': shape({ t: str(16), req, run: id, updates: (v) => Array.isArray(v) && v.length <= 50 && json(100_000)(v) }),
  // The run alone: what is asked (`get_usage`, without the scan of transcripts) is the keeper's own line.
  'run.askUsage': shape({ t: str(16), req, run: id }),
  'run.title': shape({ t: str(16), req, run: id, title: str(200) }),
  'run.stop': shape({ t: str(16), req, run: id }),
  'runs.list': shape({ t: str(16), req }),
  'run.follow': shape({ t: str(16), req, run: id, after: int(0, 2 ** 40) }),
  ack: shape({ t: str(16), req, run: id, n: int(0, 2 ** 40) }),
  ping: shape({ t: str(16), req }),
  retire: shape({ t: str(16), req }),
};

export type ToKeeper =
  | { t: 'hello'; protocols: number[]; version: string; nonce: string }
  | { t: 'auth'; mac: string }
  | { t: 'config'; req: number; notify: KeeperNotify; awake: boolean }
  | { t: 'run.start'; req: number; run: string; thread: string; driver: 'claude'; program: string; args: string[]; cwd: string; env: Record<string, string>; launch: DriverLaunch; title: string; agent: string }
  | { t: 'run.send'; req: number; run: string; id: string; text: string; images: Array<{ path: string; mediaType: string }>; steer: boolean }
  | { t: 'run.interrupt' | 'run.stop' | 'run.askUsage'; req: number; run: string }
  | { t: 'run.answer'; req: number; run: string; answer: AgentAnswer }
  | { t: 'run.setAccess'; req: number; run: string; access: DriverLaunch['access']; plan: boolean }
  | { t: 'run.setModel'; req: number; run: string; model: string | null; effort: string | null }
  | { t: 'run.setMode'; req: number; run: string; mode: string }
  | { t: 'run.setOption'; req: number; run: string; id: string; value: string | boolean }
  | { t: 'run.compact'; req: number; run: string; id: string }
  | { t: 'run.stopHelper'; req: number; run: string; callId: string }
  | { t: 'run.stopTask' | 'run.taskOutput'; req: number; run: string; taskId: string }
  | { t: 'run.forgetLeave'; req: number; run: string; updates: unknown[] }
  | { t: 'run.title'; req: number; run: string; title: string }
  | { t: 'runs.list' | 'ping' | 'retire'; req: number }
  | { t: 'run.follow'; req: number; run: string; after: number }
  | { t: 'ack'; req: number; run: string; n: number };

/** Which of the user's notifications the keeper may give while Mozel is closed (Settings › Notifications). */
export interface KeeperNotify {
  asks: boolean;
  done: boolean;
  failed: boolean;
}

/** A message for the keeper, or null for anything that is not one (the connection is closed on it). */
export function toKeeper(value: unknown): ToKeeper | null {
  if (!isObject(value) || typeof value['t'] !== 'string') return null;
  const check = Object.hasOwn(TO_KEEPER, value['t']) ? TO_KEEPER[value['t']] : undefined;
  return check?.(value) ? (value as ToKeeper) : null;
}

/** What a keeper knows of a run, as `runs.list` says it. */
export interface RunInfo {
  run: string;
  thread: string;
  driver: 'claude';
  pid: number | null;
  startedAt: number;
  /** At work in this keeper; ended (its program is gone, its journal whole); lost (a keeper before this one held it). */
  state: 'live' | 'ended' | 'lost';
  /** The number of its last event. */
  n: number;
  /** A turn is at work in it. */
  busy: boolean;
  /** The door's address and token its program was started with (kept in memory only). */
  door: { url: string; token: string } | null;
  can: { steer?: boolean };
}

const runInfo = shape({ run: id, thread: id, driver: oneOf('claude'), pid: orNull(int(1, 2 ** 31)), startedAt: num, state: oneOf('live', 'ended', 'lost'), n: int(0, 2 ** 40), busy: bool, door: orNull(shape({ url: str(200), token: hex(24) })), can: shape({ steer: bool }, ['steer']) });

export type FromKeeper =
  | { t: 'hello'; protocol: number; version: string; build: string; nonce: string; mac: string }
  | { t: 'busy' }
  | { t: 'reply'; req: number; data: unknown }
  | { t: 'error'; req: number; code: string; message: string }
  | { t: 'ev'; run: string; n: number; at: number; e: AgentEvent }
  | { t: 'exited'; run: string; n: number; said: string | null }
  | { t: 'catalog'; run: string; catalog: AgentCatalog }
  | { t: 'facts'; run: string; can: { steer?: boolean } }
  | { t: 'caught-up'; run: string };

const catalog = having({ models: list(having({ id: str(200), name: str(400) }), 500), commands: list(having({ name: str(400) }), 1000), modes: list(having({ id: str(200), name: str(400) }), 100), version: orNull(str(200)) }, [], 2_000_000);

const FROM_KEEPER: Record<string, Check> = {
  hello: shape({ t: str(16), protocol: int(1, 1000), version: str(64), build: str(64), nonce: hex(NONCE_BYTES), mac: hex(32) }),
  busy: shape({ t: str(16) }),
  reply: shape({ t: str(16), req, data: json(FRAME_MAX) }, ['data']),
  error: shape({ t: str(16), req: int(0, REQ_MAX), code: str(64), message: str(2000) }),
  ev: shape({ t: str(16), run: id, n: int(1, 2 ** 40), at: num, e: (value) => agentEvent(value) !== null }),
  exited: shape({ t: str(16), run: id, n: int(1, 2 ** 40), said: orNull(str(8000)) }),
  catalog: shape({ t: str(16), run: id, catalog }),
  facts: shape({ t: str(16), run: id, can: shape({ steer: bool }, ['steer']) }),
  'caught-up': shape({ t: str(16), run: id }),
};

/** A message from the keeper, or null for anything that is not one (a journal of another version, a damaged file). */
export function fromKeeper(value: unknown): FromKeeper | null {
  if (!isObject(value) || typeof value['t'] !== 'string') return null;
  const check = Object.hasOwn(FROM_KEEPER, value['t']) ? FROM_KEEPER[value['t']] : undefined;
  return check?.(value) ? (value as FromKeeper) : null;
}

/** What `runs.list` replies with, or null. */
export function runsFromReply(data: unknown): { runs: RunInfo[]; mozelLeft: number | null } | null {
  if (!isObject(data) || !list(runInfo, 1000)(data['runs'])) return null;
  const left = data['mozelLeft'];
  return { runs: data['runs'] as RunInfo[], mozelLeft: typeof left === 'number' && Number.isFinite(left) ? left : null };
}

// ----- the events a driver emits ----------------------------------------------------------------------

/**
 * Each event a driver may emit, by the shape of its type, with the engine's own sizes: what comes from the keeper (or
 * its journal) is data, never a crash. Events only the engine makes (a queue, a goal, settings) never come from a
 * driver and are refused.
 */
const EVENTS: Record<string, Check> = {
  session: having({ sessionRef: orNull(ref), model: orNull(str(200)) }),
  'session-lost': having({}),
  status: having({ status: oneOf('idle', 'starting', 'working', 'waiting', 'failed') }, ['text']),
  user: having({ id: ref, text: str(TEXT_MAX), images: list(str(80), 8), at: num }, ['origin', 'from']),
  'turn-started': having({ turn: ref, at: num, before: orNull(str(200)) }),
  text: having({ id: ref, text: str(TEXT_MAX), append: bool, done: bool, parent: orNull(ref) }, [], TEXT_MAX * 2),
  thinking: having({ id: ref, text: str(TEXT_MAX), append: bool, done: bool, parent: orNull(ref) }, [], TEXT_MAX * 2),
  tool: having({ id: ref, name: str(400), tool: toolKind, title: str(4000), detail: str(TEXT_MAX), path: orNull(str(4096)), parent: orNull(ref), at: num }, ['uses'], TEXT_MAX * 2),
  'tool-output': having({ id: ref, text: str(OUTPUT_MAX * 4) }),
  'tool-stoppable': having({ id: ref, stoppable: bool }),
  'tool-done': having({ id: ref, status: oneOf('done', 'failed', 'denied'), output: orNull(str(OUTPUT_MAX * 4)), diff: orNull(str(DIFF_MAX * 2)), exitCode: orNull(int(-1_000_000, 1_000_000)), at: num }, [], TEXT_MAX * 2),
  request: having({ request }, [], TEXT_MAX * 2),
  'request-gone': having({ id: ref }),
  todos: having({ todos: list(having({ text: str(4000), status: oneOf('pending', 'active', 'done') }), 200) }),
  notice: having({ id: ref, level: oneOf('info', 'warn', 'error'), text: str(8000) }),
  context: having({ used: num, window: num }),
  anchor: having({ anchor: ref }),
  'turn-ended': having({ status: oneOf('completed', 'interrupted', 'failed'), error: orNull(str(8000)), cost: orNull(num), at: num }, ['usage', 'cut']),
  suggestion: having({ text: orNull(str(4000)) }),
  limit: having({ limit: orNull(having({ until: orNull(num) })) }),
  usage: having({ usage: having({ whole: bool, windows: list(having({}), 20) }) }),
  background: having({ tasks: list(having({ id: ref, command: str(8000), description: str(4000), output: bool }), 200) }),
  mode: having({ mode: orNull(str(200)) }),
  options: having({ options: list(option, 8) }),
};

/** An event as a driver emits it, or null for anything that is not one. */
export function agentEvent(value: unknown): AgentEvent | null {
  if (!isObject(value) || typeof value['type'] !== 'string') return null;
  const check = Object.hasOwn(EVENTS, value['type']) ? EVENTS[value['type']] : undefined;
  return check?.(value) ? (value as AgentEvent) : null;
}
