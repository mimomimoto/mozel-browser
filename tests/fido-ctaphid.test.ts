// CTAPHID as Mozel's security-key path speaks it (src/main/fido/ctaphid.ts): framing and reassembly, the INIT nonce,
// KEEPALIVE, CANCEL, CTAPHID_ERROR, busy channels and silence, against a scripted key that answers report by report,
// and against the soft authenticator (tests/fixtures/soft-authenticator.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BROADCAST_CID, Cmd, CtapHid, framePackets, HidError, HidErrorCode, KeepaliveStatus, MAX_PAYLOAD, REPORT_SIZE, type HidTransport } from '../src/main/fido/ctaphid.ts';
import { encode, type CborValue } from '../src/main/fido/cbor.ts';
import { SoftAuthenticator } from './fixtures/soft-authenticator.ts';

const CHANNEL = 0x0a0b0c0d;

/** A key whose answers the test writes: every report the host sends is kept and handed to `script`. */
class ScriptedKey implements HidTransport {
  readonly sent: Uint8Array[] = [];
  private readonly listeners = new Set<(report: Uint8Array) => void>();
  script: (report: Uint8Array, key: ScriptedKey) => void = () => undefined;

  send(report: Uint8Array): Promise<void> {
    this.sent.push(report);
    queueMicrotask(() => this.script(report, this));
    return Promise.resolve();
  }

