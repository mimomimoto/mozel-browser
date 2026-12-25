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
  // What mounts a disk or runs what it names is never handed to the system, typed or pressed (Chrome's list, and two more).
  for (const url of ['afp://server/share', 'disk://server/x.dmg', 'DISKS://server/x.dmg', 'shell:AppsFolder', 'vbscript:msgbox', 'ms-msdt:/id', 'search-ms:query=x']) {
    assert.equal(decideNavigation(url).action, 'deny', url);
    assert.equal(decidePopup(url), 'deny', url);
    assert.equal(decideFrameNavigation(url), 'deny', url);
  }
  assert.deepEqual(decideNavigation('zoommtg://zoom.us/join?x=1'), { action: 'external', scheme: 'zoommtg' });
});

test('what a page made itself (blob:) is shown to the page that made it, and to nobody else', () => {
  const invoice = 'blob:https://shop.example/0b9f0a5e-6c1f-4d5e-9a57-2f1a1b7d8c11';
  // Its own page asks, or a frame of the page that is of its origin.
  assert.deepEqual(decideNavigation(invoice, 'https://shop.example/orders', ['https://shop.example']), { action: 'allow' });
  assert.equal(decidePopup(invoice, 'https://news.example/', ['https://news.example', 'https://shop.example']), 'adopt');
  // An empty window that page opened and then sends there.
  assert.deepEqual(decideNavigation(invoice, 'about:blank', ['https://shop.example']), { action: 'allow' });
  // Another site, another port, another scheme of the same host; Mozel itself (the address field, a state file).
  for (const askers of [['https://evil.example'], ['https://shop.example:8443'], ['http://shop.example'], ['null'], []]) {
    assert.equal(decideNavigation(invoice, 'https://shop.example/orders', askers).action, 'deny', askers.join());
    assert.equal(decidePopup(invoice, 'https://shop.example/orders', askers), 'deny', askers.join());
  }
  assert.equal(decideNavigation(invoice).action, 'deny');
  // Of a page with no origin of its own, of an agent's page, of Mozel's own; and a page's own words as an address.
  for (const [url, asker] of [['blob:null/0b9f0a5e', 'null'], ['blob:mozel-page://0123456789abcdef0123456789abcdef/0b9f', 'mozel-page://0123456789abcdef0123456789abcdef'], ['blob:mozel://app/0b9f', 'mozel://app'], ['blob:file:///0b9f', 'file://'], ['data:text/html,<h1>x</h1>', 'https://shop.example']] as const) {
    assert.equal(decideNavigation(url, undefined, [asker]).action, 'deny', url);
  }
});

test('popups: empty and http(s) adopted, external schemes prompt, the rest denied', () => {
  assert.equal(decidePopup(''), 'adopt');
  assert.equal(decidePopup('about:blank'), 'adopt');
  assert.equal(decidePopup('https://accounts.example/oauth'), 'adopt');
  assert.equal(decidePopup('mailto:x@y'), 'external');
  assert.equal(decidePopup('javascript:void(0)'), 'deny');
  assert.equal(decidePopup('file:///x'), 'deny');
});

test('an extension’s page leads to the extension’s other pages; a web page or another extension does not', () => {
  const one = `chrome-extension://${'abcd'.repeat(8)}`;
  const settings = `${one}/options.html#/general`;
  assert.deepEqual(decideNavigation(settings, `${one}/popup.html`, [one]), { action: 'allow' });
  assert.equal(decidePopup(settings, `${one}/popup.html`, [one]), 'adopt');
  // A window that page has just opened: it has no address yet, and its opener asks.
  assert.deepEqual(decideNavigation(settings, '', [one]), { action: 'allow' });
  for (const askers of [[`chrome-extension://${'dcba'.repeat(8)}`], ['https://site.example'], [`${one}.example`], ['null'], []]) {
    assert.equal(decideNavigation(settings, 'https://site.example/', askers).action, 'deny', askers.join());
    assert.equal(decidePopup(settings, 'https://site.example/', askers), 'deny', askers.join());
  }
  assert.equal(decideNavigation(settings).action, 'deny');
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
  for (const url of ['file:///etc/passwd', 'mozel://app/index.html', 'chrome://gpu', 'devtools://devtools/bundled/inspector.html', 'javascript:alert(1)', 'view-source:https://example.com', 'chrome-extension://abcdefgh/page.html', 'about:config', 'not a url', '']) {
    assert.equal(decideFrameNavigation(url), 'deny', url);
  }
  // Only another app can open these: asked about (main/tabs.ts), never loaded.
  for (const url of ['zoommtg://join', 'mailto:someone@example.com']) assert.equal(decideFrameNavigation(url), 'external', url);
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
