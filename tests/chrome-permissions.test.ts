// What the chrome session gives (src/main/chrome-permissions.ts): Mozel's own page alone, the clipboard and, while a
// dictation listens, the microphone; every other document on the session nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeCheckGranted, chromeRequestGranted } from '../src/main/chrome-permissions.ts';

const yes = () => true;
const no = () => false;

test('a request: the clipboard for Mozel’s own page only; the microphone only while it listens; never the camera', () => {
  assert.equal(chromeRequestGranted('clipboard-read', 'mozel://app/index.html', [], no), true);
  assert.equal(chromeRequestGranted('clipboard-sanitized-write', 'mozel://app/ask.html', [], no), true);
  for (const other of ['mozel-page://0123456789abcdef0123456789abcdef/a.html', 'about:blank', 'about:srcdoc', 'data:text/html,x', 'blob:mozel://app/1', 'https://example.com/', 'mozel://application/', 'mozel://app.example.com/', '', undefined]) {
    assert.equal(chromeRequestGranted('clipboard-read', other, [], yes), false, `nothing for ${String(other)}`);
  }
  assert.equal(chromeRequestGranted('media', 'mozel://app/index.html', ['audio'], yes), true);
  assert.equal(chromeRequestGranted('media', 'mozel://app/index.html', ['audio'], no), false);
  assert.equal(chromeRequestGranted('media', 'mozel://app/index.html', ['video'], yes), false);
  assert.equal(chromeRequestGranted('media', 'mozel://app/index.html', ['audio', 'video'], yes), false);
  for (const permission of ['notifications', 'geolocation', 'openExternal', 'fullscreen', 'display-capture']) assert.equal(chromeRequestGranted(permission, 'mozel://app/index.html', [], yes), false, permission);
});

test('a check: the same, by the origin and the frame’s address; a sandboxed frame’s opaque origin gets nothing', () => {
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'mozel://app/index.html', undefined, no), true);
  assert.equal(chromeCheckGranted('clipboard-sanitized-write', 'mozel://app', undefined, undefined, no), true);
  assert.equal(chromeCheckGranted('clipboard-read', 'null', 'mozel-page://0123456789abcdef0123456789abcdef/a.html', undefined, yes), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'about:blank', undefined, yes), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel://app', 'data:text/html,x', undefined, yes), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'null', undefined, undefined, yes), false);
  assert.equal(chromeCheckGranted('clipboard-read', 'mozel-page://0123456789abcdef0123456789abcdef', undefined, undefined, yes), false);
  assert.equal(chromeCheckGranted('media', 'mozel://app', 'mozel://app/index.html', undefined, yes), true);
  assert.equal(chromeCheckGranted('media', 'mozel://app', 'mozel://app/index.html', 'audio', no), false);
  assert.equal(chromeCheckGranted('media', 'mozel://app', 'mozel://app/index.html', 'video', yes), false);
  assert.equal(chromeCheckGranted('geolocation', 'mozel://app', 'mozel://app/index.html', undefined, yes), false);
});