  onReport(listener: (report: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(report: Uint8Array): void {
    for (const listener of [...this.listeners]) listener(report);
  }

  /** The key's answer to `command` on `channel`, framed as a key frames it. */
  answer(channel: number, command: number, payload: Uint8Array): void {
    for (const packet of framePackets(channel, command, payload)) this.emit(packet);
  }

  get listening(): number {
    return this.listeners.size;
  }
}

const u32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const channelOf = (report: Uint8Array): number => Buffer.from(report).readUInt32BE(0);
const commandOf = (report: Uint8Array): number | null => (report[4]! & 0x80 ? report[4]! & 0x7f : null);
const initAnswer = (nonce: Uint8Array, channel: number): Uint8Array => new Uint8Array([...nonce, ...u32(channel), 2, 5, 4, 1, 0x05]);

/** A scripted key that hands out CHANNEL on INIT and lets `cbor` answer CBOR requests. */
function keyWith(cbor: (payload: Uint8Array, key: ScriptedKey) => void): ScriptedKey {
  const key = new ScriptedKey();
  const pending = new Map<number, { command: number; data: number[]; total: number }>();
  key.script = (report) => {
    const channel = channelOf(report);
    const command = commandOf(report);
    if (command === Cmd.INIT) {
      const nonce = report.subarray(7, 15);
      key.answer(channel, Cmd.INIT, initAnswer(nonce, channel === BROADCAST_CID ? CHANNEL : channel));
      return;
    }
    if (command === Cmd.CANCEL) return;
    let message = pending.get(channel);
    if (command !== null) {
      message = { command, data: [...report.subarray(7)], total: (report[5]! << 8) | report[6]! };
      pending.set(channel, message);
    } else if (message) message.data.push(...report.subarray(5));
    if (message && message.data.length >= message.total) {
      pending.delete(channel);
      if (message.command === Cmd.CBOR) cbor(new Uint8Array(message.data.slice(0, message.total)), key);
    }
  };
  return key;
}

test('a message is framed in one initialisation packet and numbered continuation packets of 64 bytes', () => {
  const payload = new Uint8Array(150).map((_, i) => i);
  const packets = framePackets(CHANNEL, Cmd.CBOR, payload);
  assert.equal(packets.length, 3, '57 + 59 + 34');
  assert.ok(packets.every((p) => p.length === REPORT_SIZE));
  assert.deepEqual([...packets[0]!.subarray(0, 7)], [...u32(CHANNEL), 0x90, 0x00, 150]);
  assert.deepEqual([packets[1]![4], packets[2]![4]], [0, 1]);
  assert.deepEqual([...packets[0]!.subarray(7), ...packets[1]!.subarray(5), ...packets[2]!.subarray(5, 39)], [...payload]);
  assert.ok(packets[2]!.subarray(39).every((b) => b === 0), 'unused bytes are zero');
  assert.equal(framePackets(CHANNEL, Cmd.CBOR, new Uint8Array(MAX_PAYLOAD)).length, 129);
  assert.equal(MAX_PAYLOAD, 7609);
  assert.throws(() => framePackets(CHANNEL, Cmd.CBOR, new Uint8Array(MAX_PAYLOAD + 1)), HidError);
});

test('INIT takes only the answer that echoes its nonce, on the broadcast channel', async () => {
  const key = new ScriptedKey();
  key.script = (report) => {
    const nonce = report.subarray(7, 15);
    const other = nonce.map((b) => b ^ 0xff);
    // Another application's answer, a report on another channel, and then this one's (longer, as later versions may be).
    key.answer(BROADCAST_CID, Cmd.INIT, initAnswer(other, 0x11111111));
    key.answer(0x22222222, Cmd.INIT, initAnswer(nonce, 0x22222222));
    key.answer(BROADCAST_CID, Cmd.INIT, new Uint8Array([...initAnswer(nonce, CHANNEL), 9, 9]));
  };
  const device = await CtapHid.open(key);
  assert.equal(device.channel, CHANNEL);
  assert.deepEqual(device.info, { protocol: 2, version: [5, 4, 1], capabilities: 0x05 });
  assert.equal(channelOf(key.sent[0]!), BROADCAST_CID);
  assert.equal(commandOf(key.sent[0]!), Cmd.INIT);
  assert.equal(key.sent[0]![6], 8, 'an 8-byte nonce');
  assert.equal(key.listening, 0, 'nothing is left listening');
});

test('a reserved channel from INIT is refused', async () => {
  const key = new ScriptedKey();
  key.script = (report) => key.answer(BROADCAST_CID, Cmd.INIT, initAnswer(report.subarray(7, 15), BROADCAST_CID));
  await assert.rejects(CtapHid.open(key), (err: HidError) => err.kind === 'protocol');
});

test('a long answer is reassembled across continuation packets; other channels and stray continuations are ignored', async () => {
  const answer = new Uint8Array(200).map((_, i) => (i * 7) & 0xff);
  const statuses: number[] = [];
  const key = keyWith((request, k) => {
    assert.equal(request.length, 150);
    // A continuation with no message begun, a report for another channel, keepalives, then the answer.
    const stray = new Uint8Array(REPORT_SIZE);
    stray.set(u32(CHANNEL), 0);
    stray[4] = 0;
    k.emit(stray);
    k.answer(0x99999999, Cmd.CBOR, new Uint8Array([0x2e]));
    k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.PROCESSING));
    k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.PROCESSING));
    k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED));
    k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED));
    k.answer(CHANNEL, Cmd.CBOR, answer);
  });
  const device = await CtapHid.open(key);
  const got = await device.cbor(new Uint8Array(150).fill(1), { onKeepalive: (status) => statuses.push(status) });
  assert.deepEqual([...got], [...answer]);
  assert.deepEqual(statuses, [KeepaliveStatus.PROCESSING, KeepaliveStatus.UP_NEEDED], 'each status once, when it changes');
});

test('an answer out of sequence is a protocol error, and the next request re-synchronises the channel', async () => {
  let first = true;
  const key = keyWith((_request, k) => {
    if (!first) {
      k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0));
      return;
    }
    first = false;
    const [init, , second] = framePackets(CHANNEL, Cmd.CBOR, new Uint8Array(150));
    k.emit(init!);
    k.emit(second!); // sequence 1 where 0 was due
  });
  const device = await CtapHid.open(key);
  await assert.rejects(device.cbor(Uint8Array.of(4)), (err: HidError) => err.kind === 'protocol' && err.resync);
  assert.deepEqual([...(await device.cbor(Uint8Array.of(4)))], [0]);
  const inits = key.sent.filter((r) => commandOf(r) === Cmd.INIT);
  assert.deepEqual(
    inits.map((r) => channelOf(r)),
    [BROADCAST_CID, CHANNEL],
    'INIT on the channel itself before the next request',
  );
});

