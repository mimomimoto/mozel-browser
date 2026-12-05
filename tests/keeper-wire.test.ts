// What Mozel and its keeper say to each other (shared/keeper-wire.ts; docs/decisions/0012-agent-keeper.md, section 2):
// the frames, the shapes of the messages both ways, the handshake, and where the socket lies.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { agentEvent, encodeFrame, FRAME_MAX, FrameReader, fromKeeper, KEEPER_PROTOCOL, keeperProof, keptFromRecord, MOZEL_PROTOCOLS, mozelProof, newKey, newNonce, requestFromRecord, sameProof, socketPath, SOCKET_PATH_MAX, toKeeper, WireError } from '../src/shared/keeper-wire.ts';

const frameOf = (value: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};
const throwsWire = (fn: () => unknown, code: WireError['code']): void => {
  assert.throws(fn, (error: unknown) => error instanceof WireError && error.code === code);
};

test('a frame split over chunks and several in one chunk come out whole, in order', () => {
  const one = encodeFrame({ t: 'ping', req: 1 });
  const two = encodeFrame({ t: 'ping', req: 2 });
  const reader = new FrameReader();
  const bytes = Buffer.concat([one, two]);
  const out: unknown[] = [];
  // One byte at a time.
  for (let at = 0; at < one.length + 3; at += 1) out.push(...reader.push(bytes.subarray(at, at + 1)));
  out.push(...reader.push(bytes.subarray(one.length + 3)));
  assert.deepEqual(out, [
    { t: 'ping', req: 1 },
    { t: 'ping', req: 2 },
  ]);
  // Three in one chunk.
  assert.equal(new FrameReader().push(Buffer.concat([one, two, one])).length, 3);
});

test('exactly 4 MiB is taken; one byte more closes the connection before its body is read', () => {
  const filler = 'x'.repeat(FRAME_MAX - JSON.stringify({ t: 'x', f: '' }).length);
  const whole = frameOf({ t: 'x', f: filler });
  assert.equal(whole.length, 4 + FRAME_MAX);
  assert.equal(new FrameReader().push(whole).length, 1);
  // A header that says one byte more: refused on the header alone (no body was sent).
  const head = Buffer.alloc(4);
  head.writeUInt32BE(FRAME_MAX + 1);
  const reader = new FrameReader();
  throwsWire(() => reader.push(head), 'too-large');
  // And it takes nothing after that.
  throwsWire(() => reader.push(encodeFrame({ t: 'ping', req: 1 })), 'bad-message');
  // A message that large is never sent.
  throwsWire(() => encodeFrame({ t: 'run.title', req: 1, run: 'r', title: 'x'.repeat(FRAME_MAX) }), 'too-large');
});

test('a length of 0, bytes that are not JSON or not UTF-8, and JSON that is not an object close the connection', () => {
  throwsWire(() => new FrameReader().push(Buffer.alloc(4)), 'empty');
  const text = (body: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    return Buffer.concat([head, body]);
  };
  throwsWire(() => new FrameReader().push(text(Buffer.from('{"t":'))), 'not-json');
  throwsWire(() => new FrameReader().push(text(Buffer.from([0x7b, 0xff, 0x7d]))), 'not-json');
  throwsWire(() => new FrameReader().push(frameOf([1, 2])), 'not-object');
  throwsWire(() => new FrameReader().push(frameOf('ping')), 'not-object');
  throwsWire(() => new FrameReader().push(frameOf(null)), 'not-object');
});

