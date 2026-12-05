import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isExternalUrl, pushExternalUrl, setExternalUrlHandler, urlsInArgv } from '../src/main/external.ts';

test('only web addresses count as external links; argv is filtered the same way', () => {
  assert.equal(isExternalUrl('https://example.com/a?b=c'), true);
  assert.equal(isExternalUrl('http://localhost:3000'), true);
  assert.equal(isExternalUrl('file:///etc/passwd'), false);
  assert.equal(isExternalUrl('javascript:alert(1)'), false);
  assert.equal(isExternalUrl('https://exa mple.com'), false);
  assert.deepEqual(urlsInArgv(['/Applications/Mozel.app/Contents/MacOS/Mozel', '--flag', 'https://a.example/x']), ['https://a.example/x']);
});

test('links queue until a handler is installed, then flow straight through', () => {
  const seen: string[] = [];
  pushExternalUrl('https://one.example/');
  pushExternalUrl('not a url');
  setExternalUrlHandler((url) => seen.push(url));
  pushExternalUrl('https://two.example/');
  assert.deepEqual(seen, ['https://one.example/', 'https://two.example/']);
});
