// Which profile folder a build uses (src/main/profile.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSealsCookies, chooseProfile, SEALED_MARK } from '../src/main/profile.ts';

const standard = path.join('/Users/someone/Library/Application Support', 'Mozel');
const withMark = (file: string): boolean => file === path.join(standard, SEALED_MARK);
const without = (): boolean => false;

test('a build that cannot read sealed cookies never opens a profile that holds them', () => {
  // Nothing sealed yet: a build from source and a packaged one share the profile.
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: false, exists: without }), { dir: standard, beside: false });
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: true, exists: without }), { dir: standard, beside: false });
  // A sealing build has used it: it goes on there; a build from source keeps a folder of its own.
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: true, exists: withMark }), { dir: standard, beside: false });
  assert.deepEqual(chooseProfile({ explicit: null, standard, sealsCookies: false, exists: withMark }), { dir: `${standard} Dev`, beside: true });
  // A folder that was named is used as it is, sealed or not.
  assert.deepEqual(chooseProfile({ explicit: '/tmp/trial', standard, sealsCookies: false, exists: () => true }), { dir: '/tmp/trial', beside: false });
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
