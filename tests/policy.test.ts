import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideFrameNavigation, decideNavigation, decidePermission, decidePopup, isRememberable } from '../src/main/policy.ts';

test('navigation: http(s) and about:blank allowed; dangerous schemes denied; others external', () => {
  assert.deepEqual(decideNavigation('https://example.com/'), { action: 'allow' });
  assert.deepEqual(decideNavigation('http://localhost:3000/'), { action: 'allow' });
  assert.deepEqual(decideNavigation('about:blank'), { action: 'allow' });
  for (const url of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'blob:https://x/uuid',
    'mozel://app/index.html',
    'devtools://devtools/bundled/inspector.html',
    'chrome://settings',
    'about:config',
    'not a url',
  ]) {
    assert.equal(decideNavigation(url).action, 'deny', url);
  }
  assert.deepEqual(decideNavigation('mailto:a@b.c'), { action: 'external', scheme: 'mailto' });
  assert.deepEqual(decideNavigation('zoommtg://zoom.us/join?x=1'), { action: 'external', scheme: 'zoommtg' });
});

test('popups: empty and http(s) adopted, external schemes prompt, the rest denied', () => {
  assert.equal(decidePopup(''), 'adopt');
  assert.equal(decidePopup('about:blank'), 'adopt');
  assert.equal(decidePopup('https://accounts.example/oauth'), 'adopt');
  assert.equal(decidePopup('mailto:x@y'), 'external');
  assert.equal(decidePopup('javascript:void(0)'), 'deny');
  assert.equal(decidePopup('file:///x'), 'deny');
});

test('permissions: a short allow list, an ask list, deny by default', () => {
  assert.equal(decidePermission('fullscreen'), 'allow');
  assert.equal(decidePermission('clipboard-sanitized-write'), 'allow');
  assert.equal(decidePermission('media'), 'ask');
  assert.equal(decidePermission('geolocation'), 'ask');
  assert.equal(decidePermission('notifications'), 'ask');
  for (const p of ['hid', 'usb', 'serial', 'nfc', 'payment-handler', 'storage-access', 'unknown', 'made-up']) {
    assert.equal(decidePermission(p), 'deny', p);
  }
  assert.equal(isRememberable('geolocation'), true);
  assert.equal(isRememberable('display-capture'), false);
});

test('a frame inside a page shows web addresses and what the page itself made; nothing else', () => {
  for (const url of ['https://example.com/embed', 'http://example.com/', 'data:text/html,<p>x</p>', 'blob:https://example.com/1b0e-4c', 'about:blank', 'about:srcdoc', 'about:blank#top']) {
    assert.equal(decideFrameNavigation(url), 'allow', url);
  }
  for (const url of ['file:///etc/passwd', 'mozel://app/index.html', 'chrome://gpu', 'devtools://devtools/bundled/inspector.html', 'javascript:alert(1)', 'view-source:https://example.com', 'zoommtg://join', 'mailto:someone@example.com', 'about:config', 'not a url', '']) {
    assert.equal(decideFrameNavigation(url), 'deny', url);
  }
});

test('a page an agent made: its scheme is shown in a tab, never in a frame, and each folder has a key of its own', async () => {
  assert.deepEqual(decideNavigation('mozel-page://0123456789abcdef0123456789abcdef/report.html'), { action: 'allow' });
  assert.equal(decideFrameNavigation('mozel-page://0123456789abcdef0123456789abcdef/report.html'), 'deny');
  const { PageRoots, PAGE_CSP } = await import('../src/main/pages.ts');
  const roots = new PageRoots();
  const first = roots.address('/work/atlas', 'out/report one.html');
  assert.match(first, /^mozel-page:\/\/[0-9a-f]{32}\/out\/report%20one\.html$/);
  // The same folder keeps its key; another folder gets another; a key names only its folder.
  const key = new URL(first).host;
  assert.equal(new URL(roots.address('/work/atlas', 'index.html')).host, key);
  assert.notEqual(new URL(roots.address('/work/other', 'index.html')).host, key);
  assert.equal(roots.root(key), '/work/atlas');
  assert.equal(roots.root('0'.repeat(32)), undefined);
  // Nothing goes out from such a page.
  assert.match(PAGE_CSP, /connect-src 'none'/);
  assert.match(PAGE_CSP, /frame-src 'none'/);
  assert.match(PAGE_CSP, /form-action 'none'/);
  assert.doesNotMatch(PAGE_CSP, /https?:/);
});
