// The iOS Simulator beside a conversation (src/shared/simulator.ts, src/main/simulator.ts), against a stand-in for
// Xcode's xcrun (e2e/fixtures/fake-xcrun.mjs): no Xcode, no device.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Simulator } from '../src/main/simulator.ts';
import { pictureType, runtimeName, simDevicesFrom } from '../src/shared/simulator.ts';

const A = 'B9477D9F-0000-4000-8000-000000000001';
const B = 'B9477D9F-0000-4000-8000-000000000002';

test('the iPhones and iPads simctl lists: the running first, then the newest runtime, then by name; nothing else', () => {
  const list = simDevicesFrom({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-18-0': [{ udid: B, name: 'iPhone 16', state: 'Booted', isAvailable: true }],
      'com.apple.CoreSimulator.SimRuntime.iOS-27-1': [
        { udid: A, name: 'iPhone 18 Pro', state: 'Shutdown', isAvailable: true },
        { udid: 'C9477D9F-0000-4000-8000-000000000003', name: 'iPad Air', state: 'Shutdown', isAvailable: true },
        { udid: 'D9477D9F-0000-4000-8000-000000000004', name: 'Gone', state: 'Shutdown', isAvailable: false },
        { udid: 'not-a-udid', name: 'Odd', state: 'Shutdown' },
      ],
      'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ udid: 'E9477D9F-0000-4000-8000-000000000005', name: 'Watch', state: 'Booted' }],
    },
  });
  assert.deepEqual(
    list.map((device) => [device.name, device.runtime, device.booted]),
    [
      ['iPhone 16', 'iOS 18.0', true],
      ['iPad Air', 'iOS 27.1', false],
      ['iPhone 18 Pro', 'iOS 27.1', false],
    ],
  );
  assert.deepEqual(simDevicesFrom(null), []);
  assert.deepEqual(simDevicesFrom({ devices: 'x' }), []);
  assert.equal(runtimeName('com.apple.CoreSimulator.SimRuntime.iOS-27-1'), 'iOS 27.1');
  assert.equal(pictureType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(pictureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(pictureType(Buffer.from('<svg>')), null);
});

test('simctl is asked for its devices, a device is started on a press (one up already is fine), and its screen is a picture', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-xcrun-')));
  const program = path.join(base, 'xcrun');
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-xcrun.mjs')}" "$@"\n`);
  chmodSync(program, 0o755);
  const store = path.join(base, 'store');
  const sim = new Simulator({ program: () => Promise.resolve(program), environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_XCRUN_STORE: store }) });
  const listed = await sim.devices();
  assert.ok(listed.ok);
  assert.deepEqual(listed.list.map((device) => [device.name, device.booted]), [['iPhone 18 Pro', false]]);
  await assert.rejects(sim.frame(A), /No devices are booted/);
  await sim.boot(A);
  await sim.boot(A);
  const frame = await sim.frame(A);
  assert.equal(frame.mediaType, 'image/png');
  assert.equal(Buffer.from(frame.data, 'base64').length, 133);
  await assert.rejects(sim.frame('A; touch owned'), /Not a device of simctl/);
  await assert.rejects(sim.boot('../x'), /Not a device of simctl/);
  const calls = readFileSync(path.join(store, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { args: string[] }).args);
  assert.deepEqual(calls, [
    ['simctl', 'list', 'devices', 'available', '-j'],
    ['simctl', 'io', A, 'screenshot', '--type=jpeg', '-'],
    ['simctl', 'boot', A],
    ['simctl', 'boot', A],
    ['simctl', 'io', A, 'screenshot', '--type=jpeg', '-'],
  ]);
  // No Xcode: said so.
  const none = new Simulator({ program: () => Promise.resolve(null), environment: () => Promise.resolve({}) });
  assert.deepEqual(await none.devices(), { ok: false, message: 'Xcode’s simctl is not on this Mac: install Xcode with the iOS platform' });
});