test('CTAPHID_ERROR is a device error with its code; a busy channel is tried again', async () => {
  let busy = 1;
  const key = keyWith((request, k) => {
    if (request[0] === 0x04 && busy-- > 0) k.answer(CHANNEL, Cmd.ERROR, Uint8Array.of(HidErrorCode.CHANNEL_BUSY));
    else if (request[0] === 0x04) k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0));
    else k.answer(CHANNEL, Cmd.ERROR, Uint8Array.of(HidErrorCode.INVALID_CMD));
  });
  const device = await CtapHid.open(key);
  assert.deepEqual([...(await device.cbor(Uint8Array.of(4)))], [0]);
  assert.equal(key.sent.filter((r) => commandOf(r) === Cmd.CBOR).length, 2, 'sent again after ERR_CHANNEL_BUSY');
  await assert.rejects(device.cbor(Uint8Array.of(9)), (err: HidError) => err.kind === 'device' && err.code === HidErrorCode.INVALID_CMD && /ERR_INVALID_CMD/.test(err.message));
});

test('INIT while another program’s request holds the key: asked again until it is free, or for as long as said', async () => {
  // As the firmware of a real key answers it (CanoKey): ERR_CHANNEL_BUSY on the broadcast channel, at once.
  let busy = 3;
  let held = false;
  const key = keyWith((_request, k) => (held ? k.answer(CHANNEL, Cmd.ERROR, Uint8Array.of(HidErrorCode.CHANNEL_BUSY)) : k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0))));
  const free = key.script;
  key.script = (report, k) => {
    if (commandOf(report) === Cmd.INIT && channelOf(report) === BROADCAST_CID && busy > 0) {
      busy -= 1;
      k.answer(BROADCAST_CID, Cmd.ERROR, Uint8Array.of(HidErrorCode.CHANNEL_BUSY));
    } else free(report, k);
  };
  const device = await CtapHid.open(key);
  assert.equal(device.channel, CHANNEL);
  assert.equal(key.sent.filter((r) => commandOf(r) === Cmd.INIT).length, 4);
  busy = Infinity;
  await assert.rejects(CtapHid.open(key, { busyWaitMs: 150 }), (err: HidError) => err.code === HidErrorCode.CHANNEL_BUSY);
  // Held for longer, the caller hears of it once, so that a card can say so.
  let told = 0;
  await assert.rejects(CtapHid.open(key, { busyWaitMs: 800, onBusy: () => (told += 1) }), (err: HidError) => err.code === HidErrorCode.CHANNEL_BUSY);
  assert.equal(told, 1);
  // One that answers the first word and says it is busy to the next (as a Solo 1 does): the request waits, and says so.
  busy = 0;
  const later = await CtapHid.open(key);
  held = true;
  setTimeout(() => (held = false), 750);
  told = 0;
  assert.deepEqual([...(await later.cbor(Uint8Array.of(4), { onBusy: () => (told += 1) }))], [0]);
  assert.equal(told, 1);
  // Another error is an answer, not a wait.
  key.script = (_report, k) => k.answer(BROADCAST_CID, Cmd.ERROR, Uint8Array.of(HidErrorCode.INVALID_LEN));
  await assert.rejects(CtapHid.open(key), (err: HidError) => err.code === HidErrorCode.INVALID_LEN);
});

