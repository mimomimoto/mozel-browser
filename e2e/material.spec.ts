// The glass Mozel is made of (docs/decisions/0008-one-glass.md): one frosted
// glass in the colours of the space in front, everywhere, with nothing to choose but how much of the
// desktop shows through. The window is clear behind it from the start (macOS); Settings offers the
// share and nothing else; the glass takes the open space's colour as soon as it changes; the
// terminal stands on it; and with every kind of colour, in both appearances, every word of the
// sidebar keeps its contrast.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN, openShare } from '../src/shared/material.ts';
import { launchMozel, menuCommand, namedKeys, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';
const MAC = process.platform === 'darwin';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const onRoot = (): Promise<{ material: string | null; blur: boolean; see: string }> =>
  mozel.chrome.evaluate(() => ({ material: document.documentElement.dataset['material'] ?? null, blur: document.documentElement.classList.contains('blur'), see: document.documentElement.style.getPropertyValue('--mat-see') }));
/** Sets how much shows through and waits until the page has it. */
const share = async (through: number): Promise<void> => {
  await bridge('settings:set', { material: { through } });
  await expect.poll(async () => (await onRoot()).see).toBe(String(through / 100));
};
const activeSpace = async (): Promise<string> => ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
const openTab = async (url: string): Promise<void> => {
  await bridge('item:open-url', { input: url, background: false });
  await expect.poll(() => mozel.app.evaluate(({ webContents }, page) => webContents.getAllWebContents().some((candidate) => candidate.getURL() === page && !candidate.isLoading()), url)).toBe(true);
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(1) || 'page';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>${name}</title><body style="font:16px system-ui;margin:48px"><h1>${name}</h1></body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  // Something of every kind of text in the sidebar: favorites, tabs, a folder with its count, bookmarks in a folder.
  for (const name of ['mail', 'news']) await bridge('favorite:add', { url: `${base}/${name}`, title: name });
  const opened: string[] = [];
  for (const name of ['paper', 'figures', 'notes']) opened.push(((await bridge('item:open-url', { input: `${base}/${name}`, background: true })) as { itemId: string }).itemId);
  const { groupId } = (await bridge('group:create', { itemId: opened[0], name: 'Research' })) as { groupId: string };
  await bridge('group:add', { itemId: opened[1], groupId });
  for (const [name, folder] of [['docs', 'Reading'], ['paper', 'Reading'], ['pulls', null]] as const) await bridge('bookmark:add', { url: `${base}/${name}`, title: name, folder });
  await openTab(`${base}/front`);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the window is glass from the start, clear behind it on macOS; Settings offers how much shows through, 10 to 100 %, and nothing else; the share is there again after a restart', async () => {
  const { chrome } = mozel;
  expect(await onRoot()).toEqual({ material: 'glass', blur: MAC, see: String(DEFAULT_MATERIAL.through / 100) });
  // The window gave up its own colour (Electron reads a clear window back as black): what shows where the page is clear is the system's blur of the desktop.
  const background = (): Promise<string> => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.getBackgroundColor());
  if (MAC) await expect.poll(background).toBe('#000000');
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  // No tiles, no light, no Window blur: one row for the share (on macOS; elsewhere a word that the glass stands on its colour).
  await expect(chrome.locator('.material-tile')).toHaveCount(0);
  for (const gone of [/^Moving light$/, /^Window blur$/]) await expect(chrome.locator('.setting-row > .label', { hasText: gone })).toHaveCount(0);
  const row = chrome.locator('.setting-row', { has: chrome.locator('.label', { hasText: /^Shows through$/ }) });
  await expect(row).toHaveCount(MAC ? 1 : 0);
  // While the window is clear nothing on the page has a backdrop filter. With one (even on the layer of this panel),
  // Chromium stops clearing what it draws on: the sidebar shows nothing of the desktop while Settings stands open, and
  // keeps the rows of the frame before under the new ones.
  expect(await chrome.evaluate(() => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).backdropFilter !== 'none').map((el) => el.className))).toEqual([]);
  expect(await namedKeys(chrome)).toEqual([]);
  if (MAC) {
    // The whole range can be chosen.
    await expect(row.locator('input')).toHaveValue(String(DEFAULT_MATERIAL.through));
    await share(THROUGH_MAX);
    await expect(row.locator('input')).toHaveValue(String(THROUGH_MAX));
  }
  await chrome.locator('.dock button[title="Settings"]').click();
  await share(70);
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  mozel = await launchMozel(userData);
  expect(await onRoot()).toEqual({ material: 'glass', blur: MAC, see: '0.7' });
  await share(DEFAULT_MATERIAL.through);
});

