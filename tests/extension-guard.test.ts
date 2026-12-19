// Who may speak to the extension API of electron-chrome-extensions (src/main/extension-guard.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crxRefusal } from '../src/main/extension-guard.ts';

const A = 'abcdefghijklmnopabcdefghijklmnop';
const B = 'ponmlkjihgfedcbaponmlkjihgfedcba';
const from = (url: string) => ({ url });

test('an extension speaks for itself, from its own pages and its own worker', () => {
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}/popup.html`), [A, 'tabs.query', {}]), null);
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}/`), [A, 'contextMenus.create', { id: 'x' }]), null);
  assert.equal(crxRefusal('crx-add-listener', from(`chrome-extension://${A}/background.html`), [A, 'tabs.onUpdated']), null);
  assert.equal(crxRefusal('crx-remove-listener', from(`chrome-extension://${A}/background.html`), [A, 'tabs.onUpdated']), null);
});

test('a web page, another extension, or nobody in particular is not passed on', () => {
  assert.equal(crxRefusal('crx-msg', from('https://example.com/'), [A, 'cookies.getAll', {}]), 'not sent by that extension');
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${B}/popup.html`), [A, 'cookies.getAll', {}]), 'not sent by that extension');
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}.evil.example/`), [A, 'tabs.query']), 'not sent by that extension');
  assert.equal(crxRefusal('crx-msg', from(`https://evil.example/chrome-extension://${A}/`), [A, 'tabs.query']), 'not sent by that extension');
  assert.equal(crxRefusal('crx-msg', from('mozel://app/index.html'), [A, 'tabs.query']), 'not sent by that extension');
  assert.equal(crxRefusal('crx-msg', from(''), [A, 'tabs.query']), 'not sent by that extension');
  assert.equal(crxRefusal('crx-add-listener', from('https://example.com/'), [A, 'tabs.onUpdated']), 'not sent by that extension');
  for (const bad of [[], [undefined, 'tabs.query'], ['', 'tabs.query'], [7, 'tabs.query'], [`${A}/../${B}`, 'tabs.query'], [A.toUpperCase(), 'tabs.query']]) {
    assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}/`), bad), 'no extension named', JSON.stringify(bad));
  }
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}/`), [A]), 'nothing asked for');
  assert.equal(crxRefusal('crx-msg', from(`chrome-extension://${A}/`), [A, { toString: () => 'tabs.query' }]), 'nothing asked for');
});

test('the package’s own toolbar channel, and any channel it may add, are closed to pages', () => {
  assert.equal(crxRefusal('crx-msg-remote', from(`chrome-extension://${A}/popup.html`), ['persist:web', 'browserAction.getState']), 'not from a page');
  assert.equal(crxRefusal('crx-msg-remote', from('mozel://app/index.html'), ['persist:web', 'browserAction.activate', {}]), 'not from a page');
  assert.equal(crxRefusal('crx-something-new', from(`chrome-extension://${A}/`), [A, 'x']), 'an unknown channel');
});

test('a program on this computer is asked for by a name, never by a path', () => {
  const me = from(`chrome-extension://${A}/background.js`);
  assert.equal(crxRefusal('crx-msg', me, [A, 'runtime.connectNative', 'connection-1', 'com.example.host']), null);
  assert.equal(crxRefusal('crx-msg', me, [A, 'runtime.sendNativeMessage', 'com.example.host', { hello: 1 }]), null);
  for (const bad of ['../../../../tmp/evil', '/etc/passwd', 'com.example/host', 'Com.Example', 'a..b', '.hidden', '', 'x'.repeat(201)]) {
    assert.equal(crxRefusal('crx-msg', me, [A, 'runtime.connectNative', 'connection-1', bad]), 'not the name of a program', bad);
    assert.equal(crxRefusal('crx-msg', me, [A, 'runtime.sendNativeMessage', bad, {}]), 'not the name of a program', bad);
  }
  assert.equal(crxRefusal('crx-msg', me, [A, 'runtime.connectNative', 'connection-1']), 'not the name of a program');
});
