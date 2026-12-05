// The list of downloads at the foot of the left sidebar. A download that starts opens it; opened that way it puts itself
// away about five seconds after the last download in it ended (completed, failed or cancelled), as Chrome's and Safari's
// download bubbles do, so that it does not linger: not while the pointer or the keyboard is in it (then a moment after
// they leave), and not while another download runs. A list opened with the Downloads button stays until it is closed,
// and the button still lists what went. A local server holds each file half sent until the test lets it finish (or
// breaks it off).
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';

let mozel: App;
let server: http.Server;
let site = '';
const held = new Map<string, http.ServerResponse>();
const broken = new Set<string>();
const HALF = 32 * 1024;

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const list = () => mozel.chrome.locator('.sidebar .downloads');
const button = () => mozel.chrome.locator('.sidebar .dock > button[title="Downloads"]');
const row = (name: string) => list().locator('.download', { has: mozel.chrome.locator('.name', { hasText: new RegExp(`^${name}\\.bin$`) }) });

/** Starts a download of `<name>.bin` in a tab behind and waits until the server holds it half sent. */
async function start(name: string): Promise<void> {
  await bridge('item:open-url', { input: `${site}/held.bin?name=${name}`, background: true });
  await expect.poll(() => held.has(name), { timeout: 15_000 }).toBe(true);
  await expect(row(name)).toBeVisible();
}
/** Sends the rest of the file: the download completes and its row offers Show. */
async function finish(name: string): Promise<void> {
  const res = held.get(name)!;
  held.delete(name);
  res.end(Buffer.alloc(HALF, 2));
  await expect(row(name).getByRole('button', { name: 'Show' })).toBeVisible();
}
/** Breaks the connection off and refuses the engine's try to resume it: the download fails. */
async function fail(name: string): Promise<void> {
  const res = held.get(name)!;
  held.delete(name);
  broken.add(name);
  res.destroy();
  await expect(row(name).locator('.meta')).toHaveText('interrupted');
}
/** Cancel in its row, pressed without the pointer or the keyboard going into the list. */
async function cancel(name: string): Promise<void> {
  await row(name).getByRole('button', { name: 'Cancel' }).dispatchEvent('click');
  await expect(row(name).locator('.meta')).toHaveText('cancelled');
}
/** Each test begins with the list put away and the pointer away from the sidebar's foot. */
async function putAway(): Promise<void> {
  await mozel.chrome.mouse.move(400, 300);
  if (await list().isVisible()) await button().click();
  await expect(list()).toBeHidden();
  await mozel.chrome.mouse.move(400, 300);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== '/held.bin') {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const name = url.searchParams.get('name') ?? 'held';
    if (broken.has(name)) {
      res.writeHead(404);
      res.end('gone');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(HALF * 2), 'Content-Disposition': `attachment; filename="${name}.bin"` });
    res.write(Buffer.alloc(HALF, 1));
    held.set(name, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  site = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mozel-dl-close-'));
  await bridge('settings:set', { downloadsDir: folder, askWhereToSave: false });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a list a download opened goes about five seconds after the download completed; the Downloads button still lists it', async () => {
  await putAway();
  await start('first');
  await expect(list()).toBeVisible();
  await finish('first');
  const ended = Date.now();
  // Long enough to see that it is done and to press Show.
  await mozel.chrome.waitForTimeout(3000);
  await expect(list()).toBeVisible();
  await expect(list()).toBeHidden({ timeout: 6000 });
  const after = (Date.now() - ended) / 1000;
  expect(after).toBeGreaterThan(4.5);
  expect(after).toBeLessThan(7.5);
  // Gone from sight, not from the list: the button brings it back, and opened so it stays.
  await button().click();
  await expect(row('first').getByRole('button', { name: 'Show' })).toBeVisible();
  await mozel.chrome.mouse.move(400, 300);
  await mozel.chrome.waitForTimeout(6500);
  await expect(list()).toBeVisible();
  await putAway();
});

test('a download that starts while the list counts down keeps it open; a cancelled one ends the wait like a finished one', async () => {
  await putAway();
  await start('second');
  await finish('second');
  await mozel.chrome.waitForTimeout(3000);
  await start('third');
  // The first countdown would have ended by now.
  await mozel.chrome.waitForTimeout(4500);
  await expect(list()).toBeVisible();
  await cancel('third');
  await mozel.chrome.waitForTimeout(3000);
  await expect(list()).toBeVisible();
  await expect(list()).toBeHidden({ timeout: 6000 });
});

test('a failed download ends the wait like a finished one', async () => {
  await putAway();
  await start('broken');
  await fail('broken');
  await mozel.chrome.waitForTimeout(3000);
  await expect(list()).toBeVisible();
  await expect(list()).toBeHidden({ timeout: 6000 });
});

test('the pointer in the list holds it; it goes a moment after the pointer leaves', async () => {
  await putAway();
  await start('hovered');
  await finish('hovered');
  const box = (await list().boundingBox())!;
  await mozel.chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await mozel.chrome.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2);
  await mozel.chrome.waitForTimeout(7000);
  await expect(list()).toBeVisible();
  await mozel.chrome.mouse.move(400, 300);
  const left = Date.now();
  await expect(list()).toBeHidden({ timeout: 5000 });
  expect(Date.now() - left).toBeGreaterThan(800);
});

test('the keyboard in the list holds it; it goes a moment after the keyboard leaves', async () => {
  await putAway();
  await start('focused');
  await finish('focused');
  const show = row('focused').getByRole('button', { name: 'Show' });
  await show.focus();
  await expect(show).toBeFocused();
  await mozel.chrome.waitForTimeout(7000);
  // Still the same button: the list is not built anew under the keyboard.
  await expect(show).toBeFocused();
  await expect(list()).toBeVisible();
  await mozel.chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(list()).toBeHidden({ timeout: 5000 });
});

test('a list the user opened stays after its download completed', async () => {
  await putAway();
  await button().click();
  await expect(list()).toBeVisible();
  await mozel.chrome.mouse.move(400, 300);
  await start('kept');
  await finish('kept');
  await mozel.chrome.waitForTimeout(7000);
  await expect(list()).toBeVisible();
  await putAway();
});