test('against the soft authenticator: a key that waits for a touch for another program is Mozel’s when that ends', async () => {
  const soft = new SoftAuthenticator({ pin: null, touch: 'manual' });
  const theirs = await CtapHid.open(soft);
  const made = theirs.cbor(Uint8Array.from([0x01, ...encode(new Map<number, CborValue>([[1, new Uint8Array(32)], [2, new Map([['id', 'example.com']])], [3, new Map([['id', Uint8Array.of(1)]])], [4, [new Map<string, CborValue>([['alg', -7], ['type', 'public-key']])]]]))]));
  while (!soft.waitingForTouch) await new Promise((resolve) => setTimeout(resolve, 5));
  let opened = false;
  const mine = CtapHid.open(soft).then((device) => ((opened = true), device));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(opened, false, 'it waits its turn');
  soft.touch();
  assert.equal((await made)[0], 0, 'and the other program is served');
  assert.deepEqual([...(await (await mine).ping(Uint8Array.of(1, 2)))], [1, 2]);
});

test('a key that does not hear the first INIT (it was just plugged in) is asked again', async () => {
  const key = keyWith((_request, k) => k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0)));
  const awake = key.script;
  let deaf = 2;
  key.script = (report, k) => (deaf-- > 0 ? undefined : awake(report, k));
  assert.equal((await CtapHid.open(key)).channel, CHANNEL, 'the third is heard');
  deaf = Infinity;
  await assert.rejects(CtapHid.open(key, { idleTimeoutMs: 100 }), (err: HidError) => err.kind === 'timeout', 'one that never answers ends the wait');
});

test('a key that is pulled out ends its request at once, and one that is gone takes none', async () => {
  const key = keyWith((_request, k) => k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED)));
  const gone = new AbortController();
  const plugged: HidTransport = { send: (report) => key.send(report), onReport: (listener) => key.onReport(listener), gone: gone.signal };
  const device = await CtapHid.open(plugged);
  const waiting = device.cbor(Uint8Array.of(4));
  await new Promise((resolve) => setTimeout(resolve, 20));
  gone.abort();
  await assert.rejects(waiting, (err: HidError) => err.kind === 'transport' && /unplugged/.test(err.message));
  assert.equal(key.listening, 0, 'nothing listens to it any more');
  await assert.rejects(CtapHid.open(plugged), (err: HidError) => err.kind === 'transport');
});

test('a key that falls silent times out', async () => {
  const key = keyWith(() => undefined);
  const device = await CtapHid.open(key, { idleTimeoutMs: 40 });
  await assert.rejects(device.cbor(Uint8Array.of(4)), (err: HidError) => err.kind === 'timeout');
});

test('KEEPALIVE keeps a request alive past the silence timeout', async () => {
  const key = keyWith((_request, k) => {
    let beats = 0;
    const timer = setInterval(() => {
      if ((beats += 1) < 6) k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED));
      else {
        clearInterval(timer);
        k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0));
      }
    }, 15);
  });
  const device = await CtapHid.open(key, { idleTimeoutMs: 40 });
  assert.deepEqual([...(await device.cbor(Uint8Array.of(4)))], [0]);
});

test('an abort sends CANCEL on the channel and waits for the cancelled request’s answer', async () => {
  const key = keyWith((_request, k) => k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED)));
  const base = key.script;
  key.script = (report, k) => {
    if (commandOf(report) === Cmd.CANCEL) k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0x2d));
    else base(report, k);
  };
  const device = await CtapHid.open(key);
  const controller = new AbortController();
  const pending = device.cbor(Uint8Array.of(2), {
    signal: controller.signal,
    onKeepalive: () => controller.abort(),
  });
  await assert.rejects(pending, (err: HidError) => err.kind === 'aborted' && !err.resync);
  const cancel = key.sent.find((r) => commandOf(r) === Cmd.CANCEL);
  assert.ok(cancel, 'CANCEL was sent');
  assert.equal(channelOf(cancel), CHANNEL);
  assert.equal(cancel[6], 0, 'with no payload');
  assert.equal(key.listening, 0);
});