test('the glass takes the open space\'s colour as soon as it changes, its own hue and no more; pale with ink by day, the palette\'s own by night', async () => {
  const { chrome } = mozel;
  const spaceId = await activeSpace();
  /** The mean colour of the sidebar's bare left margin, from a picture of it: red, green, blue. */
  const ground = async (): Promise<number[]> => {
    const png = (await chrome.screenshot({ clip: { x: 2, y: 400, width: 4, height: 40 } })).toString('base64');
    return chrome.evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d')!;
      // Laid on white: a clear page is clear in the picture too, and its colour is what the glass adds.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(img, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c += 1) sum[c] = sum[c]! + pixels[i + c]!;
      return sum.map((value) => Math.round(value / (pixels.length / 4)));
    }, png);
  };
  const spread = (rgb: number[]): number => Math.max(...rgb) - Math.min(...rgb);
  await chrome.mouse.move(900, 400);
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  // A grey dyes nothing.
  await bridge('space:colours', { spaceId, colour: '#555555' });
  await expect.poll(async () => spread(await ground())).toBeLessThan(12);
  // Teal: green and blue stand over red. Nothing was opened again for it.
  await bridge('space:colours', { spaceId, colour: '#237a7a' });
  await expect.poll(async () => (await ground()).map((value, index, rgb) => value - rgb[0]!).slice(1).every((over) => over > 8)).toBe(true);
  // Plum, from the space's own menu: red and blue over green.
  await bridge('space:colour', { spaceId, colour: '#94487f' });
  await expect.poll(async () => ((rgb) => rgb[0]! - rgb[1]! > 8 && rgb[2]! - rgb[1]! > 4)(await ground())).toBe(true);
  // By day the glass is pale and carries ink, whatever the colour.
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'light' });
  await bridge('space:colours', { spaceId, colour: '#f6dbe1' });
  await expect.poll(() => chrome.evaluate(() => document.documentElement.hasAttribute('data-mat-ink'))).toBe(true);
  const ink = (await chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar .item .label')!).color)).match(/[\d.]+/g)!.map(Number);
  expect(Math.max(...ink.slice(0, 3))).toBeLessThan(ink[0]! <= 1 ? 0.4 : 100);
  await bridge('space:colours', { spaceId, colour: '#237a7a' });
  await expect.poll(() => chrome.evaluate(() => document.documentElement.hasAttribute('data-mat-ink'))).toBe(true);
  // In the dark appearance the same glass is the palette's own, with light words.
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await expect.poll(() => chrome.evaluate(() => document.documentElement.hasAttribute('data-mat-ink'))).toBe(false);
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await bridge('space:colours', { spaceId, colour: null });
});

test('both sidebars are the same glass, grain and all; their edge shows a line only under the pointer', async () => {
  const { chrome } = mozel;
  // Every layer and ground of the two, as computed: the left had lost its grain to the right.
  const same = await chrome.evaluate(() => {
    const left = document.querySelector('.app > .sidebar:not(.sidebar-right)')!;
    const right = document.querySelector('.app > .sidebar-right')!;
    const ground = (el: Element) => { const before = getComputedStyle(el, '::before'); return [before.backgroundColor, before.backgroundImage, getComputedStyle(el).backgroundColor]; };
    return { grain: [!!left.querySelector(':scope > .mat-layers > .mat-grain'), !!right.querySelector(':scope > .mat-layers > .mat-grain')], ground: JSON.stringify(ground(left)) === JSON.stringify(ground(right)) };
  });
  expect(same).toEqual({ grain: [true, true], ground: true });
  const edge = chrome.locator('.app > .sidebar:not(.sidebar-right) > .sidebar-resizer');
  const line = () => edge.evaluate((el) => getComputedStyle(el, '::after').opacity);
  await chrome.mouse.move(700, 400);
  await expect.poll(line).toBe('0');
  await edge.hover();
  await expect.poll(line).toBe('1');
  await chrome.mouse.move(700, 400);
  await expect.poll(line).toBe('0');
});

