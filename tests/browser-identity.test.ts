// shared/browser-identity.ts: what pages and the network are told about the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptLanguages, brandsHeader, lowEntropyHints, plainUserAgent, sendsClientHints } from '../src/shared/browser-identity.ts';

test('the plain user agent is Chromium\'s reduced form, without the tokens of Electron and the app', () => {
  const given = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mozel/0.1.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36';
  assert.equal(plainUserAgent(given), 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  // Windows and Linux forms, and one already plain, which stays unchanged.
  assert.equal(plainUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) mozel/0.1.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36'), 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  const plain = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
  assert.equal(plainUserAgent(plain), plain);
});

test('client hints go where Chromium sends them: secure origins and this machine, nowhere else', () => {
  for (const url of ['https://example.com/', 'wss://example.com/socket', 'http://localhost:3000/', 'http://app.localhost/', 'http://127.0.0.1:8080/x', 'http://[::1]:5000/']) assert.equal(sendsClientHints(url), true, url);
  for (const url of ['http://example.com/', 'http://192.168.1.2/', 'file:///tmp/a.html', 'mozel://chrome/index.html', 'chrome-extension://abc/page.html', 'data:text/html,x', 'not an address', '']) assert.equal(sendsClientHints(url), false, url);
});

test('the brands and platform are written as Chromium writes the headers', () => {
  const brands = [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }];
  assert.equal(brandsHeader(brands), '"Not:A-Brand";v="8", "Chromium";v="156"');
  assert.deepEqual(lowEntropyHints({ brands, mobile: false, platform: 'macOS' }), {
    'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"',
  });
  // A quote cannot end a value early.
  assert.equal(brandsHeader([{ brand: 'a"b', version: '1\\' }]), '"ab";v="1"');
});

test('the languages asked for are the page\'s list: well-formed tags, each once', () => {
  assert.equal(acceptLanguages(['en-US', 'en-GB', 'ja-JP']), 'en-US,en-GB,ja-JP');
  assert.equal(acceptLanguages(['en-US', 'EN-us', 'fr', 'not a tag', 'x;q=1', '']), 'en-US,fr');
  assert.equal(acceptLanguages([]), '');
});
