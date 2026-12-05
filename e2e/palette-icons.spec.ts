// ⌘T's rows wear the site's own icon where one was seen: a page that showed its icon gives it
// to its rows in History and to its open tab's row, and a site never seen keeps the kind's sign. Not in a private space.
import http from 'node:http';
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';

/** A PNG of one colour (an icon of 16 × 16). */
function solidPng(size: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + size * 3, 0);
  for (let x = 0; x < size; x += 1) row.set([217, 135, 78], 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const overlay = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);

test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.beforeAll(async () => {
  base = `http://127.0.0.1:0`;
  server = http.createServer((req, res) => {
    if (req.url === '/icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(solidPng(16));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Iconic page</title><link rel="icon" href="/icon.png"><p>hello`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-palette-icons-')));
  mozel = await launchMozel(path.join(dir, 'profile'), { args: ['--use-mock-keychain'] });
});

test.afterAll(async () => {
  await mozel?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('a page that showed its icon gives it to its rows in ⌘T; a site never seen keeps the sign', async () => {
  await bridge('item:open-url', { input: `${base}/iconic`, background: false });
  // The tab has its icon (as a data address) once the page has shown it.
  await expect.poll(async () => Object.values(((await bridge('state:get')) as { items: Record<string, { kind: string; favicon?: string | null }> }).items).some((item) => item.kind === 'web' && (item.favicon ?? '').startsWith('data:image/')), { timeout: 15_000 }).toBe(true);
  await menuCommand(mozel, 'New Tab');
  await expect(overlay().locator('.palette input')).toBeFocused();
  await overlay().keyboard.type('Iconic');
  const rows = overlay().locator('.result', { hasText: 'Iconic page' });
  await expect(rows.first()).toBeVisible();
  // Every row of the site (its open tab, its history) wears the icon.
  await expect(rows.locator('.ico img.site-icon').first()).toHaveAttribute('src', /^data:image\//);
  expect(await rows.locator('.ico img.site-icon').count()).toBe(await rows.count());
  // An address never seen: the kind's sign.
  await overlay().keyboard.press('Meta+A');
  await overlay().keyboard.type('example.invalid');
  await expect(overlay().locator('.result').first()).toContainText('example.invalid');
  await expect(overlay().locator('.result').first().locator('.ico img')).toHaveCount(0);
  await overlay().keyboard.press('Escape');
});