test('the ground is plain glass with no light on it at any share, and Shows through changes only its alpha', async () => {
  test.setTimeout(240_000);
  const { chrome } = mozel;
  await chrome.mouse.move(700, 400);
  /**
   * The bare ground of both sidebars (every part of them hidden, and the stage's), photographed with its transparency and
   * laid over the darker of the grounds macOS draws behind the window, in cells of 24 px (the grain averages out):
   * `across`, the most the ground differs at one height across both sidebars (a pool of light does); `spread`, the most
   * it differs anywhere, in L*; `alpha`, how much of the ground there is.
   */
  const ground = async (behind: string): Promise<{ across: number; spread: number; alpha: number }> => {
    const hide = await chrome.addStyleTag({ content: '.app > .sidebar > :not(.mat-layers), .content > * { visibility: hidden !important; } .sidebar, .content { text-shadow: none !important; }' });
    await chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const png = (await chrome.screenshot()).toString('base64');
    await hide.evaluate((node) => (node as Element).remove());
    return chrome.evaluate(
      async ([data, under]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(img, 0, 0);
        const k = img.naturalWidth / innerWidth;
        const back = [1, 3, 5].map((i) => parseInt(under.slice(i, i + 2), 16));
        const lstar = (rgb: number[]): number => {
          const lin = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
          const y = 0.2126 * lin(rgb[0]!) + 0.7152 * lin(rgb[1]!) + 0.0722 * lin(rgb[2]!);
          return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (y * 24389) / 27;
        };
        const cell = Math.round(24 * k);
        const rows: number[][] = [];
        let alphaSum = 0;
        let alphaCount = 0;
        for (const side of document.querySelectorAll('.app > .sidebar')) {
          const box = side.getBoundingClientRect();
          // Clear of the edges by 8 px: the window's corners, the line along the top.
          const x0 = Math.round((box.left + 8) * k);
          const y0 = Math.round((box.top + 8) * k);
          const across = Math.floor(((box.width - 16) * k) / cell);
          const down = Math.floor(((box.height - 16) * k) / cell);
          const pixels = context.getImageData(x0, y0, across * cell, down * cell).data;
          for (let row = 0; row < down; row += 1) {
            rows[row] ??= [];
            for (let col = 0; col < across; col += 1) {
              const sum = [0, 0, 0];
              for (let y = row * cell; y < (row + 1) * cell; y += 1)
                for (let x = col * cell; x < (col + 1) * cell; x += 1) {
                  const i = (y * across * cell + x) * 4;
                  const a = pixels[i + 3]! / 255;
                  for (let c = 0; c < 3; c += 1) sum[c] = sum[c]! + pixels[i + c]! * a + back[c]! * (1 - a);
                  alphaSum += a;
                  alphaCount += 1;
                }
              rows[row]!.push(lstar(sum.map((value) => value / (cell * cell))));
            }
          }
        }
        const all = rows.flat();
        return { across: Math.max(...rows.map((row) => Math.max(...row) - Math.min(...row))), spread: Math.max(...all) - Math.min(...all), alpha: alphaSum / alphaCount };
      },
      [png, behind] as const,
    );
  };
  const readings: Record<string, { across: number; spread: number; alpha: number }> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [name, colour] of [['own', null], ['teal', '#237a7a'], ['plum', '#94487f']] as const) {
      await bridge('space:colours', { spaceId: await activeSpace(), colour });
      for (const through of [THROUGH_MIN, DEFAULT_MATERIAL.through, THROUGH_MAX]) {
        await share(through);
        // Colours ease for a moment after a change: read once the ground stands still.
        let before = '';
        await expect
          .poll(async () => {
            const now = await chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!, '::before').backgroundImage);
            const still = now === before;
            before = now;
            return still;
          }, { intervals: [350] })
          .toBe(true);
        readings[`${scheme} ${name} ${through}`] = await ground(BEHIND_GROUNDS[scheme][0]);
      }
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await bridge('space:colours', { spaceId: await activeSpace(), colour: null });
  await share(DEFAULT_MATERIAL.through);
  console.log(`ground ${JSON.stringify(Object.fromEntries(Object.entries(readings).map(([key, value]) => [key, [value.across, value.spread, value.alpha].map((n) => Number(n.toFixed(2)))])))}`);
  const all = JSON.stringify(readings, null, 1);
  for (const [key, value] of Object.entries(readings)) {
    // No spots: at every height the ground is the same across the window (the pools left up to 19 L* by night).
    expect(value.across, `${key}\n${all}`).toBeLessThan(1.5);
    // No light anywhere: the ground is one colour from top to bottom (no pools of light).
    expect(value.spread, `${key}\n${all}`).toBeLessThan(1.5);
  }
  if (!MAC) return;
  for (const scheme of ['dark', 'light'] as const) {
    for (const name of ['own', 'teal', 'plum']) {
      const at = (through: number) => readings[`${scheme} ${name} ${through}`]!;
      // The setting is the ground's alpha: less of it as more shows through.
      expect(at(THROUGH_MIN).alpha, `${scheme} ${name}\n${all}`).toBeGreaterThan(at(DEFAULT_MATERIAL.through).alpha + 0.1);
      expect(at(DEFAULT_MATERIAL.through).alpha, `${scheme} ${name}\n${all}`).toBeGreaterThan(at(THROUGH_MAX).alpha + 0.1);
    }
  }
});

