#!/usr/bin/env node
// A stand-in for Xcode's `xcrun simctl`, for the tests of the simulator's drawer (e2e/simulator.spec.ts). No Xcode, no
// device: its devices are a file, its screen a small picture.
//
// MADE FROM THE PROGRAM'S OWN HELP AND ONE REAL LIST (`simctl list devices available -j`, Xcode 27): the shape of the
// list (devices by runtime identifier, each with udid, name, state, isAvailable), what `boot` says of a device that is
// up already, and that `io <device> screenshot --type=<type> -` writes the picture to its output. What it answers when
// no device is booted is made up. It writes a PNG whatever type is asked for.
//
// FAKE_XCRUN_STORE/devices.json holds its devices (one shut-down iPhone when it is not there); every call is written to
// FAKE_XCRUN_STORE/calls.jsonl.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const STORE = process.env.FAKE_XCRUN_STORE;
if (!STORE) {
  process.stderr.write('FAKE_XCRUN_STORE is not set\n');
  process.exit(2);
}
mkdirSync(STORE, { recursive: true });
const args = process.argv.slice(2);
appendFileSync(path.join(STORE, 'calls.jsonl'), `${JSON.stringify({ args })}\n`);
const file = path.join(STORE, 'devices.json');
const devices = existsSync(file)
  ? JSON.parse(readFileSync(file, 'utf8'))
  : { 'com.apple.CoreSimulator.SimRuntime.iOS-27-1': [{ udid: 'B9477D9F-0000-4000-8000-000000000001', name: 'iPhone 18 Pro', state: 'Shutdown', isAvailable: true }] };
const all = () => Object.values(devices).flat();
const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};
// A screen of 40 × 80: paper, with a band of the brand's teal.
const SCREEN = 'iVBORw0KGgoAAAANSUhEUgAAACgAAABQCAIAAADk7aCWAAAATElEQVR42u3VoREAIBAEsdc0SBF0jUZQwveAOUFm1kdu3bMjFRgMBoPBYPBH8JgrEhgMBr/DJgEGg8FgMBgMBoPBYDAYDAaDwWBwoAajBT6yc+u2xgAAAABJRU5ErkJggg==';

if (args[0] !== 'simctl') fail(`xcrun: error: unable to find utility "${args[0]}", not a developer tool or in PATH`, 72);
if (args[1] === 'list' && args.includes('-j')) {
  process.stdout.write(`${JSON.stringify({ devices }, null, 2)}\n`);
  process.exit(0);
}
if (args[1] === 'boot') {
  const device = all().find((one) => one.udid === args[2]);
  if (!device) fail(`Invalid device: ${args[2]}`, 148);
  if (device.state === 'Booted') fail('An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted', 149);
  device.state = 'Booted';
  writeFileSync(file, JSON.stringify(devices, null, 1));
  process.exit(0);
}
if (args[1] === 'io' && args[3] === 'screenshot' && args.at(-1) === '-') {
  const device = all().find((one) => one.udid === args[2]);
  if (!device || device.state !== 'Booted') fail('No devices are booted.', 149);
  process.stdout.write(Buffer.from(SCREEN, 'base64'));
  process.exit(0);
}
fail(`Unknown subcommand: ${args.slice(1).join(' ')}`, 64);