test('an unknown type, a field of the wrong kind or a field too many is no message', () => {
  assert.equal(toKeeper({ t: 'run.exec', req: 1 }), null);
  assert.equal(toKeeper({ t: 'ping' }), null, 'no req');
  assert.equal(toKeeper({ t: 'ping', req: '1' }), null);
  assert.equal(toKeeper({ t: 'ping', req: 1, extra: true }), null);
  assert.equal(toKeeper({ t: 'toString', req: 1 }), null, 'a name of Object.prototype is no type');
  assert.deepEqual(toKeeper({ t: 'ping', req: 1 }), { t: 'ping', req: 1 });
  const start = { t: 'run.start', req: 2, run: 'r-1', thread: 't-1', driver: 'claude', program: '/usr/bin/true', args: [], cwd: '/tmp', env: { PATH: '/usr/bin' }, launch: { model: null, effort: null, access: 'supervised', plan: false, resume: null, rewind: null, suggest: false, mode: null, door: null }, title: 'A', agent: 'Claude Code' };
  assert.ok(toKeeper(start));
  assert.equal(toKeeper({ ...start, program: 'claude' }), null, 'a program by name, not by path');
  assert.equal(toKeeper({ ...start, cwd: 'project' }), null);
  assert.equal(toKeeper({ ...start, driver: 'codex' }), null, 'phase 1 runs Claude Code only');
  assert.equal(toKeeper({ ...start, env: { 'NOT A NAME': 'x' } }), null);
  assert.equal(toKeeper({ ...start, env: { A: 1 } }), null);
  assert.equal(toKeeper({ ...start, args: Array.from({ length: 257 }, () => 'a') }), null);
  assert.equal(toKeeper({ ...start, launch: { ...start.launch, door: { url: 'http://example.com/mcp', token: 'a'.repeat(48) } } }), null, 'the door is on the loopback only');
  assert.equal(toKeeper({ ...start, run: '../x' }), null);
});

test('the plan’s usage is asked through the keeper by the narrowest message, the run and nothing else, from protocol 2 on', () => {
  assert.deepEqual(toKeeper({ t: 'run.askUsage', req: 3, run: 'r-1' }), { t: 'run.askUsage', req: 3, run: 'r-1' }, 'a message of the wire');
  assert.equal(toKeeper({ t: 'run.askUsage', req: 3 }), null, 'no run');
  assert.equal(toKeeper({ t: 'run.askUsage', req: 3, run: '../x' }), null);
  assert.equal(toKeeper({ t: 'run.askUsage', req: 3, run: 'r-1', subtype: 'get_usage' }), null, 'nothing more is carried: what is asked is the keeper’s word');
  // A keeper of protocol 1 closes its connection on a type it does not know: Mozel speaks 2 and the one before, and a
  // keeper of 2 is the first that takes it (and asks the plan's usage only when told).
  assert.equal(KEEPER_PROTOCOL, 2);
  assert.deepEqual(MOZEL_PROTOCOLS, [2, 1]);
});

test('what the keeper sends is checked too: an event of the wrong shape, or one only the engine makes, is no message', () => {
  assert.ok(fromKeeper({ t: 'ev', run: 'r', n: 1, at: 1, e: { type: 'text', id: 'a', text: 'hi', append: true, done: false, parent: null } }));
  assert.equal(fromKeeper({ t: 'ev', run: 'r', n: 0, at: 1, e: { type: 'text', id: 'a', text: 'hi', append: true, done: false, parent: null } }), null, 'events are numbered from 1');
  assert.equal(fromKeeper({ t: 'ev', run: 'r', n: 1, at: 1, e: { type: 'text', id: 'a', text: 5, append: true, done: false, parent: null } }), null);
  assert.equal(fromKeeper({ t: 'ev', run: 'r', n: 1, at: 1, e: { type: 'queue', queue: [] } }), null, 'only the engine queues');
  assert.equal(agentEvent({ type: 'goal', goal: null }), null);
  assert.equal(agentEvent({ type: 'tool-output', id: 'a', text: 'x'.repeat(200_000) }), null, 'past the engine’s sizes');
  assert.ok(agentEvent({ type: 'request', request: { id: 'q', kind: 'permission', entry: null, tool: 'command', name: 'Bash', title: 'ls', detail: 'ls', diff: '', choices: [{ id: 'allow', label: 'Allow' }], at: 1 } }));
  assert.equal(agentEvent({ type: 'request', request: { id: 'q', kind: 'permission', entry: null, tool: 'shell', name: 'Bash', title: 'ls', detail: 'ls', diff: '', choices: [], at: 1 } }), null);
  assert.equal(fromKeeper({ t: 'hello', protocol: 1, version: '1', build: '1', nonce: 'zz', mac: 'aa' }), null);
});

