// The card store (src/main/cards.ts): the number and the name sealed, the list readable, no security
// code anywhere, the file its owner's. The Keychain is a stand-in here: no test opens the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CardStore, type Sealer } from '../src/main/cards.ts';

/** A stand-in for safeStorage: reversible, and plainly not the plain text. */
const sealer = (available = true): Sealer & { opened: number } => {
  const s = {
    opened: 0,
    available: () => available,
    seal: (plain: string) => `sealed:${Buffer.from(plain, 'utf8').toString('base64').split('').reverse().join('')}`,
    open: (sealed: string) => {
      s.opened += 1;
      return Buffer.from(sealed.slice('sealed:'.length).split('').reverse().join(''), 'base64').toString('utf8');
    },
  };
  return s;
};

const store = async (seal = sealer()) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-cards-'));
  const file = path.join(dir, 'cards.json');
  let changed = 0;
  const cards = new CardStore({ file, sealer: seal, onChanged: () => (changed += 1) });
  await cards.load();
  return { cards, file, changed: () => changed, seal };
};

test('a saved card: sealed on disk, listed by its network and last four, opened only when asked', async () => {
  const { cards, file, changed, seal } = await store();
  const entry = await cards.save({ number: '4242 4242 4242 4242', name: 'Mina Sato', expMonth: 12, expYear: 2034, nickname: 'Work' });
  assert.deepEqual({ brand: entry.brand, last4: entry.last4, expMonth: entry.expMonth, expYear: entry.expYear, nickname: entry.nickname }, { brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2034, nickname: 'Work' });
  assert.equal(changed(), 1);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /4242424242424242|4242 4242|Mina|Sato/, 'neither the number nor the name can be read in the file');
  assert.doesNotMatch(text, /cvc|cvv|csc|security/i);
  assert.match(text, /"last4": ?"4242"/);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  // The list never carries the number or the name.
  assert.deepEqual(Object.keys(cards.list()[0]!).sort(), ['brand', 'expMonth', 'expYear', 'id', 'last4', 'nickname', 'updatedAt']);
  assert.equal(seal.opened, 0, 'listing opens nothing');
  assert.deepEqual(cards.reveal(entry.id), { number: '4242424242424242', name: 'Mina Sato' });
  assert.equal(seal.opened, 1);
  // Read again from the file: the same.
  const again = new CardStore({ file, sealer: seal, onChanged: () => undefined });
  await again.load();
  assert.deepEqual(again.list(), cards.list());
  assert.deepEqual(again.reveal(entry.id), { number: '4242424242424242', name: 'Mina Sato' });
});

test('only a card number is kept as one; an update keeps its place; a removed card is gone from the file', async () => {
  const { cards, file } = await store();
  await assert.rejects(cards.save({ number: '4242 4242 4242 4241', name: '', expMonth: 1, expYear: 2030 }), /not a card number/);
  await assert.rejects(cards.save({ number: '1234', name: '', expMonth: 1, expYear: 2030 }), /not a card number/);
  const first = await cards.save({ number: '5555555555554444', name: '', expMonth: 13, expYear: 1999 });
  assert.deepEqual([first.brand, first.expMonth, first.expYear], ['Mastercard', 0, 0], 'an expiry that is none is not kept');
  const updated = await cards.save({ number: '5555555555554444', name: 'Mina', expMonth: 5, expYear: 2031 }, first.id);
  assert.equal(updated.id, first.id);
  assert.equal(cards.list().length, 1);
  assert.deepEqual(cards.opened(), [{ id: first.id, number: '5555555555554444', name: 'Mina', expMonth: 5, expYear: 2031 }]);
  await cards.remove(first.id);
  assert.deepEqual(cards.list(), []);
  assert.doesNotMatch(await readFile(file, 'utf8'), /4444/);
});

test('without the Keychain nothing is kept; a file that was tampered with is read as data', async () => {
  const locked = await store(sealer(false));
  assert.equal(locked.cards.available(), true, 'assumed until the first real use: nothing is opened at start');
  await assert.rejects(locked.cards.save({ number: '4242424242424242', name: '', expMonth: 1, expYear: 2030 }), /Encryption is not available/);
  assert.equal(locked.cards.available(), false);
  const { file, seal } = await store();
  await writeFile(file, JSON.stringify({ version: 1, cards: [{ id: 'x', brand: '<img>', last4: '42a2', secret: 's' }, { id: 'y', brand: 'Visa', last4: '4242', expMonth: 99, expYear: 'soon', nickname: 'n'.repeat(90), secret: seal.seal('{"number":"4242424242424242","name":""}') }, null] }));
  const read = new CardStore({ file, sealer: seal, onChanged: () => undefined });
  await read.load();
  assert.deepEqual(read.list().map((c) => [c.id, c.brand, c.last4, c.expMonth, c.expYear, c.nickname.length]), [['y', 'Visa', '4242', 0, 0, 40]]);
});
