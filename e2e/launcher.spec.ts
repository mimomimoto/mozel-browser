// ⌘T as the way in to new things: the empty field's row of four tiles (Terminal, Board, Quick Chat, Agent) one ↓
// away, the recent things of every kind under it, Return on an empty field doing nothing; a kind's word ("te") lifting
// its new thing to row 2; words that read as a sentence asked in a new quick chat (on the stand-in for T3 Code's
// server); the search engine's suggestions, three at most, after the new and the open things (answered by a stand-in
// in the service session, so nothing leaves this machine). Every key is counted (⌘T is one).
// Pictures of the palette go into LAUNCHER_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchMozel, menuCommand, paletteShown, pairT3, startServer, t3Env, typeAddress, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let server: { url: string; close: () => Promise<void> };
const SHOTS = process.env['LAUNCHER_SHOTS'] ?? '';

interface Snap {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[] }>;
  items: Record<string, { id: string; kind: string; title: string; url?: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = () => bridge('state:get') as Promise<Snap>;
const front = async () => {
  const s = await snap();
  const id = s.spaces.find((one) => one.id === s.activeSpaceId)!.activeItemId;
  return id ? s.items[id]! : null;
};
const count = async (kind: string) => Object.values((await snap()).items).filter((item) => item.kind === kind).length;
const overlay = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
const shown = (): Promise<boolean> => paletteShown(mozel);

/** The presses of one way to a thing: ⌘T is one, each letter one, each arrow and Return one. */
class Presses {
  n = 0;
  async open(): Promise<void> {
    await menuCommand(mozel, 'New Tab');
    this.n += 1;
    await expect(overlay().locator('.palette input')).toBeFocused();
    // The empty field's answer is drawn (its tiles) before a key acts on it.
    await expect(overlay().locator('.lt-tile')).toHaveCount(4);
  }
  async type(words: string): Promise<void> {
    await overlay().keyboard.type(words, { delay: 5 });
    this.n += [...words].length;
    await expect(overlay().locator('.result').first()).toContainText(words);
  }
  async press(key: string): Promise<void> {
    await overlay().keyboard.press(key);
    this.n += 1;
  }
}

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-launcher-')));
  server = await startServer({
    '/hn': '<title>Hacker News</title><p>News',
    '/electron-45': '<title>Electron 45 release notes</title><p>Notes',
  });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake);
  // The search engine's suggestions, answered here: six for any words (the palette shows three).
  await mozel.app.evaluate(({ session }) => {
    session.fromPartition('service').protocol.handle('https', (request) => {
      const q = new URL(request.url).searchParams.get('q') ?? '';
      return new Response(JSON.stringify([q, [1, 2, 3, 4, 5, 6].map((n) => `${q} idea ${n}`)]), { headers: { 'content-type': 'application/json' } });
    });
  });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await server?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the empty field: four tiles, then recent things; Return does nothing; ⌘T ↓ ↓ ↩ opens the last page from the history', async () => {
  // Two pages visited, then closed: they are the history's.
  for (const [page, title] of [['hn', 'Hacker News'], ['electron-45', 'Electron 45 release notes']] as const) {
    const { itemId } = (await bridge('item:open-url', { input: `${server.url}/${page}` })) as { itemId: string };
    await expect.poll(async () => (await snap()).items[itemId]?.title, { timeout: 10_000 }).toBe(title);
    await bridge('item:close', { itemId });
  }
  const p = new Presses();
  await p.open();
  await expect(overlay().locator('.lt-tile .lt-word')).toHaveText(['Terminal', 'Board', 'Quick Chat', 'Agent']);
  const rows = overlay().locator('.result');
  await expect(rows.first().locator('.title')).toHaveText('Electron 45 release notes');
  expect(await rows.count()).toBeLessThanOrEqual(6);
  // No band stands anywhere: nothing is chosen.
  await expect(overlay().locator('.selected')).toHaveCount(0);
  if (SHOTS) await overlay().screenshot({ path: path.join(SHOTS, 'launcher-empty-light.png') });
  // Return on the empty field: nothing opens, the palette stays.
  const before = Object.keys((await snap()).items).length;
  await overlay().keyboard.press('Enter');
  await overlay().waitForTimeout(400);
  expect(Object.keys((await snap()).items).length).toBe(before);
  expect(await shown()).toBe(true);
  // ↓ takes the first tile; ↓ again the first recent row; ↩ opens it.
  await p.press('ArrowDown');
  await expect(overlay().locator('.lt-tile.selected .lt-word')).toHaveText('Terminal');
  await p.press('ArrowDown');
  await expect(overlay().locator('.result.selected .title')).toHaveText('Electron 45 release notes');
  await p.press('Enter');
  await expect.poll(async () => (await front())?.url).toBe(`${server.url}/electron-45`);
  expect(p.n).toBe(4);
});

