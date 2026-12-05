// Proving oneself before a password is copied (src/main/unlock.ts), and taking a copied
// password off the clipboard again (src/main/secret-clipboard.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { lockWithSystem, Unlock, UNLOCK_MS } from '../src/main/unlock.ts';
import { SecretClipboard } from '../src/main/secret-clipboard.ts';

test('one proof holds for a minute; a refusal lets nothing through', async () => {
  let now = 1_000;
  let answer: 'yes' | 'no' = 'no';
  const asked: string[] = [];
  const unlock = new Unlock({
    canAsk: () => true,
    ask: (reason) => {
      asked.push(reason);
      return answer === 'yes' ? Promise.resolve() : Promise.reject(new Error('cancelled'));
    },
    confirm: () => {
      throw new Error('the plain question is for a machine that cannot ask');
    },
    now: () => now,
  });
  assert.equal(await unlock.request('copy the password for me at example.com'), false);
  assert.equal(await unlock.request('copy the password for me at example.com'), false, 'a refusal is not remembered: it is asked again');
  answer = 'yes';
  assert.equal(await unlock.request('copy the password for me at example.com'), true);
  assert.equal(asked.length, 3);
  // Within the minute nobody is asked again, whatever the system would say now.
  answer = 'no';
  now += UNLOCK_MS - 1;
  assert.equal(await unlock.request('copy another'), true);
  assert.equal(asked.length, 3);
  now += 1;
  assert.equal(await unlock.request('copy another'), false);
  assert.equal(asked.length, 4);
  // Locked by hand: asked at once.
  answer = 'yes';
  assert.equal(await unlock.request('again'), true);
  unlock.lock();
  answer = 'no';
  assert.equal(await unlock.request('again'), false);
});

test('a proof ends when the screen locks or the machine sleeps, not only when its minute is up', async () => {
  const asked: string[] = [];
  const unlock = new Unlock({
    canAsk: () => true,
    ask: (reason) => {
      asked.push(reason);
      return Promise.resolve();
    },
    confirm: () => false,
    now: () => 1_000,
  });
  const system = new EventEmitter();
  lockWithSystem(unlock, system);
  assert.equal(await unlock.request('copy'), true);
  assert.equal(await unlock.request('copy'), true);
  assert.equal(asked.length, 1, 'within the minute: asked once');
  system.emit('lock-screen');
  assert.equal(await unlock.request('copy'), true);
  assert.equal(asked.length, 2, 'after the screen locked: asked again');
  system.emit('suspend');
  assert.equal(await unlock.request('copy'), true);
  assert.equal(asked.length, 3, 'after sleep: asked again');
});

test('two requests at once share one question; a machine that cannot ask gets the plain one', async () => {
  let release: () => void = () => undefined;
  let asks = 0;
  const unlock = new Unlock({
    canAsk: () => true,
    ask: () => {
      asks += 1;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    confirm: () => false,
  });
  const first = unlock.request('one');
  const second = unlock.request('two');
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(asks, 1);

  const confirmed: string[] = [];
  let say = false;
  const plain = new Unlock({
    canAsk: () => false,
    ask: () => Promise.reject(new Error('never called')),
    confirm: (reason) => {
      confirmed.push(reason);
      return say;
    },
  });
  assert.equal(await plain.request('copy the password'), false);
  say = true;
  assert.equal(await plain.request('copy the password'), true);
  assert.equal(await plain.request('copy the password'), true);
  assert.deepEqual(confirmed, ['copy the password', 'copy the password'], 'a yes holds for a minute here too');
});

test('a copied password leaves the clipboard when its time is up, unless something else was copied since', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let board = 'what the user had';
  const clipboard = {
    writeText: (text: string) => Promise.resolve(void (board = text)),
    readText: () => Promise.resolve(board),
    clear: () => Promise.resolve(void (board = '')),
  };
  /** The clearing reads the clipboard before it clears: both answers arrive a moment after the time is up. */
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  const secrets = new SecretClipboard(clipboard, 60_000);
  await secrets.copy('correct horse');
  assert.equal(board, 'correct horse');
  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(board, 'correct horse');
  t.mock.timers.tick(1);
  await settle();
  assert.equal(board, '', 'the minute is up');
  // Copied again: the time starts again with the second copy.
  await secrets.copy('first');
  t.mock.timers.tick(40_000);
  await secrets.copy('second');
  t.mock.timers.tick(40_000);
  await settle();
  assert.equal(board, 'second');
  t.mock.timers.tick(20_000);
  await settle();
  assert.equal(board, '');
  // The user copied something else meanwhile: that stays.
  await secrets.copy('battery staple');
  board = 'a phone number';
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(board, 'a phone number');
  // At quit the password goes at once; nothing happens when there is none.
  await secrets.copy('on the way out');
  await secrets.clearNow();
  assert.equal(board, '');
  board = 'kept';
  await secrets.clearNow();
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(board, 'kept');
});
