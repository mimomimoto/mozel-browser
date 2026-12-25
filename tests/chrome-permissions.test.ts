// What the chrome session grants (src/main/chrome-permissions.ts): to Mozel's own page only, the clipboard; never a
// microphone or a camera; to every other document on the session, nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeCheckGranted, chromeDeviceGranted, chromeRequestGranted } from '../src/main/chrome-permissions.ts';

test('a request: the clipboard for Mozel’s own page only; never the microphone or the camera', () => {
  assert.equal(chromeRequestGranted('clipboard-read', 'mozel://app/index.html'), true);
  assert.equal(chromeRequestGranted('clipboard-sanitized-write', 'mozel://app/ask.html'), true);
  for (const other of ['mozel-page://0123456789abcdef0123456789abcdef/a.html', 'about:blank', 'about:srcdoc', 'data:text/html,x', 'blob:mozel://app/1', 'https://example.com/', 'mozel://application/', 'mozel://app.example.com/', '', undefined]) {
    assert.equal(chromeRequestGranted('clipboard-read', other), false, `nothing for ${String(other)}`);
  }
  for (const permission of ['media', 'notifications', 'geolocation', 'openExternal', 'fullscreen', 'display-capture']) assert.equal(chromeRequestGranted(permission, 'mozel://app/index.html'), false, permission);
});

test('a check: the same, by the origin and the frame’s address; a sandboxed frame’s opaque origin gets nothing', () => {
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'mozel://app/index.html'), true);
  assert.equal(chromeCheckGranted('clipboard-sanitized-write', 'mozel://app', undefined), true);
  assert.equal(chromeCheckGranted('clipboard-read', 'null', 'mozel-page://0123456789abcdef0123456789abcdef/a.html'), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'about:blank'), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'data:text/html,x'), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'null', undefined), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel-page://0123456789abcdef0123456789abcdef', undefined), false);
  for (const permission of ['media', 'geolocation']) assert.equal(chromeCheckGranted(permission, 'mozel://app', 'mozel://app/index.html'), false, permission);
});

test('a security key’s FIDO interface: for Mozel’s own pages only, and nothing else of any device', () => {
  const key = { collections: [{ usagePage: 0xf1d0, usage: 1 }] };
  const keyboard = { collections: [{ usagePage: 0x01, usage: 6 }] };
  assert.equal(chromeCheckGranted('hid', 'mozel://app', 'mozel://app/index.html'), true);
  assert.equal(chromeCheckGranted('hid', 'mozel-page://0123456789abcdef0123456789abcdef', undefined), false, 'not an agent’s page');
  assert.equal(chromeDeviceGranted({ deviceType: 'hid', origin: 'mozel://app', device: key }), true);
  assert.equal(chromeDeviceGranted({ deviceType: 'hid', origin: 'mozel://app', device: keyboard }), false, 'a key’s keyboard interface is not given');
  assert.equal(chromeDeviceGranted({ deviceType: 'hid', origin: 'https://bank.example', device: key }), false);
  assert.equal(chromeDeviceGranted({ deviceType: 'hid', origin: 'mozel-page://0123456789abcdef0123456789abcdef', device: key }), false);
  assert.equal(chromeDeviceGranted({ deviceType: 'usb', origin: 'mozel://app', device: key }), false);
  assert.equal(chromeDeviceGranted({ deviceType: 'hid', origin: 'mozel://app', device: null }), false);
});
