import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blobMaker, displayHost, fileNameOf, hasSavedLogin, originOf, resolveAddressInput, schemeOf, searchHome } from '../src/shared/url.ts';

test('resolveAddressInput: urls, hosts, localhost, ips, searches', () => {
  assert.equal(resolveAddressInput('https://example.com/a'), 'https://example.com/a');
  assert.equal(resolveAddressInput('  example.com  '), 'https://example.com');
  assert.equal(resolveAddressInput('docs.example.co.jp/path?q=1'), 'https://docs.example.co.jp/path?q=1');
  assert.equal(resolveAddressInput('localhost:3000'), 'http://localhost:3000');
  assert.equal(resolveAddressInput('localhost'), 'http://localhost');
  assert.equal(resolveAddressInput('127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
  assert.equal(resolveAddressInput('http:example.com'), 'http://example.com');
  assert.equal(resolveAddressInput('about:blank'), 'about:blank');
  assert.equal(resolveAddressInput(''), '');
});

test('resolveAddressInput: anything else becomes a search', () => {
  assert.equal(resolveAddressInput('electron security'), 'https://www.google.com/search?q=electron%20security');
  assert.equal(resolveAddressInput('what is 1.5 + 2'), 'https://www.google.com/search?q=what%20is%201.5%20%2B%202');
  assert.equal(resolveAddressInput('mozel'), 'https://www.google.com/search?q=mozel');
  assert.equal(resolveAddressInput('foo', 'https://s.example/?q=%s'), 'https://s.example/?q=foo');
});

test('resolveAddressInput: non-http schemes are passed through for the policy to judge', () => {
  assert.equal(resolveAddressInput('mailto:a@b.c'), 'mailto:a@b.c');
  assert.equal(resolveAddressInput('file:///etc/passwd'), 'file:///etc/passwd');
});

test('searchHome: the engine\'s own page from its template; a template that is not an address falls back to the engine', () => {
  assert.equal(searchHome(), 'https://www.google.com/');
  assert.equal(searchHome('https://www.google.com/search?q=%s'), 'https://www.google.com/');
  assert.equal(searchHome('http://127.0.0.1:4000/find?q=%s&x=1'), 'http://127.0.0.1:4000/');
  assert.equal(searchHome('not an address %s'), 'https://www.google.com/');
  assert.equal(searchHome('javascript:alert(%s)'), 'https://www.google.com/');
});

test('what a page made itself goes by the page that made it', () => {
  const made = 'blob:https://shop.example/0b9f0a5e-6c1f-4d5e-9a57-2f1a1b7d8c11';
  assert.equal(blobMaker(made), 'https://shop.example');
  assert.equal(blobMaker('blob:http://127.0.0.1:4000/0b9f'), 'http://127.0.0.1:4000');
  for (const other of ['https://shop.example/', 'blob:null/0b9f', 'blob:file:///0b9f', 'blob:mozel://app/0b9f', 'data:text/html,x', '']) assert.equal(blobMaker(other), null, other);
  assert.equal(displayHost(made), 'shop.example');
  assert.equal(originOf(made), 'https://shop.example');
  assert.equal(originOf('blob:null/0b9f'), 'blob:');
});

test('displayHost shows host only, keeps http visible, keeps punycode', () => {
  assert.equal(displayHost('https://example.com/path?x=1'), 'example.com');
  assert.equal(displayHost('http://example.com/'), 'http://example.com');
  assert.equal(displayHost('https://xn--80ak6aa92e.com/'), 'xn--80ak6aa92e.com');
  assert.equal(displayHost('about:blank'), 'about:blank');
  assert.equal(displayHost('not a url'), 'not a url');
});

test('originOf and schemeOf', () => {
  assert.equal(originOf('https://a.example:8443/x'), 'https://a.example:8443');
  assert.equal(originOf('mailto:x@y'), 'mailto:');
  assert.equal(originOf('garbage'), 'unknown');
  assert.equal(schemeOf('HTTPS://x'), 'https');
  assert.equal(schemeOf('no-scheme'), null);
});

test('hasSavedLogin: the host, a host under it or one it is under; not another site that ends the same', () => {
  assert.equal(hasSavedLogin('https://www.example.com/login', ['example.com']), true);
  assert.equal(hasSavedLogin('https://accounts.example.com/', ['example.com']), true);
  assert.equal(hasSavedLogin('https://example.com/', ['accounts.example.com']), true);
  assert.equal(hasSavedLogin('https://notexample.com/', ['example.com']), false);
  assert.equal(hasSavedLogin('https://example.com/', []), false);
  assert.equal(hasSavedLogin('not a url', ['example.com']), false);
});

test('what a page without a title of its own is called: the file it is; a page of a site has none', () => {
  assert.equal(fileNameOf('https://example.com/reports/quarter%20three.pdf?download=1#page=2'), 'quarter three.pdf');
  assert.equal(fileNameOf('http://127.0.0.1:4000/data.json'), 'data.json');
  assert.equal(fileNameOf(`mozel-page://${'0'.repeat(32)}/reports/summary.html`), 'summary.html');
  for (const url of ['https://example.com/', 'https://example.com/index.html', 'https://example.com/view.php?id=4', 'https://example.com/pdf/report', 'https://example.com/.well-known', 'https://example.com/%E0%A4%A.pdf', 'about:blank', 'not an address']) assert.equal(fileNameOf(url), null, url);
});