test('a terminal stands on the glass, in the colours of the space, and lets as much of the desktop through', async () => {
  const { chrome } = mozel;
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'light' });
  await bridge('space:colours', { spaceId: await activeSpace(), colour: '#e3def6' });
  await share(DEFAULT_MATERIAL.through);
  const front = ((await bridge('state:get')) as { spaces: Array<{ activeItemId: string | null }> }).spaces[0]!.activeItemId;
  await menuCommand(mozel, 'New Terminal');
  await chrome.locator('.pane .xterm .xterm-rows').waitFor();
  // The settings have nothing left of following or not, and no opacity of their own.
  const own = ((await bridge('settings:get')) as { terminal: Record<string, unknown> }).terminal;
  for (const gone of ['matchColour', 'matchThrough', 'opacity']) expect(gone in own, gone).toBe(false);
  // The pane's ground as the terminal set it, the sidebar's ground and ink as the page draws them, and the terminal's words.
  const look = (): Promise<{ pane: number[]; sidebar: number[]; ink: number[]; words: number[] }> =>
    chrome.evaluate(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const solid = (colour: string): number[] => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const probe = document.createElement('i');
      probe.style.setProperty('background-color', 'var(--bg-sidebar)');
      probe.style.setProperty('color', 'var(--fg)');
      document.querySelector('.sidebar')!.appendChild(probe);
      const out = {
        pane: (document.documentElement.style.getPropertyValue('--term-bg').match(/[\d.]+/g) ?? []).map(Number),
        sidebar: solid(getComputedStyle(probe).backgroundColor),
        ink: solid(getComputedStyle(probe).color),
        words: [] as number[],
      };
      const rows = document.querySelector('.pane .xterm .xterm-rows');
      if (rows) out.words = solid(getComputedStyle(rows).color);
      probe.remove();
      return out;
    });
  // The sidebar's ground and ink, and as much of it as the glass has (the rest is the desktop, on macOS).
  await expect.poll(async () => ((now) => [now.pane.slice(0, 3), now.words])(await look())).toEqual(await look().then((now) => [now.sidebar, now.ink]));
  await expect.poll(async () => (await look()).pane[3]).toBeCloseTo(MAC ? 1 - openShare(DEFAULT_MATERIAL.through, false) : 1, 3);
  // More shows through: the terminal lets more through with it.
  await share(80);
  await expect.poll(async () => (await look()).pane[3]).toBeCloseTo(MAC ? 1 - openShare(80, false) : 1, 3);
  // By night at the whole, what a program prints stays light and takes no shade of the glass's: fitted to the ground
  // under the aurora's shade, white words keep their floor (the glass alone would turn them dark, and a shade under
  // words would give dark ones a white glow that makes terminal text hard to read).
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await share(THROUGH_MAX);
  await chrome.locator('.pane .xterm').click();
  await chrome.keyboard.type("printf 'night words\\n'\n");
  const printed = (): Promise<{ shadow: string; light: boolean } | null> =>
    chrome.evaluate(() => {
      const row = [...document.querySelectorAll('.pane .xterm-rows > div')].find((candidate) => candidate.textContent?.trim() === 'night words');
      if (!row) return null;
      const style = getComputedStyle(row.querySelector('span') ?? row);
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      context.fillStyle = style.color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      const lin = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return { shadow: style.textShadow, light: 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.4 };
    });
  await expect.poll(printed).toEqual({ shadow: 'none', light: true });
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'light' });
  await share(80);
  // Another colour of the space: the terminal takes it.
  const before = (await look()).pane.slice(0, 3).join();
  await bridge('space:colours', { spaceId: await activeSpace(), colour: '#237a7a' });
  await expect.poll(async () => ((now) => now.pane.slice(0, 3).join() !== before && now.pane.slice(0, 3).join() === now.sidebar.join())(await look())).toBe(true);
  // Settings › Terminal has no row for following the sidebar or for an opacity.
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Terminal$/ }).click();
  for (const gone of [/^Like the sidebar$/, /^Background opacity$/]) await expect(chrome.locator('.setting-row > .label', { hasText: gone })).toHaveCount(0);
  await chrome.locator('.dock button[title="Settings"]').click();
  await share(DEFAULT_MATERIAL.through);
  await bridge('space:colours', { spaceId: await activeSpace(), colour: null });
  if (front) await bridge('item:activate', { itemId: front });
});

