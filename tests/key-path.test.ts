// Mozel's own path to a security key, both ends of it (src/main/key-link.ts and key-path.ts, src/renderer/lib/key-hid.ts):
// the chrome page's code runs here on a stand-in of WebHID, whose keys are soft ones (tests/fixtures/
// soft-authenticator.ts), and main's speaks to it as it does in the app. Whose a request is with the keys that are
// plugged in, and what becomes of one whose key is pulled out in the middle.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { WebContents } from 'electron';
import { CtapHid } from '../src/main/fido/ctaphid.ts';
import { KeyLinks } from '../src/main/key-link.ts';
import { createKeyPath, type KeyPathContext, type KeyPathError } from '../src/main/key-path.ts';
import type { CreateOptions, GetOptions } from '../src/shared/webauthn-request.ts';
import { SoftAuthenticator } from './fixtures/soft-authenticator.ts';

const ORIGIN = 'https://login.example.com';

/** A key's FIDO interface as WebHID gives it to a page. */
class Device extends EventTarget {
  opened = false;
  /** Refuses to be opened (another program has it for itself). */
  shut = false;
  readonly collections: Array<{ usagePage: number }>;
  readonly soft: SoftAuthenticator;
  constructor(soft: SoftAuthenticator, usagePage = 0xf1d0) {
    super();
    this.soft = soft;
    this.collections = [{ usagePage }];
    soft.onReport((report) => {
      if (this.opened) this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: 0, data: new DataView(report.slice().buffer) }));
    });
  }
  open(): Promise<void> {
    if (this.shut) return Promise.reject(new Error('the device could not be opened'));
    this.opened = true;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.opened = false;
    return Promise.resolve();
  }
  sendReport(_id: number, data: Uint8Array): Promise<void> {
    return this.opened ? this.soft.send(data) : Promise.reject(new Error('not open'));
  }
}
class Hid extends EventTarget {
  devices: Device[] = [];
  getDevices(): Promise<Device[]> {
    return Promise.resolve([...this.devices]);
  }
  plug(device: Device): void {
    this.devices.push(device);
    this.dispatchEvent(Object.assign(new Event('connect'), { device }));
  }
  unplug(device: Device): void {
    this.devices = this.devices.filter((one) => one !== device);
    device.opened = false;
    this.dispatchEvent(Object.assign(new Event('disconnect'), { device }));
  }
}

const hid = new Hid();
const links = new KeyLinks();
let plugged = 0;
/** The chrome page as main sees it, and main as the chrome page sees it. */
const listeners = new Map<string, (payload: never) => void>();
const chrome = Object.assign(new EventEmitter(), {
  id: 7,
  isDestroyed: () => false,
  send: (channel: string, payload: never) => void setImmediate(() => listeners.get(channel)?.(payload)),
}) as unknown as WebContents;
Object.assign(globalThis, {
  window: {
    mozel: {
      on: (channel: string, listener: (payload: never) => void) => listeners.set(channel, listener),
      invoke: (channel: string, payload: { link: string; ok: boolean; reason: 'none' | 'failed' | null; data: string }) => {
        if (channel === 'fido:opened') links.opened(chrome, payload.link, payload.ok, payload.reason);
        else if (channel === 'fido:input') links.input(chrome, payload.link, payload.data);
        else if (channel === 'fido:gone') links.unplugged(chrome, payload.link);
        else if (channel === 'fido:plugged') plugged += 1;
        return Promise.resolve();
      },
    },
  },
});
Object.defineProperty(globalThis.navigator, 'hid', { configurable: true, value: hid });
(await import('../src/renderer/lib/key-hid.ts')).startKeyHid();

const path = createKeyPath(links);
const signal = (): AbortSignal => new AbortController().signal;
const get = (allow: Uint8Array[], over: Partial<GetOptions> = {}): GetOptions => ({ kind: 'get', challenge: new Uint8Array(randomBytes(32)), rpId: 'example.com', allow: allow.map((id) => ({ id, transports: [] })), uv: 'required', appid: null, extensions: [], timeout: null, ...over });
const create = (over: Partial<CreateOptions> = {}): CreateOptions => ({ kind: 'create', challenge: new Uint8Array(randomBytes(32)), rp: { id: 'example.com', name: 'Example' }, user: { id: Uint8Array.of(1), name: 'ana', displayName: 'Ana' }, algs: [-7], exclude: [], residentKey: 'discouraged', uv: 'required', attestation: 'none', attachment: null, credProps: false, protection: null, enforceProtection: false, appidExclude: null, extensions: [], timeout: null, ...over });
/** What the last look saw, for the trace. */
let seen: string[] = [];
const look = async (options: GetOptions | CreateOptions, origin = ORIGIN, ms = 1_500) => {
  const use = await path.look(chrome, options, { origin, ms, signal: signal() });
  seen = use.seen;
  return { by: use.by, nth: use.nth };
};
const context = (over: Partial<KeyPathContext> = {}): KeyPathContext => ({ origin: ORIGIN, topOrigin: null, nth: 0, askPin: () => Promise.resolve('1234'), chooseAccount: () => Promise.resolve(0), onWaiting: () => undefined, onBusy: () => undefined, onTouch: () => undefined, signal: signal(), ...over });
const reset = (...devices: Device[]): void => {
  hid.devices = devices;
};
const idOf = (id: string): Uint8Array => new Uint8Array(Buffer.from(id, 'base64url'));