test('rows that appear under a resting pointer are not chosen; a pointer that moves chooses the row under it', async () => {
  const p = new Presses();
  await p.open();
  const row = overlay().locator('.result').first();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // The pointer is seen over the row without having moved there (Chromium's mousemove when content appears under it).
  await row.dispatchEvent('mousemove', { screenX: 400, screenY: 300, clientX: at.x, clientY: at.y });
  await row.dispatchEvent('mousemove', { screenX: 400, screenY: 300, clientX: at.x, clientY: at.y });
  await expect(overlay().locator('.selected')).toHaveCount(0);
  // It moves: the row under it is chosen.
  await row.dispatchEvent('mousemove', { screenX: 403, screenY: 301, clientX: at.x + 3, clientY: at.y + 1 });
  await expect(row).toHaveClass(/\bselected\b/);
  await overlay().keyboard.press('Escape');
});

test('⌘T ↓ ↩ opens a new terminal (3 presses)', async () => {
  const terminals = await count('terminal');
  const p = new Presses();
  await p.open();
  await p.press('ArrowDown');
  await p.press('Enter');
  await expect.poll(() => count('terminal')).toBe(terminals + 1);
  await expect.poll(async () => (await front())?.kind).toBe('terminal');
  expect(p.n).toBe(3);
});

test('"te" lifts New Terminal to row 2: ⌘T t e ↓ ↩ opens one (5 presses)', async () => {
  const terminals = await count('terminal');
  const p = new Presses();
  await p.open();
  await p.type('te');
  const rows = overlay().locator('.result');
  await expect(rows.nth(0).locator('.title')).toHaveText('Search for “te”');
  await expect(rows.nth(1).locator('.title')).toHaveText('New Terminal');
  // Enter's row is chosen as soon as words are typed (an address bar's).
  await expect(overlay().locator('.result.selected .title')).toHaveText('Search for “te”');
  if (SHOTS) await overlay().screenshot({ path: path.join(SHOTS, 'launcher-te-light.png') });
  await p.press('ArrowDown');
  await p.press('Enter');
  await expect.poll(() => count('terminal')).toBe(terminals + 1);
  expect(p.n).toBe(5);
});

test('an open terminal by its words: ⌘T n p ↓ ↩ (5 presses)', async () => {
  const s = await snap();
  const terminal = Object.values(s.items).find((item) => item.kind === 'terminal')!;
  await bridge('item:rename', { itemId: terminal.id, title: 'npm run dev — site' });
  const p = new Presses();
  await p.open();
  await p.type('np');
  await expect(overlay().locator('.result').nth(1).locator('.title')).toHaveText('npm run dev — site');
  await p.press('ArrowDown');
  await p.press('Enter');
  await expect.poll(async () => (await front())?.id).toBe(terminal.id);
  expect(p.n).toBe(5);
});

test('the Agent tile: ⌘T ↓ → → → ↩ opens the desk where a project is chosen, the keyboard in its field (6 presses)', async () => {
  const p = new Presses();
  await p.open();
  await p.press('ArrowDown');
  await p.press('ArrowRight');
  await p.press('ArrowRight');
  await p.press('ArrowRight');
  await expect(overlay().locator('.lt-tile.selected .lt-word')).toHaveText('Agent');
  await p.press('Enter');
  const prompt = mozel.chrome.locator('.task-prompt');
  await expect(prompt).toBeFocused();
  expect(p.n).toBe(6);
  await mozel.chrome.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
});

test('a sentence: "Ask in a new Quick Chat" stands on row 2, and ↓ ↩ starts a quick chat with the words as its first message', async () => {
  const words = 'what to cook this weekend';
  const launches = fake.commands.filter((one) => one['type'] === 'launchThread').length;
  const p = new Presses();
  await p.open();
  await p.type(words);
  const ask = overlay().locator('.result').nth(1);
  await expect(ask.locator('.title')).toHaveText('Ask in a new Quick Chat');
  await expect(ask.locator('.subtitle')).toHaveText(`“${words}”`);
  if (SHOTS) await overlay().screenshot({ path: path.join(SHOTS, 'launcher-sentence-light.png') });
  await p.press('ArrowDown');
  await p.press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'launchThread').length, { timeout: 15_000 }).toBe(launches + 1);
  const launched = fake.commands.filter((one) => one['type'] === 'launchThread').at(-1)!;
  // The words first, as typed; what a quick chat is rides after them as Mozel's own record, a hidden link to it (the
  // bubble shows the words alone; see quick-chat-tab.spec.ts).
  const first = launched['initialMessage'] as { text: string; context?: { records: Array<{ kind: string; label: string }> } };
  expect(first.text.split('\n')[0]).toBe(words);
  // After the words: what a quick chat is, and that it runs in Mozel (docs/decisions/0018-mozel-mcp.md), each a hidden
  // link of Mozel's own.
  expect(first.text.slice(words.length).trim()).toMatch(/^\[Quick chat\]\(t3-context:\/\/v1\/mozel-quick\/[^)]+\)\n\n\[Mozel\]\(t3-context:\/\/v1\/mozel-about\/[^)]+\)$/);
  expect(first.context?.records.map((record) => [record.kind, record.label])).toEqual([['mozel-quick', 'Quick chat'], ['mozel-about', 'Mozel']]);
  expect(launched['projectId']).toBe(fake.scratch()!.projectId);
  expect(p.n).toBe(1 + words.length + 2);
  // Its conversation comes to the front.
  await expect.poll(async () => (await front())?.kind, { timeout: 15_000 }).toBe('agent');
});

