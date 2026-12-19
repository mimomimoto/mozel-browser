// A page that failed for want of a network loads again by itself once the network is back (main/reconnect.ts): which
// failures, when, and only while the tab is seen. A clock and a timer of the test's own; no Electron.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delayAfter, type Lookup, lookupDelay, mainFrameMethod, noteMainFrameRequest, forgetMainFrameMethod, ReconnectWatch, RETRY_DELAYS_MS, TICK_MS } from '../src/main/reconnect.ts';

const URL_B = 'https://example.test/b';

function harness(options: { online?: boolean; shown?: boolean; name?: Lookup } = {}) {
  let now = 0;
  let online = options.online ?? true;
  let shown = options.shown ?? true;
  let standing: 'failed' | 'loading' | 'past' = 'failed';
  let tick: (() => void) | null = null;
  const retries: string[] = [];
  let name: Lookup | null = options.name ?? null;
  const lookups: number[] = [];
  const watch = new ReconnectWatch({
    isOnline: () => online,
    standing: () => standing,
    isShown: () => shown,
    retry: (itemId) => retries.push(itemId),
    ...(options.name ? { lookup: () => (lookups.push(now), Promise.resolve(name ?? 'fails')) } : {}),
    now: () => now,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
  });
  /** Lets `ms` pass, one tick a second, as the timer would. */
  const pass = (ms: number): void => {
    for (let t = 0; t < ms; t += TICK_MS) {
      now += TICK_MS;
      tick?.();
    }
  };
  /** Lets `ms` pass with each lookup answered before the next tick, as a quick resolver would. */
  const passAsync = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += TICK_MS) {
      now += TICK_MS;
      tick?.();
      await new Promise((r) => setImmediate(r));
    }
  };
  /** Like passAsync, and every try fails again at once with `code`, as while the network is still gone. */
  let seen = 0;
  const passFailing = async (ms: number, code: number): Promise<void> => {
    for (let t = 0; t < ms; t += TICK_MS) {
      await passAsync(TICK_MS);
      while (seen < retries.length) {
        seen += 1;
        watch.failed('tab', code, URL_B, 'GET');
      }
    }
  };
  return {
    watch,
    retries,
    lookups,
    passFailing,
    pass,
    passAsync,
    now: () => now,
    setName: (value: Lookup) => (name = value),
    ticking: () => tick !== null,
    setOnline: (value: boolean) => (online = value),
    setShown: (value: boolean) => (shown = value),
    setStanding: (value: typeof standing) => (standing = value),
  };
}

test('a page that failed offline loads again once, at once, when the system says it is online again', () => {
  const h = harness({ online: false });
  h.watch.failed('tab', -106, URL_B, 'GET');
  h.pass(10_000);
  assert.deepEqual(h.retries, [], 'nothing while offline');
  h.setOnline(true);
  h.pass(TICK_MS);
  assert.deepEqual(h.retries, ['tab']);
  h.setStanding('past');
  h.pass(60_000);
  assert.deepEqual(h.retries, ['tab']);
  assert.equal(h.ticking(), false);
});

test('while the system already says online (a network change, a resolver not ready after a wake), Chrome\'s schedule (no lookups)', () => {
  const h = harness();
  h.watch.failed('tab', -21, URL_B, 'GET');
  h.pass(TICK_MS);
  assert.equal(h.retries.length, 1, 'after 1 s');
  // The retry fails again: the next one comes after 5 s, not at once.
  h.watch.failed('tab', -105, URL_B, 'GET');
  h.pass(4_000);
  assert.equal(h.retries.length, 1);
  h.pass(1_000);
  assert.equal(h.retries.length, 2, 'after 5 s');
  h.watch.failed('tab', -105, URL_B, 'GET');
  h.pass(29_000);
  assert.equal(h.retries.length, 2);
  h.pass(1_000);
  assert.equal(h.retries.length, 3, 'after 30 s');
});

test('while the system says online all along, a page whose name stopped resolving loads as soon as it resolves again', async () => {
  // The user's case: the internet went away behind the Wi-Fi (the system kept saying online) for 100 s, and the tab
  // in front stayed on "Can't reach" (ERR_NAME_NOT_RESOLVED). On the schedule alone its next try came at 396 s.
  const h = harness({ name: 'fails' });
  h.watch.failed('tab', -105, URL_B, 'GET');
  await h.passFailing(100_000, -105);
  assert.equal(h.retries.length, 4, 'the schedule meanwhile: 1, 6, 36 and 96 s');
  h.setName('resolves');
  const backAt = h.now();
  while (h.retries.length === 4 && h.now() - backAt < 10_000) await h.passAsync(TICK_MS);
  assert.equal(h.retries.length, 5, 'tried once the name resolved again');
  assert.ok(h.now() - backAt <= 2_000, `tried ${h.now() - backAt} ms after the name resolved`);
  assert.ok(h.lookups.length >= 40, `the name was asked every 2 s while it waited (${h.lookups.length})`);
});