test('a key that never answers CANCEL leaves the channel to be re-synchronised', async () => {
  let requests = 0;
  const key = keyWith((_request, k) => {
    requests += 1;
    if (requests === 1) k.answer(CHANNEL, Cmd.KEEPALIVE, Uint8Array.of(KeepaliveStatus.UP_NEEDED));
    else k.answer(CHANNEL, Cmd.CBOR, Uint8Array.of(0));
  });
  const device = await CtapHid.open(key, { cancelWaitMs: 30 });
  const controller = new AbortController();
  await assert.rejects(device.cbor(Uint8Array.of(2), { signal: controller.signal, onKeepalive: () => controller.abort() }), (err: HidError) => err.kind === 'aborted' && err.resync);
  assert.deepEqual([...(await device.cbor(Uint8Array.of(4)))], [0]);
  assert.equal(key.sent.filter((r) => commandOf(r) === Cmd.INIT && channelOf(r) === CHANNEL).length, 1);
});

test('a signal already aborted sends nothing', async () => {
  const key = keyWith(() => undefined);
  const device = await CtapHid.open(key);
  const before = key.sent.length;
  await assert.rejects(device.cbor(Uint8Array.of(4), { signal: AbortSignal.abort() }), (err: HidError) => err.kind === 'aborted');
  assert.equal(key.sent.length, before);
});

test('against the soft authenticator: a channel, a long PING both ways, and CANCEL of a request waiting for a touch', async () => {
  const soft = new SoftAuthenticator({ touch: 'manual' });
  const device = await CtapHid.open(soft);
  const data = new Uint8Array(1000).map((_, i) => i & 0xff);
  assert.deepEqual([...(await device.ping(data))], [...data]);

  // getInfo answers at once.
  const info = await device.cbor(Uint8Array.of(0x04));
  assert.equal(info[0], 0);

  // A makeCredential waits for a touch; the abort cancels it on the key.
  const controller = new AbortController();
  const statuses: number[] = [];
  const pending = device.cbor(makeCredentialRequest(), {
    signal: controller.signal,
    onKeepalive: (status) => {
      statuses.push(status);
      if (status === KeepaliveStatus.UP_NEEDED) controller.abort();
    },
  });
  await assert.rejects(pending, (err: HidError) => err.kind === 'aborted');
  assert.deepEqual(statuses, [KeepaliveStatus.PROCESSING, KeepaliveStatus.UP_NEEDED]);
  assert.ok(soft.received.some((r) => r.command === Cmd.CANCEL && r.channel === device.channel));
  assert.equal(soft.waitingForTouch, false, 'the key stopped waiting');
  // The channel is clean: the next request gets its own answer.
  assert.equal((await device.cbor(Uint8Array.of(0x04)))[0], 0);
});

test('against the soft authenticator: an answer the key sends on another channel is ignored', async () => {
  const soft = new SoftAuthenticator({ touch: 'manual' });
  const device = await CtapHid.open(soft);
  // An answer of NO_CREDENTIALS for another channel arrives while this request waits for its touch.
  const stray = new Uint8Array(REPORT_SIZE);
  stray.set(u32((device.channel + 1) >>> 0), 0);
  stray[4] = 0x80 | Cmd.CBOR;
  stray[6] = 1;
  stray[7] = 0x2e;
  const answer = await device.cbor(makeCredentialRequest(), {
    onKeepalive: (status) => {
      if (status !== KeepaliveStatus.UP_NEEDED) return;
      soft.emitRaw(stray);
      soft.touch();
    },
  });
  assert.equal(answer[0], 0, 'the request’s own answer, a new credential');
});

/** authenticatorMakeCredential with the four required parameters. */
function makeCredentialRequest(): Uint8Array {
  const params = new Map<number, CborValue>([
    [1, new Uint8Array(32)],
    [2, new Map([['id', 'example.com']])],
    [3, new Map([['id', Uint8Array.of(1)]])],
    [
      4,
      [
        new Map<string, CborValue>([
          ['alg', -7],
          ['type', 'public-key'],
        ]),
      ],
    ],
  ]);
  return new Uint8Array([0x01, ...encode(params)]);
}