test('no key, a key without a PIN, a key with one: Chromium’s until there is one, Chromium’s, Mozel’s; and the key is let go after the look', async () => {
  reset();
  assert.deepEqual(await look(get([])), { by: 'none', nth: 0 });
  const plain = new Device(new SoftAuthenticator({ pin: null }));
  reset(plain);
  assert.deepEqual(await look(get([])), { by: 'chromium', nth: 0 });
  const key = new Device(new SoftAuthenticator({ pin: '1234' }));
  reset(key);
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 0 });
  assert.deepEqual(seen, ['FIDO_2_0+FIDO_2_1 firmware=- pin=set uv=- alwaysUv=- makeCredUvNotRqd=true pinUvAuthToken=true']);
  assert.deepEqual(await look(get([new Uint8Array(16)], { uv: 'preferred', extensions: ['txAuthSimple'] })), { by: 'mozel', nth: 0 }, 'whatever else the page names');
  assert.deepEqual(await look(get([new Uint8Array(16)], { uv: 'discouraged' })), { by: 'chromium', nth: 0 }, 'as the page asks');
  assert.equal(key.opened, false);
  const sent = key.soft.received.length;
  assert.deepEqual(await look(get([]), 'https://evil.example'), { by: 'chromium', nth: 0 }, 'a relying party of another site is Chromium’s to refuse');
  assert.deepEqual(await look(get([], { appid: 'https://evil.example' })), { by: 'chromium', nth: 0 }, 'and so is an AppID of one');
  assert.equal(key.soft.received.length, sent, 'and no key hears of it');
  // Another device that WebHID would give (a keyboard interface of the same key) is not taken for a key.
  reset(new Device(new SoftAuthenticator({ pin: '1234' }), 0x0001));
  assert.deepEqual(await look(get([])), { by: 'none', nth: 0 });
});

test('several keys: a sign-in is for the one that knows the account; without such, for the first that wants its PIN', async () => {
  const [plain, first, second] = [new Device(new SoftAuthenticator({ pin: null })), new Device(new SoftAuthenticator({ pin: '1111' })), new Device(new SoftAuthenticator({ pin: '1234' }))];
  reset(second);
  const made = await path.run(chrome, create(), context());
  reset(plain, first, second);
  assert.deepEqual(await look(get([idOf(made.id)])), { by: 'mozel', nth: 2 });
  assert.deepEqual(await look(get([new Uint8Array(20)])), { by: 'mozel', nth: 1 });
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 1 });
  const got = await path.run(chrome, get([idOf(made.id)]), context({ nth: 2 }));
  assert.equal(got.id, made.id);
  // The one that knows it has no PIN: Chromium's, whatever else is plugged in.
  reset(plain);
  const bare = await path.run(chrome, create({ uv: 'discouraged' }), context());
  reset(second, plain);
  assert.deepEqual(await look(get([idOf(bare.id)])), { by: 'chromium', nth: 1 });
  // One that cannot be opened does not hide the others.
  first.shut = true;
  reset(first, second);
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 1 });
  assert.equal(seen[0], 'no answer: Mozel could not open the security key.');
});