test('with and without a colour of the user\'s, in both appearances, every word of the sidebar keeps its contrast on the glass, as far as the setting goes', async () => {
  test.setTimeout(300_000);
  const { chrome } = mozel;
  // The pointer rests on the page: no row is hovered while the sidebar is read.
  await chrome.mouse.move(900, 400);
  const lowest: Record<string, WordsOnGlass> = {};
  // No colour (the stylesheet's own palettes), the two strongest of the palette's colours that the
  // user has (teal, plum: the dye is at its most), and a pale one (ink on the chrome in the light appearance).
  const colours: Array<[string, string | null]> = [['own', null], ['teal', '#237a7a'], ['plum', '#94487f'], ['blossom', '#f6dbe1']];
  // What stands behind the glass. macOS never shows the desktop itself there: it lays a material of the window's
  // appearance over it, which dims a white desktop in the dark appearance and lifts a black one in the light
  // appearance. How far comes from photographs of a clear window with that material over black and over white
  // (shared/material.ts); no test takes such a picture. Beside those grounds, the glass at the least it lets through is
  // held to the floor over a desktop that nothing has dimmed, white and black.
  const bare = ['#ffffff', '#000000'];
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [colourName, colour] of colours) {
      await bridge('space:colours', { spaceId: await activeSpace(), colour });
      // The share Mozel starts with, more, the whole (a soft shade gathers under the words there), and the least over a bare desktop.
      const cases: Array<[number, readonly string[]]> = [[DEFAULT_MATERIAL.through, BEHIND_GROUNDS[scheme]], [80, BEHIND_GROUNDS[scheme]], [THROUGH_MAX, BEHIND_GROUNDS[scheme]], [THROUGH_MIN, bare]];
      for (const [through, grounds] of cases) {
        await share(through);
        // Colours ease for a moment after a change: read once the ground stands still.
        let before = '';
        await expect
          .poll(async () => {
            const now = await chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!, '::before').backgroundColor + getComputedStyle(document.querySelector('.sidebar .item .label')!).color + getComputedStyle(document.body).textShadow);
            const still = now === before;
            before = now;
            return still;
          }, { intervals: [350] })
          .toBe(true);
        lowest[`${scheme} ${colourName} at ${through} %`] = await wordsOnGlass(chrome, '.sidebar', grounds);
      }
    }
  }
  // Back to what a page under Playwright has unless told otherwise.
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await bridge('space:colours', { spaceId: await activeSpace(), colour: null });
  await share(DEFAULT_MATERIAL.through);
  // The readings, one line per run, for the record.
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}; weakest: ${Object.entries(lowest).reduce((a, b) => (b[1].low < a[1].low ? b : a))[1].which}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  // Four shares, four colours, two appearances; and words were read in each.
  expect(Object.keys(lowest)).toHaveLength(32);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(8);
});