test('the last quick chat from the recent things: ⌘T ↓ ↓ ↩ (4 presses)', async () => {
  const chat = (await front())!;
  expect(chat.kind).toBe('agent');
  // Something else in front (a terminal), so that the quick chat is the most recent thing not in front.
  const terminal = Object.values((await snap()).items).find((item) => item.kind === 'terminal')!;
  await bridge('item:activate', { itemId: terminal.id });
  const p = new Presses();
  await p.open();
  await expect(overlay().locator('.result').first().locator('.subtitle')).toHaveText('Quick chat');
  await p.press('ArrowDown');
  await p.press('ArrowDown');
  await p.press('Enter');
  await expect.poll(async () => (await front())?.id).toBe(chat.id);
  expect(p.n).toBe(4);
});

test('suggestions: three at most, after the new things and the open things', async () => {
  const p = new Presses();
  await p.open();
  await p.type('te');
  const rows = overlay().locator('.result');
  await expect(rows.filter({ has: overlay().locator('.subtitle', { hasText: /^Suggestion$/ }) })).toHaveCount(3);
  const subtitles = await rows.locator('.subtitle').allTextContents();
  const titles = await rows.locator('.title').allTextContents();
  const firstSuggestion = subtitles.indexOf('Suggestion');
  const lastOpen = subtitles.map((s, i) => (s.startsWith('Switch to') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  expect(titles.indexOf('New Terminal')).toBe(1);
  expect(firstSuggestion).toBeGreaterThan(lastOpen);
  expect(titles.slice(firstSuggestion, firstSuggestion + 3)).toEqual(['te idea 1', 'te idea 2', 'te idea 3']);
  await overlay().keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
});

test('⌘L still opens an address in this tab', async () => {
  const { itemId } = (await bridge('item:open-url', { input: `${server.url}/hn` })) as { itemId: string };
  await expect.poll(async () => (await front())?.id).toBe(itemId);
  const before = Object.keys((await snap()).items).length;
  await typeAddress(mozel, `${server.url}/electron-45`);
  await expect.poll(async () => (await snap()).items[itemId]?.url).toBe(`${server.url}/electron-45`);
  expect(Object.keys((await snap()).items).length).toBe(before);
});

test('pictures in light and dark, and every word at 4.5 to 1 or more', async () => {
  for (const scheme of ['light', 'dark'] as const) {
    await bridge('palette:run', { mode: 'new', action: { kind: 'command', command: scheme === 'dark' ? 'theme-dark' : 'theme-light' } });
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    for (const words of ['', 'te', 'what to cook this weekend']) {
      await menuCommand(mozel, 'New Tab');
      const page = overlay();
      await page.emulateMedia({ colorScheme: scheme });
      await expect(page.locator('.palette input')).toBeFocused();
      await expect(page.locator('.lt-tile')).toHaveCount(4);
      if (words) {
        await page.keyboard.type(words, { delay: 2 });
        await expect(page.locator('.result').first()).toContainText(words);
      }
      if (words === 'te') await expect(page.locator('.result .subtitle', { hasText: /^Suggestion$/ })).toHaveCount(3);
      // Something chosen, so that the band's words are read too.
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(300);
      const name = words === '' ? 'empty' : words === 'te' ? 'te' : 'sentence';
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `launcher-${name}-${scheme}-final.png`) });
      const read = await wordsOnGlass(page, '.palette', BEHIND_GROUNDS[scheme]);
      expect(read.lines, `${scheme} ${name}: lines read`).toBeGreaterThan(4);
      expect(read.low, `${scheme} ${name}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
      await page.keyboard.press('Escape');
      await expect.poll(shown).toBe(false);
    }
  }
  await bridge('palette:run', { mode: 'new', action: { kind: 'command', command: 'theme-system' } });
});