test('a page that keeps failing while its name resolves is not reloaded at every lookup', async () => {
  const h = harness({ name: 'resolves' });
  h.watch.failed('tab', -105, URL_B, 'GET');
  await h.passFailing(60_000, -105);
  // 1 s (the schedule), 3 s (the first lookup, which resolved), then the schedule only: 8 s and 38 s.
  assert.equal(h.retries.length, 4, `retries in the first minute (${h.retries.length})`);
  // A lookup that fails and then resolves again counts once more.
  h.setName('fails');
  await h.passFailing(2_000, -105);
  h.setName('resolves');
  await h.passFailing(2_000, -105);
  assert.equal(h.retries.length, 5);
});

test('after a broken connection (the name resolved), only a lookup that failed and then resolves tries at once', async () => {
  const h = harness({ name: 'resolves' });
  h.watch.failed('tab', -101, URL_B, 'GET');
  await h.passFailing(10_000, -101);
  assert.equal(h.retries.length, 2, 'the schedule (1 s, 6 s); lookups that resolve change nothing');
  h.setName('fails');
  await h.passFailing(2_000, -101);
  h.setName('resolves');
  await h.passFailing(2_000, -101);
  assert.equal(h.retries.length, 3, 'the network came back: at once, not at 36 s');
});

test('no lookups for a hidden tab, while the system says offline, or through a proxy', async () => {
  const hidden = harness({ name: 'resolves', shown: false });
  hidden.watch.failed('tab', -105, URL_B, 'GET');
  await hidden.passAsync(30_000);
  assert.deepEqual(hidden.lookups, []);
  const offline = harness({ name: 'resolves', online: false });
  offline.watch.failed('tab', -106, URL_B, 'GET');
  await offline.passAsync(30_000);
  assert.deepEqual(offline.lookups, []);
  const proxied = harness({ name: 'skip' });
  proxied.watch.failed('tab', -105, URL_B, 'GET');
  proxied.pass(TICK_MS);
  proxied.watch.failed('tab', -105, URL_B, 'GET');
  await proxied.passAsync(30_000);
  assert.equal(proxied.lookups.length, 1, 'asked once, then never for this failure');
});

test('lookups space out the longer a page fails', () => {
  assert.equal(lookupDelay(0), 2_000);
  assert.equal(lookupDelay(119_999), 2_000);
  assert.equal(lookupDelay(120_000), 5_000);
  assert.equal(lookupDelay(599_999), 5_000);
  assert.equal(lookupDelay(600_000), 15_000);
});

test('a retry under way is waited for, and does not set the schedule back', () => {
  const h = harness();
  h.watch.failed('tab', -106, URL_B, null);
  h.pass(TICK_MS);
  assert.equal(h.retries.length, 1);
  h.setStanding('loading');
  h.pass(10_000);
  assert.equal(h.retries.length, 1);
  h.setStanding('failed');
  h.watch.failed('tab', -118, URL_B, null);
  h.pass(4_000);
  assert.equal(h.retries.length, 1, 'the second wait is 5 s');
  h.pass(1_000);
  assert.equal(h.retries.length, 2);
});

test('a tab out of sight waits until it is shown', () => {
  const h = harness({ online: false, shown: false });
  h.watch.failed('tab', -106, URL_B, 'GET');
  h.setOnline(true);
  h.pass(60_000);
  assert.deepEqual(h.retries, []);
  h.setShown(true);
  h.pass(TICK_MS);
  assert.deepEqual(h.retries, ['tab']);
});

test('what is never retried: a posted form, a refused or insecure page, a scheme other than http(s)', () => {
  const h = harness({ online: false });
  h.watch.failed('post', -106, URL_B, 'POST');
  h.watch.failed('refused', -102, URL_B, 'GET');
  h.watch.failed('cert', -202, URL_B, 'GET');
  h.watch.failed('blocked', -20, URL_B, 'GET');
  h.watch.failed('file', -106, 'file:///tmp/x.html', 'GET');
  assert.deepEqual(h.watch.pending(), []);
  assert.equal(h.ticking(), false);
  h.setOnline(true);
  h.pass(60_000);
  assert.deepEqual(h.retries, []);
});

test('a tab that went on to another page, or closed, is forgotten', () => {
  const h = harness();
  h.watch.failed('a', -106, URL_B, 'GET');
  h.watch.failed('b', -106, URL_B, 'GET');
  h.setStanding('past');
  h.pass(TICK_MS);
  assert.deepEqual(h.retries, []);
  assert.deepEqual(h.watch.pending(), []);
  h.setStanding('failed');
  h.watch.failed('c', -106, URL_B, 'GET');
  h.watch.forget('c');
  assert.equal(h.ticking(), false);
});

test('the delays are Chrome\'s, and the last one repeats', () => {
  assert.deepEqual(RETRY_DELAYS_MS, [1_000, 5_000, 30_000, 60_000, 300_000, 600_000, 1_800_000]);
  assert.equal(delayAfter(0), 1_000);
  assert.equal(delayAfter(6), 1_800_000);
  assert.equal(delayAfter(40), 1_800_000);
});

test('the method of a page\'s own request is kept per web contents; sub-resources do not change it', () => {
  noteMainFrameRequest({ resourceType: 'mainFrame', method: 'POST', webContentsId: 7 });
  noteMainFrameRequest({ resourceType: 'image', method: 'GET', webContentsId: 7 });
  noteMainFrameRequest({ resourceType: 'mainFrame', method: 'GET' });
  assert.equal(mainFrameMethod(7), 'POST');
  forgetMainFrameMethod(7);
  assert.equal(mainFrameMethod(7), null);
});