test('a key another app or tab holds cannot say what it is: Mozel’s where a PIN may be wanted, waited for, and the card says so', async () => {
  const soft = new SoftAuthenticator({ pin: '1234', touch: 'manual' });
  const key = new Device(soft);
  reset(key);
  const theirs = await CtapHid.open(soft);
  const stop = new AbortController();
  // authenticatorSelection-like: a registration of theirs that waits for a touch.
  const { makeCredential } = await import('../src/main/fido/ctap2.ts');
  const busy = makeCredential(theirs, { clientDataHash: new Uint8Array(32), rp: { id: 'a.example', name: null }, user: { id: Uint8Array.of(1), name: null, displayName: null }, algs: [-7], excludeList: [], credProtect: null, rk: false, uv: false, pinUvAuth: null }, { signal: stop.signal }).catch(() => 'stopped');
  while (!soft.waitingForTouch) await new Promise((resolve) => setTimeout(resolve, 5));
  // (Chromium could only touch it, and would fail: it cannot ask for a PIN.)
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 0 });
  assert.match(seen[0]!, /^no answer: .*BUSY/);
  assert.deepEqual(await look(get([new Uint8Array(16)], { uv: 'discouraged' })), { by: 'chromium', nth: 0 }, 'no PIN is wanted whatever the key is');
  const said: string[] = [];
  const made = path.run(chrome, create(), context({ onBusy: () => (said.push('in use'), void setTimeout(() => stop.abort(), 20)), askPin: () => (said.push('pin'), Promise.resolve('1234')), onTouch: () => (said.push('touch'), void setTimeout(() => soft.touch(), 5)) }));
  assert.equal((await made).kind, 'create');
  assert.equal(await busy, 'stopped');
  assert.deepEqual(said, ['in use', 'pin', 'touch']);
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 0 });
  assert.match(seen[0]!, /pin=set/);
});

test('a key that is there and says nothing in time is Mozel’s to ask; none at all is told apart from it', async () => {
  const soft = new SoftAuthenticator({ pin: '1234' });
  const key = new Device(soft);
  // Every report of its takes a while to get there.
  key.sendReport = (_id, data) => (setTimeout(() => void soft.send(data), 150), Promise.resolve());
  reset(key);
  assert.deepEqual(await look(get([]), ORIGIN, 120), { by: 'mozel', nth: 0 });
  assert.deepEqual(seen, ['no answer: no time left']);
  assert.deepEqual(await look(get([new Uint8Array(16)], { uv: 'discouraged' }), ORIGIN, 120), { by: 'chromium', nth: 0 });
  assert.deepEqual(await look(get([])), { by: 'mozel', nth: 0 });
  assert.match(seen[0]!, /pin=set/);
  reset();
  assert.deepEqual(await look(get([]), ORIGIN, 120), { by: 'none', nth: 0 });
});

test('no key yet: the card says to insert one, and the first plugged in is used; every key plugged in is told to main', async () => {
  reset();
  const before = plugged;
  let waiting = 0;
  const key = new Device(new SoftAuthenticator({ pin: '1234' }));
  const made = path.run(chrome, create(), context({ onWaiting: () => ((waiting += 1), void setTimeout(() => hid.plug(key), 5)) }));
  assert.equal((await made).kind, 'create');
  assert.equal(waiting, 1);
  assert.equal(plugged, before + 1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(key.opened, false, 'let go when it is done');
});

test('a key pulled out in the middle: the request begins anew with the next one plugged in', async () => {
  const soft = new SoftAuthenticator({ pin: '1234', touch: 'manual' });
  const key = new Device(soft);
  reset(key);
  const log: string[] = [];
  const made = path.run(
    chrome,
    create(),
    context({
      onWaiting: () => {
        log.push('insert');
        soft.powerCycle();
        setTimeout(() => hid.plug(key), 5);
      },
      askPin: () => {
        log.push('pin');
        // Pulled out while the card asks for the PIN, the first time: nobody answers that card.
        if (log.length > 1) return Promise.resolve('1234');
        setTimeout(() => hid.unplug(key), 5);
        return new Promise(() => undefined);
      },
      onTouch: () => {
        log.push('touch');
        // And once more while it waits for the touch.
        if (log.filter((what) => what === 'touch').length === 1) setTimeout(() => hid.unplug(key), 5);
        else setTimeout(() => soft.touch(), 5);
      },
    }),
  );
  assert.equal((await made).kind, 'create');
  assert.deepEqual(log, ['pin', 'insert', 'pin', 'touch', 'insert', 'pin', 'touch']);
});

test('how it ends without an answer: Cancel says nothing, the page’s abort ends it, and an answer of the key’s is said', async () => {
  const key = new Device(new SoftAuthenticator({ pin: '1234' }));
  reset(key);
  await assert.rejects(path.run(chrome, create(), context({ askPin: () => Promise.resolve(null) })), (error: KeyPathError) => error.failure === null && error.domName === 'NotAllowedError');
  await assert.rejects(path.run(chrome, get([new Uint8Array(16)]), context()), (error: KeyPathError) => error.failure === 'no-credentials');
  reset();
  const stop = new AbortController();
  await assert.rejects(path.run(chrome, create(), context({ signal: stop.signal, onWaiting: () => stop.abort() })), /Cancelled/);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(key.opened, false);
});
