// Which profile folder a build uses (src/main/profile.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSealsCookies, carryOver, chooseProfile, FORMER_NAMES, lockIsLive, rebase, SEALED_MARK } from '../src/main/profile.ts';

const standard = path.join('/Users/someone/Library/Application Support', 'Mozel');
const withMark = (file: string): boolean => file === path.join(standard, SEALED_MARK);
const without = (): boolean => false;

test('a build that cannot read sealed cookies never opens a profile that holds them', () => {
  // Nothing was sealed yet: a build from source and a packaged one share the profile, as before.
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: false, exists: without }), { dir: standard, beside: false });
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: true, exists: without }), { dir: standard, beside: false });
  // A sealing build has used it: it goes on there; a build from source keeps a folder of its own.
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: true, exists: withMark }), { dir: standard, beside: false });
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: false, exists: withMark }), { dir: `${standard} Dev`, beside: true });
  // A folder that was named is used as it is, sealed or not.
  assert.deepEqual(chooseProfile({ explicit: '/tmp/trial', standard, sealsCookies: false, exists: () => true }), { dir: '/tmp/trial', beside: false });
});

test('a profile left under the former name moves to the new one, once, unless it is sealed or in use', () => {
  const former = path.join(path.dirname(standard), FORMER_NAMES[0]!);
  assert.deepEqual(FORMER_NAMES, ['Muv', 'MIMO']);
  const on = (...present: string[]) => (file: string): boolean => present.includes(file);
  const free = (): boolean => false;
  const empty = (): boolean => false;
  // The former profile and the one beside it move.
  // (Electron has made the new standard folder, empty, by then.)
  assert.deepEqual(carryOver({ standard, exists: on(former, `${former} Dev`, standard), holds: empty, held: free }), {
    moves: [{ from: former, to: standard }, { from: `${former} Dev`, to: `${standard} Dev` }],
    waiting: null,
  });
  // Nothing to carry, or carried before (the new folder holds a profile): nothing moves.
  assert.deepEqual(carryOver({ standard, exists: on(), holds: empty, held: free }), { moves: [], waiting: null });
  assert.deepEqual(carryOver({ standard, exists: on(former, standard), holds: (dir) => dir === standard, held: free }), { moves: [], waiting: null });
  // Sealed by a packaged build: its key is under the former name, so it stays for the former app.
  assert.deepEqual(carryOver({ standard, exists: on(former, path.join(former, SEALED_MARK)), holds: empty, held: free }), { moves: [], waiting: null });
  // Held by a running copy of the former app: not moved; this run waits on it where it is.
  assert.deepEqual(carryOver({ standard, exists: on(former, `${former} Dev`), holds: empty, held: (dir) => dir === former }), {
    moves: [{ from: `${former} Dev`, to: `${standard} Dev` }],
    waiting: former,
  });
});

test('of the profiles of two former names the later one moves, and the older one only where no later one can', () => {
  const [later, older] = FORMER_NAMES.map((name) => path.join(path.dirname(standard), name)) as [string, string];
  const on = (...present: string[]) => (file: string): boolean => present.includes(file);
  const free = (): boolean => false;
  const empty = (): boolean => false;
  // Both are there: the later name's moves, the older stays where it is.
  assert.deepEqual(carryOver({ standard, exists: on(later, older), holds: empty, held: free }), { moves: [{ from: later, to: standard }], waiting: null });
  // Only the older one is there (the app was not opened under the name between): it moves.
  assert.deepEqual(carryOver({ standard, exists: on(older, `${older} Dev`), holds: empty, held: free }), {
    moves: [{ from: older, to: standard }, { from: `${older} Dev`, to: `${standard} Dev` }],
    waiting: null,
  });
  // The later one was sealed by a packaged build: it stays for that build, and the older one moves.
  assert.deepEqual(carryOver({ standard, exists: on(later, path.join(later, SEALED_MARK), older), holds: empty, held: free }), { moves: [{ from: older, to: standard }], waiting: null });
  // The later one is held by a running copy: nothing moves for it, also not the older one in its place.
  assert.deepEqual(carryOver({ standard, exists: on(later, older), holds: empty, held: (dir) => dir === later }), { moves: [], waiting: later });
  // Each of the two folders by itself: the standard one from the later name, the one beside it from the older.
  assert.deepEqual(carryOver({ standard, exists: on(later, `${older} Dev`), holds: empty, held: free }), {
    moves: [{ from: later, to: standard }, { from: `${older} Dev`, to: `${standard} Dev` }],
    waiting: null,
  });
});

test('a profile lock is live while the process it names is', () => {
  assert.equal(lockIsLive('MacBook.local-82503', (pid) => pid === 82503), true);
  assert.equal(lockIsLive('MacBook.local-82503', () => false), false);
  assert.equal(lockIsLive(null, () => true), false);
  assert.equal(lockIsLive('nonsense', () => true), false);
});

test('paths inside the moved profile move with it; others stay', () => {
  const former = path.join(path.dirname(standard), FORMER_NAMES[0]!);
  const kept = { entries: [{ path: path.join(former, 'extensions-store', 'abc', '1.0'), enabled: true }, { path: '/Users/someone/ext', enabled: false }], notesDir: former, beside: `${former} Dev`, n: 3, none: null };
  assert.deepEqual(rebase(kept, former, standard), {
    entries: [{ path: path.join(standard, 'extensions-store', 'abc', '1.0'), enabled: true }, { path: '/Users/someone/ext', enabled: false }],
    notesDir: standard,
    // A sibling whose name only begins with the former one's is not inside it.
    beside: `${former} Dev`,
    n: 3,
    none: null,
  });
});

test('a build says whether it seals cookies in its package.json; one from source says nothing', () => {
  assert.equal(buildSealsCookies('{"name":"mozel","mozel":{"sealsCookies":true}}'), true);
  assert.equal(buildSealsCookies('{"name":"mozel","mozel":{"sealsCookies":false}}'), false);
  assert.equal(buildSealsCookies('{"name":"mozel"}'), false);
  assert.equal(buildSealsCookies('{"name":"mozel","mozel":{"sealsCookies":"yes"}}'), false);
  assert.equal(buildSealsCookies('not json'), false);
  assert.equal(buildSealsCookies('null'), false);
  assert.equal(buildSealsCookies(null), false);
});