test('the handshake: with the right key both proofs hold; with a wrong key, a replayed nonce or swapped roles they do not', () => {
  const key = newKey();
  const other = newKey();
  const nonceM = newNonce();
  const nonceK = newNonce();
  const fromKeeperSide = keeperProof(key, nonceM, nonceK);
  assert.ok(sameProof(fromKeeperSide, keeperProof(key, nonceM, nonceK)));
  assert.ok(!sameProof(fromKeeperSide, keeperProof(other, nonceM, nonceK)), 'a wrong key');
  const fromMozel = mozelProof(key, nonceK, nonceM);
  assert.ok(sameProof(fromMozel, mozelProof(key, nonceK, nonceM)));
  assert.ok(!sameProof(fromMozel, mozelProof(other, nonceK, nonceM)), 'a wrong key');
  // An answer recorded for another connection does not hold for this one (the keeper's nonce is new each time).
  assert.ok(!sameProof(fromMozel, mozelProof(key, newNonce(), nonceM)), 'a replayed proof');
  // The keeper's proof cannot be sent back as Mozel's.
  assert.ok(!sameProof(fromKeeperSide, mozelProof(key, nonceK, nonceM)));
  assert.ok(!sameProof('', fromMozel));
  assert.ok(!sameProof('zz', fromMozel));
  // Before `auth` only `hello` and `auth` have a shape of their own; a call before them is refused by the keeper's state.
  assert.ok(toKeeper({ t: 'hello', protocols: [1], version: '0.1.0', nonce: nonceM }));
  assert.equal(toKeeper({ t: 'hello', protocols: [1], version: '0.1.0', nonce: 'short' }), null);
  assert.ok(toKeeper({ t: 'auth', mac: fromMozel }));
});

test('the socket lies in the profile, or under a short name of its own when that would be too long', () => {
  const near = socketPath('/Users/u/Library/Application Support/Mozel/keeper', '/Users/u/Library/Application Support/Mozel', '/tmp');
  assert.equal(near, '/Users/u/Library/Application Support/Mozel/keeper/k.sock');
  const deep = `/Users/u/${'deep/'.repeat(20)}profile`;
  const far = socketPath(path.join(deep, 'keeper'), deep, '/var/folders/xy/T');
  assert.match(far, /^\/var\/folders\/xy\/T\/mozel-keeper-[0-9a-f]{12}\/k\.sock$/);
  assert.ok(Buffer.byteLength(far) <= SOCKET_PATH_MAX);
  // The same profile, the same path, on both sides.
  assert.equal(far, socketPath(path.join(deep, 'keeper'), deep, '/var/folders/xy/T'));
  assert.notEqual(far, socketPath(path.join(`${deep}2`, 'keeper'), `${deep}2`, '/var/folders/xy/T'));
});

test('a thread file’s mark and requests are read back only in their own shapes', () => {
  assert.deepEqual(keptFromRecord({ run: 'r-1', n: 7 }), { run: 'r-1', n: 7 });
  assert.equal(keptFromRecord({ run: 'r-1', n: -1 }), null);
  assert.equal(keptFromRecord({ run: '../../x', n: 1 }), null);
  assert.equal(keptFromRecord(null), null);
  assert.ok(requestFromRecord({ id: 'q', kind: 'question', entry: null, questions: [{ id: 'a', header: 'H', question: 'Which?', options: [{ label: 'A', description: '' }], multi: false }], at: 1 }));
  assert.equal(requestFromRecord({ id: 'q', kind: 'question', entry: null, questions: 'which', at: 1 }), null);
});