test('Settings stands on the glass that floats: every word keeps its contrast, by night and by day, as far as the setting goes', async () => {
  const { chrome } = mozel;
  await chrome.mouse.move(900, 400);
  await bridge('space:colours', { spaceId: await activeSpace(), colour: '#237a7a' });
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const through of [DEFAULT_MATERIAL.through, THROUGH_MAX]) {
      await share(through);
      await expect.poll(() => chrome.evaluate(() => getComputedStyle(document.querySelector('.panel-layer')!).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
      lowest[`${scheme} at ${through} %`] = await wordsOnGlass(chrome, '.panel-layer', BEHIND_GROUNDS[scheme]);
    }
  }
  await chrome.locator('.dock button[title="Settings"]').click();
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await bridge('space:colours', { spaceId: await activeSpace(), colour: null });
  await share(DEFAULT_MATERIAL.through);
  // The readings, one line per run, for the record.
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}; weakest: ${Object.entries(lowest).reduce((a, b) => (b[1].low < a[1].low ? b : a))[1].which}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(20);
});

test('the sample of a colour in Settings shows the glass the colour gives: its ground is the sidebar’s own, by night and by day', async () => {
  const { chrome } = mozel;
  await chrome.mouse.move(900, 400);
  // The sidebar's ground as the stylesheet works it out, and the sample's as shared/scheme.ts does.
  const grounds = (): Promise<{ sidebar: number[]; sample: number[] }> =>
    chrome.evaluate(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const solid = (colour: string): number[] => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const probe = document.createElement('i');
      probe.style.setProperty('background-color', 'var(--bg-sidebar)');
      document.querySelector('.sidebar')!.appendChild(probe);
      const sidebar = solid(getComputedStyle(probe).backgroundColor);
      probe.remove();
      const sample = document.querySelector<HTMLElement>('.panel-layer .colour-sample');
      return { sidebar, sample: sample ? solid(getComputedStyle(sample).backgroundColor) : [] };
    });
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const colour of [null, '#237a7a', '#e3def6']) {
      await bridge('space:colours', { spaceId: await activeSpace(), colour });
      await chrome.locator('.dock button[title="Settings"]').click();
      await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
      await expect
        .poll(async () => {
          const { sidebar, sample } = await grounds();
          return sample.length === 3 && sidebar.every((value, i) => Math.abs(value - sample[i]!) <= 2) ? 'same' : JSON.stringify({ sidebar, sample });
        }, { message: `${scheme} ${colour ?? 'built-in'}` })
        .toBe('same');
      await chrome.locator('.dock button[title="Settings"]').click();
      await expect(chrome.locator('.panel-layer .colour-sample')).toBeHidden();
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await bridge('space:colours', { spaceId: await activeSpace(), colour: null });
});
