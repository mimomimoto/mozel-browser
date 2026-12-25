// The log of requests for a security key (src/main/key-trace.ts): lines with their time in the profile's `logs`, its
// owner's only, and a file that starts over before it grows large.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createKeyTrace, howAsked } from '../src/main/key-trace.ts';
import { readKeyOptions, toBase64url } from '../src/shared/webauthn-request.ts';

test('each line stands with its time, in a file only its owner reads; a long one is cut', () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'mozel-key-trace-'));
  const trace = createKeyTrace(userData);
  trace('#1 get by the page');
  trace(`#1 ${'x'.repeat(2_000)}`);
  const file = path.join(userData, 'logs', 'security-keys.log');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^\d{4}-\d\d-\d\dT[\d:.]+Z #1 get by the page$/);
  assert.ok(lines[1]!.length < 700);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  // Another start of the app writes on.
  createKeyTrace(userData)('#1 again');
  assert.equal(readFileSync(file, 'utf8').trimEnd().split('\n').length, 3);
});

test('how a request was asked: its shape, and nothing that says whose it is', () => {
  const id = toBase64url(new Uint8Array(32).fill(7));
  const get = readKeyOptions({ kind: 'get', challenge: toBase64url(new Uint8Array(8)), rpId: 'bank.example', allow: [{ id, transports: ['usb', 'nfc'] }, { id, transports: ['usb'] }], uv: 'preferred', appid: 'https://bank.example/u2f', extensions: ['appid', 'bankSays', 'prf'], timeout: 60_000 });
  const line = howAsked({ kind: 'get', uv: 'preferred', framed: false, topOrigin: null, options: get }, true);
  assert.equal(line, 'get by the page: verification preferred, 2 accounts (nfc+usb), extensions appid+prf+1 unknown, challenge of 8 bytes, timeout 60000');
  const create = readKeyOptions({ kind: 'create', challenge: toBase64url(new Uint8Array(32)), rp: { id: null, name: 'Bank' }, user: { id, name: 'ana@bank.example', displayName: 'Ana' }, algs: [-7], exclude: [], residentKey: 'preferred', uv: 'required', attestation: 'direct', attachment: null, credProps: false, protection: null, enforceProtection: false, extensions: [], timeout: null });
  assert.equal(howAsked({ kind: 'create', uv: 'required', framed: true, topOrigin: 'https://shop.example', options: create }, false), 'create in a frame of another site: verification required, 0 accounts (anywhere), extensions none, challenge of 32 bytes, timeout none, passkey preferred, attestation direct, attachment any, not held');
  assert.equal(howAsked({ kind: 'get', uv: 'required', framed: true, topOrigin: null, options: null }, false), 'get in a frame: verification required; the rest could not be read');
});

test('a file that has grown large starts over; one that cannot be written stops nothing', () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'mozel-key-trace-'));
  const file = path.join(userData, 'logs', 'security-keys.log');
  createKeyTrace(userData)('#1 first');
  writeFileSync(file, 'y'.repeat(99_990));
  createKeyTrace(userData)('#2 after');
  assert.match(readFileSync(file, 'utf8'), /^\S+ #2 after\n$/);
  writeFileSync(path.join(userData, 'not a folder'), '');
  assert.doesNotThrow(() => createKeyTrace(path.join(userData, 'not a folder'))('#3 nowhere'));
});
