// A page an agent showed through its host, drawn in the conversation: the rules it is served with, and that nothing
// on the chrome page's session is given to it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FRAME_PAGE_CSP, PAGE_CSP, fromAgentPage } from '../src/main/pages.ts';
import { frameHeight } from '../src/shared/t3-thread.ts';

test('a framed page keeps every rule of a page in a tab, and only the chrome page may frame it', () => {
  assert.equal(FRAME_PAGE_CSP, PAGE_CSP.replace("frame-ancestors 'none'", 'frame-ancestors mozel://app'));
  assert.match(FRAME_PAGE_CSP, /connect-src 'none'/);
  assert.match(FRAME_PAGE_CSP, /frame-src 'none'/);
  assert.doesNotMatch(FRAME_PAGE_CSP, /https?:/);
});

test('the chrome page frames Mozel’s own page scheme and nothing else', () => {
  for (const file of ['src/renderer/index.html', 'src/renderer/conversation.html']) {
    const csp = /content="([^"]+)"/.exec(readFileSync(file, 'utf8'))![1]!;
    assert.match(csp, /(^|; )frame-src mozel-page:(;|$)/, file);
  }
  const header = readFileSync('src/main/protocol.ts', 'utf8');
  assert.match(header, /"frame-src mozel-page:"/);
  assert.equal((header.match(/frame-src/g) ?? []).length, 1);
});

test('an agent’s page is told from the chrome page by its address', () => {
  assert.equal(fromAgentPage('mozel-page://0123/a.html'), true);
  assert.equal(fromAgentPage('MOZEL-PAGE://x/'), true);
  assert.equal(fromAgentPage('mozel://app/index.html'), false);
  assert.equal(fromAgentPage(undefined), false);
});

test('the height T3 asks for is kept within what a turn can hold', () => {
  assert.equal(frameHeight(900), '#900');
  assert.equal(frameHeight(40), '#120');
  assert.equal(frameHeight(5000), '#1200');
  assert.equal(frameHeight('900'), '');
  assert.equal(frameHeight(undefined), '');
});

test('a page’s key outlives the run when a store is given, so a tab brought back finds its page', async () => {
  const { PageRoots } = await import('../src/main/pages.ts');
  let saved: Record<string, unknown> = {};
  const store = { load: () => saved, save: (keys: Record<string, unknown>) => void (saved = { ...keys }) };
  const first = new PageRoots(store);
  const address = first.address('/tmp/frames/abc', 'page.html');
  const key = new URL(address).host;
  assert.match(key, /^[0-9a-f]{32}$/);
  // The next run reads the keys back: the same address serves the same folder.
  const next = new PageRoots(store);
  assert.equal(next.root(key), '/tmp/frames/abc');
  assert.equal(next.address('/tmp/frames/abc', 'page.html'), address);
  // What is not a key or not an absolute folder is not taken.
  const odd = new PageRoots({ load: () => ({ nothex: '/tmp/x', ['a'.repeat(32)]: 'relative/path' }), save: () => undefined });
  assert.equal(odd.root('nothex'), undefined);
  assert.equal(odd.root('a'.repeat(32)), undefined);
  // Without a store a key does not outlive the run, as before.
  assert.equal(new PageRoots().root(key), undefined);
});
