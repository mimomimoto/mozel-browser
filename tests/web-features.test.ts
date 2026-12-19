// shared/web-features.ts: what Mozel starts Chromium without, because it has no dialog for it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importableSettings } from '../src/main/settings-import.ts';
import { addToSwitch, FEATURES_WITHOUT_DIALOG } from '../src/shared/web-features.ts';

test('pages are not offered the browser\'s own sign-in (not a setting); WebAuthn is, with Mozel\'s card', () => {
  assert.deepEqual(FEATURES_WITHOUT_DIALOG, ['FedCm']);
});

test('a switch that is already set keeps what it names', () => {
  assert.equal(addToSwitch('', ['FedCm', 'WebAuth']), 'FedCm,WebAuth');
  assert.equal(addToSwitch('Notifications', ['FedCm']), 'Notifications,FedCm');
  assert.equal(addToSwitch(' FedCm , Notifications ', ['FedCm', 'WebAuth']), 'FedCm,Notifications,WebAuth');
});

test('a settings file that is imported does not change what pages are offered', () => {
  assert.deepEqual(importableSettings({ securityKeys: true }), { patch: {}, left: ['securityKeys'] });
  assert.deepEqual(importableSettings({ browserSignIn: true }), { patch: {}, left: ['browserSignIn'] });
});
