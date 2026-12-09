// A page that failed for want of a network loads again by itself once the network is back (main/reconnect.ts): which
// failures, when, and only while the tab is seen. A clock and a timer of the test's own; no Electron.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delayAfter, mainFrameMethod, noteMainFrameRequest, forgetMainFrameMethod, ReconnectWatch, RETRY_DELAYS_MS, TICK_MS } from '../src/main/reconnect.ts';

const URL_B = 'https://example.test/b';

function harness(options: { online?: boolean; shown?: boolean } = {}) {
  let now = 0;
  let online = options.online ?? true;
  let shown = options.shown ?? true;
  let standing: 'failed' | 'loading' | 'past' = 'failed';
  let tick: (() => void) | null = null;
  const retries: string[] = [];
  const watch = new ReconnectWatch({
    isOnline: () => online,
    standing: () => standing,
    isShown: () => shown,
    retry: (itemId) => retries.push(itemId),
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
  return {
    watch,
    retries,
    pass,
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
  // It loaded: nothing more, and the timer stops.
  h.setStanding('past');
  h.pass(60_000);
  assert.deepEqual(h.retries, ['tab']);
  assert.equal(h.ticking(), false);
});

test('while the system already says online (a network change, a resolver not ready after a wake), Chrome\'s schedule', () => {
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
