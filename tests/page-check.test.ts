// The dev server's page checked after a turn (main/page-check.ts): what a page said was wrong, once
// each, ten at most, a failed load said once, a page that never finishes said, and the page closed every time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPage, problemLine, type CheckedPage } from '../src/main/page-check.ts';

/** A page that says what it is given when it loads (or fails to), as a view's web contents would. */
const pageSaying = (said: { errors?: string[]; failed?: string; never?: boolean }): { open: () => CheckedPage; closed: () => number } => {
  let closed = 0;
  return {
    closed: () => closed,
    open: () => {
      const heard: Record<string, Array<(text: string) => void>> = { error: [], failed: [], gone: [] };
      return {
        on: (event, listener) => void heard[event]!.push(listener),
        load: () => {
          if (said.never) return new Promise(() => undefined);
          if (said.failed) {
            for (const listener of heard['failed']!) listener(said.failed);
            return Promise.reject(new Error(`${said.failed} loading`));
          }
          // Its app starts after the load and reports then.
          setTimeout(() => {
            for (const text of said.errors ?? []) for (const listener of heard['error']!) listener(text);
          }, 10);
          return Promise.resolve();
        },
        close: () => void (closed += 1),
      };
    },
  };
};

test('a problem is said with where it was, cut to a chip’s length', () => {
  assert.equal(problemLine('Uncaught TypeError:  x is\nnot a function', 'http://127.0.0.1:5173/src/main.ts?t=1', 12), 'Uncaught TypeError: x is not a function (/src/main.ts:12)');
  assert.equal(problemLine('Boom'), 'Boom');
  assert.equal(problemLine('x'.repeat(400)).length, 300);
});

test('errors after the load are kept once each, ten at most, and the page is closed', async () => {
  const page = pageSaying({ errors: ['Boom', 'Boom', ...Array.from({ length: 12 }, (_, i) => `Error ${i}`)] });
  const found = await checkPage('http://127.0.0.1:5173/', page.open, 50, 2000, () => 42);
  assert.equal(found.url, 'http://127.0.0.1:5173/');
  assert.equal(found.at, 42);
  assert.deepEqual(found.problems.slice(0, 2), ['Boom', 'Error 0']);
  assert.equal(found.problems.length, 10);
  assert.equal(page.closed(), 1);
  const quiet = pageSaying({});
  assert.deepEqual((await checkPage('http://127.0.0.1:5173/', quiet.open, 20, 2000)).problems, []);
});

test('a load that fails is said once; a page that never finishes is said and closed', async () => {
  const failed = pageSaying({ failed: 'ERR_CONNECTION_REFUSED (-102)' });
  assert.deepEqual((await checkPage('http://127.0.0.1:1/', failed.open, 20, 2000)).problems, ['The page did not load: ERR_CONNECTION_REFUSED (-102)']);
  const never = pageSaying({ never: true });
  assert.deepEqual((await checkPage('http://127.0.0.1:1/', never.open, 20, 100)).problems, ['The page did not finish loading within 0 seconds']);
  assert.equal(never.closed(), 1);
});
