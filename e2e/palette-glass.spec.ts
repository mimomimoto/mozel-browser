// The palette is made of the window's glass. With the share, the colour and the appearance the user may choose, its
// page holds what the chrome page holds (the setting, the ink, the clear window, the ground with what it leaves open,
// the shade), and its box is laid with them; every word on it keeps 4.5 to 1; nothing in it blurs what lies behind (a
// `backdrop-filter` stops Chromium clearing a clear window); and it shows no key. It is a window of its own over the
// chrome window, with macOS's glass behind it: what lies under it shows through, blurred, and that is photographed
// from the screen here (`screencapture -R` of the palette's rectangle: the test's own windows only, the palette in
// front of its chrome window).
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { contrast, type Rgba } from '../src/shared/colour.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, menuCommand, paletteShown, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';

let mozel: App;
let server: http.Server;
let base = '';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const overlayPage = (): Page => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;

/** What a page's root says of the glass: the same in the chrome page and in the palette's. */
const glassOf = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      material: root.dataset['material'] ?? null,
      ink: root.hasAttribute('data-mat-ink'),
      blur: root.classList.contains('blur'),
      see: style.getPropertyValue('--mat-see').trim(),
      open: style.getPropertyValue('--mat-open').trim(),
      side: style.getPropertyValue('--mat-side').trim(),
      solid: style.getPropertyValue('--mat-solid').trim(),
      tint: `${style.getPropertyValue('--tint-h').trim()} ${style.getPropertyValue('--tint-c').trim()}`,
    };
  });

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(1) || 'page';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    // Grounds to see through the palette: stripes of black, white, red and blue 40 px wide, a white page and a black one.
    const ground = { stripes: 'repeating-linear-gradient(90deg,#000 0 40px,#fff 40px 80px,#e03030 80px 120px,#2060e0 120px 160px)', white: '#fff', black: '#000' }[name];
    if (ground) res.end(`<!doctype html><title>${name}</title><body style="margin:0;height:100vh;background:${ground}"></body>`);
    else res.end(`<!doctype html><title>${name}</title><body style="font:16px system-ui;margin:48px"><h1>${name}</h1></body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  mozel = await launchMozel();
  await overlayPage().keyboard.press('Escape');
  for (const name of ['nimbus one', 'nimbus two']) await bridge('item:open-url', { input: `${base}/${encodeURIComponent(name)}`, background: true });
  await bridge('item:open-url', { input: `${base}/front`, background: false });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the palette is the glass the window shows, for every share, colour and appearance, and its words keep 4.5 to 1', async () => {
  test.setTimeout(240_000);
  const overlay = overlayPage();
  const space = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  const lowest: Record<string, WordsOnGlass> = {};
  // The share Mozel starts with and no colour; a little of it and a deep colour; all of it and another.
  const looks: Array<[string, string | null, number]> = [
    ['own', null, 60],
    ['teal', '#237a7a', 30],
    ['plum', '#94487f', 100],
  ];
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await overlay.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [name, colour, through] of looks) {
      await bridge('settings:set', { material: { through } });
      await bridge('space:colours', { spaceId: space, colour });
      await menuCommand(mozel, 'New Tab');
      await expect(overlay.locator('.palette input')).toBeFocused();
      await overlay.keyboard.type('nimbus', { delay: 10 });
      await expect(overlay.locator('.result').first()).toBeVisible();
      // The palette's page holds what the chrome page holds, once both have the new colours.
      const chrome = await glassOf(mozel.chrome);
      expect(chrome.see).toBe(String(through / 100));
      await expect.poll(() => glassOf(overlay), { message: `${scheme} ${name}` }).toEqual(chrome);
      expect(chrome.material).toBe('glass');
      expect(chrome.ink).toBe(scheme === 'light');
      // Its box is laid with them: the flat shade anchored to the window, over the ground with what the share leaves open,
      // and no light on it (no aurora, no pools of light).
      const box = await overlay.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.palette')!);
        return { image: style.backgroundImage, attachment: style.backgroundAttachment, transform: style.transform, grain: !!document.querySelector('.palette .mat-grain') && getComputedStyle(document.querySelector('.palette .mat-grain')!).display };
      });
      expect(box.image).not.toContain('radial-gradient');
      expect(box.image).toContain('linear-gradient');
      expect(box.attachment.split(',')[0]!.trim()).toBe('fixed');
      // A transform would anchor that `fixed` layer to the box instead of the window.
      expect(box.transform).toBe('none');
      expect(box.grain).toBe('block');
      // Colours ease for a moment after a change: read once the box stands still.
      let before = '';
      await expect
        .poll(async () => {
          const now = await overlay.evaluate(() => getComputedStyle(document.querySelector('.palette')!).backgroundImage + getComputedStyle(document.querySelector('.result .subtitle')!).color + document.querySelectorAll('.result').length);
          const still = now === before;
          before = now;
          return still;
        }, { intervals: [350] })
        .toBe(true);
      lowest[`${scheme} ${name} at ${through} %`] = await wordsOnGlass(overlay, '.palette', BEHIND_GROUNDS[scheme]);
      await overlay.keyboard.press('Escape');
    }
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await overlay.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: 60 } });
  await bridge('space:colours', { spaceId: space, colour: null });
  console.log(`palette lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5 || low.lines < 4).map(([name, low]) => `${name}: ${low.low.toFixed(2)} over ${low.lines} lines (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  expect(Object.keys(lowest)).toHaveLength(6);
});

test('nothing in the palette blurs what lies behind it, and it shows no key', async () => {
  const overlay = overlayPage();
  await menuCommand(mozel, 'New Tab');
  await expect(overlay.locator('.palette input')).toBeFocused();
  await expect(overlay.locator('.lt-tile')).toHaveCount(4);
  const seen = await overlay.evaluate(() => {
    const filters: string[] = [];
    for (const el of [document.documentElement, ...document.querySelectorAll('*')]) {
      for (const pseudo of [null, '::before', '::after']) {
        const value = getComputedStyle(el, pseudo).backdropFilter;
        if (value && value !== 'none') filters.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}${pseudo ?? ''}: ${value}`);
      }
    }
    return { filters, text: (document.querySelector('.palette') as HTMLElement).innerText };
  });
  expect(seen.filters).toEqual([]);
  // The chip beside the field says where Return opens ("New tab"), not which key does it.
  expect(seen.text).toContain('New tab');
  expect(seen.text).not.toMatch(/[⌘⌥⇧⌃↩⏎]|\b(?:Cmd|Ctrl|Alt|Shift|Enter|Return|Esc)\b/);
  await overlay.keyboard.press('Escape');
});

/** The palette's rectangle on the screen (points): its own window's, or, without one, its box in the view over the window. */
const paletteRect = async (): Promise<{ x: number; y: number; width: number; height: number }> => {
  const box = await overlayPage().evaluate(() => {
    const rect = document.querySelector('.palette')!.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  });
  const origin = await mozel.app.evaluate(({ BrowserWindow, webContents }) => {
    const page = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'))!;
    const chrome = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!;
    const { x, y } = (BrowserWindow.fromWebContents(page) ?? chrome).getContentBounds();
    return { x, y };
  });
  return { x: Math.round(origin.x + box.x), y: Math.round(origin.y + box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
};

/** The test app in front, its chrome window the key window (a check of focus asks this first). */
const toFront = () =>
  mozel.app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.focus();
  });

/**
 * Photographs a strip of the palette from the screen (points, relative to the palette) and reads it in main: the mean
 * colour (0 to 255) and the relative luminance of each column, averaged over the strip's rows (the grain averages out).
 */
async function strip(name: string, area: { x: number; y: number; width: number; height: number }): Promise<{ mean: Rgba; columns: number[] }> {
  const rect = await paletteRect();
  const file = test.info().outputPath(`${name}.png`);
  execFileSync('screencapture', ['-x', '-R', `${rect.x + area.x},${rect.y + area.y},${area.width},${area.height}`, file]);
  // The whole palette with a margin, for a person to look at.
  execFileSync('screencapture', ['-x', '-R', `${rect.x - 40},${rect.y - 40},${rect.width + 80},${rect.height + 80}`, test.info().outputPath(`${name}-whole.png`)]);
  return mozel.app.evaluate(({ nativeImage }, path) => {
    const image = nativeImage.createFromPath(path);
    const { width, height } = image.getSize();
    const bitmap = image.toBitmap();
    const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    const columns: number[] = [];
    const sum = [0, 0, 0];
    for (let x = 0; x < width; x += 1) {
      let lum = 0;
      for (let y = 0; y < height; y += 1) {
        const at = (y * width + x) * 4;
        const [b, g, r] = [bitmap[at]!, bitmap[at + 1]!, bitmap[at + 2]!];
        lum += 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        sum[0]! += r;
        sum[1]! += g;
        sum[2]! += b;
      }
      columns.push(lum / height);
    }
    const n = width * height;
    return { mean: [sum[0]! / n, sum[1]! / n, sum[2]! / n, 1] as [number, number, number, number], columns };
  }, file);
}

/** Opens a page of the test's server in front, and the palette over it with `words` typed, still. */
async function paletteOver(page: string, words: string): Promise<void> {
  await bridge('item:open-url', { input: `${base}/${page}`, background: false });
  await expect
    .poll(() => mozel.app.evaluate(({ webContents }, name) => webContents.getAllWebContents().some((contents) => contents.getURL().endsWith(`/${name}`) && !contents.isLoading()), page))
    .toBe(true);
  const overlay = overlayPage();
  // Other programs on this Mac may take the front meanwhile (another suite's app), and the palette goes with the
  // keyboard: it is opened again then, three times at most.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await toFront();
    await menuCommand(mozel, 'New Tab');
    await expect(overlay.locator('.palette input')).toBeFocused();
    await overlay.keyboard.type(words, { delay: 10 });
    await expect(overlay.locator('.result').first()).toBeVisible();
    // The window takes the box's height, and colours ease for a moment: read once both stand still.
    let before = '';
    await expect
      .poll(
        async () => {
          const now = JSON.stringify(await paletteRect()) + (await overlay.evaluate(() => getComputedStyle(document.querySelector('.palette')!).color + document.querySelectorAll('.result').length));
          const still = now === before;
          before = now;
          return still;
        },
        { intervals: [400] },
      )
      .toBe(true);
    const up = await overlay.evaluate(() => document.visibilityState === 'visible' && document.querySelector('.result.selected') !== null);
    if (up) return;
    await overlay.keyboard.press('Escape');
  }
  throw new Error(`the palette did not stay open over ${page}`);
}

test('the palette is a window of its own in front, with the keyboard in its field, and it goes with the keyboard or when the window moves', async () => {
  const overlay = overlayPage();
  const state = () =>
    mozel.app.evaluate(({ BrowserWindow, webContents }) => {
      const page = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'))!;
      const palette = BrowserWindow.fromWebContents(page);
      const chrome = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!;
      return { own: palette !== null && palette !== chrome, parent: palette?.getParentWindow() === chrome, shown: palette?.isVisible() ?? false, key: palette?.isFocused() ?? false, page: page.isFocused(), chrome: chrome.isFocused() };
    });
  await toFront();
  await expect.poll(async () => (await state()).chrome, { message: 'the test app takes the front (if not: can any app come forward? lsappinfo)' }).toBe(true);
  // Opened: its own window, a child of the chrome window, the key window, its page holding the keyboard in its field.
  await menuCommand(mozel, 'New Tab');
  await expect.poll(state).toEqual({ own: true, parent: true, shown: true, key: true, page: true, chrome: false });
  await expect(overlay.locator('.palette input')).toBeFocused();
  // Typing finds; Return opens what is chosen (the open tab of that name), puts the palette away and hands the keyboard back.
  await overlay.keyboard.type('nimbus two', { delay: 10 });
  await expect(overlay.locator('.result.selected')).toContainText('nimbus two');
  await overlay.keyboard.press('Enter');
  await expect.poll(state).toMatchObject({ shown: false, key: false, chrome: true });
  // Escape puts it away, and the chrome window has the keyboard again.
  await toFront();
  await menuCommand(mozel, 'New Tab');
  await expect.poll(state).toMatchObject({ shown: true, key: true, page: true });
  await overlay.keyboard.press('Escape');
  await expect.poll(state).toMatchObject({ shown: false, chrome: true });
  // Another window takes the keyboard: the palette goes.
  await toFront();
  await menuCommand(mozel, 'New Tab');
  await expect.poll(state).toMatchObject({ shown: true, key: true });
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const other = new BrowserWindow({ width: 200, height: 120, show: false });
    (globalThis as unknown as { otherWin: Electron.BrowserWindow }).otherWin = other;
    other.show();
    other.focus();
  });
  await expect.poll(() => paletteShown(mozel)).toBe(false);
  await mozel.app.evaluate(() => (globalThis as unknown as { otherWin: Electron.BrowserWindow }).otherWin.destroy());
  await toFront();
  await expect.poll(async () => (await state()).chrome).toBe(true);
  // A move the app gives the window (a new window placed as it is shown) is followed: the palette stays, in the middle.
  await toFront();
  await menuCommand(mozel, 'New Tab');
  await expect.poll(state).toMatchObject({ shown: true, key: true });
  const placed = () =>
    mozel.app.evaluate(({ BrowserWindow, webContents }) => {
      const page = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'))!;
      const palette = BrowserWindow.fromWebContents(page)!.getBounds();
      const content = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.getContentBounds();
      return Math.round(palette.x + palette.width / 2 - (content.x + content.width / 2));
    });
  const was = await mozel.app.evaluate(({ BrowserWindow }) => {
    const chrome = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!;
    const [x, y] = chrome.getPosition();
    chrome.setPosition(x! + 12, y!);
    return [x!, y!] as const;
  });
  await expect.poll(placed).toBe(0);
  expect(await paletteShown(mozel)).toBe(true);
  // The user takes the window to move it (Electron says `will-move` as the drag begins): the palette goes, since it
  // stands over one place of the window.
  await mozel.app.evaluate(({ BrowserWindow }) => {
    const chrome = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!;
    chrome.emit('will-move', { preventDefault: () => undefined }, chrome.getBounds());
  });
  await expect.poll(() => paletteShown(mozel)).toBe(false);
  await mozel.app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setPosition(x, y), was);
});

test('what lies behind the palette shows through it, blurred, and its words keep 4.5 to 1 over a white and a black page (photographed)', async () => {
  test.setTimeout(180_000);
  const overlay = overlayPage();
  const space = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await bridge('settings:set', { material: { through: 60 } });
  await bridge('space:colours', { spaceId: space, colour: null });
  const lowest: Record<string, number> = {};
  const over = (top: number[], ground: Rgba): Rgba => [top[0]! * top[3]! + ground[0] * (1 - top[3]!), top[1]! * top[3]! + ground[1] * (1 - top[3]!), top[2]! * top[3]! + ground[2] * (1 - top[3]!), 1];
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await overlay.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    // Over stripes: a strip above the field's words, across the palette, follows the stripes under it (on a stand-in
    // ground instead of the real desktop it would be flat whatever lay under it).
    await paletteOver('stripes', 'nimbus');
    const { width } = await paletteRect();
    const across = await strip(`${scheme}-stripes`, { x: Math.round(width * 0.1), y: 4, width: Math.round(width * 0.8), height: 10 });
    // In L* (CIE lightness), so that the dark glass and the pale one are read alike.
    const lightness = (y: number) => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y);
    const low = lightness(Math.min(...across.columns));
    const high = lightness(Math.max(...across.columns));
    console.log(`${scheme}: L* across the palette over stripes ${low.toFixed(1)} to ${high.toFixed(1)}`);
    expect(high - low, `${scheme}: the stripes show through`).toBeGreaterThan(5);
    await overlay.keyboard.press('Escape');
    // Over a white page and a black one: the ground beside the words, photographed, against every word's colour.
    for (const page of ['white', 'black'] as const) {
      await paletteOver(page, 'nimbus');
      const { width: across2 } = await paletteRect();
      const sheet = await strip(`${scheme}-${page}-sheet`, { x: Math.round(across2 * 0.3), y: 4, width: Math.round(across2 * 0.4), height: 10 });
      // The chosen row's well, right of its words.
      const row = await overlay.evaluate(() => {
        const box = document.querySelector('.palette')!.getBoundingClientRect();
        const rect = document.querySelector('.result.selected')!.getBoundingClientRect();
        return { x: Math.round(rect.right - box.left - 70), y: Math.round(rect.top - box.top + rect.height / 2 - 4) };
      });
      const well = await strip(`${scheme}-${page}-well`, { x: row.x, y: row.y, width: 50, height: 8 });
      // Every word's colour as the page draws it (a canvas reads every form a computed colour comes in).
      const inks = await overlay.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const seen = new Map<string, { ink: number[]; chosen: boolean; text: string }>();
        for (const el of document.querySelectorAll<HTMLElement>('.palette *')) {
          const text = [...el.childNodes]
            .filter((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '')
            .map((n) => n.textContent!.trim())
            .join(' ');
          if (text === '' && !(el instanceof HTMLInputElement)) continue;
          if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          const style = getComputedStyle(el);
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = style.color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          const chosen = el.closest('.result.selected') !== null;
          seen.set(`${r},${g},${b},${a},${chosen}`, { ink: [r!, g!, b!, (a! / 255) * Number(style.opacity)], chosen, text: text || 'the field' });
        }
        return [...seen.values()];
      });
      let least = Infinity;
      let which = '';
      for (const { ink, chosen, text } of inks) {
        const ground = chosen ? well.mean : sheet.mean;
        const ratio = contrast(over(ink, ground), ground);
        if (ratio < least) {
          least = ratio;
          which = text;
        }
      }
      lowest[`${scheme} over ${page} (${which})`] = Number(least.toFixed(2));
      await overlay.keyboard.press('Escape');
    }
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await overlay.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`palette on screen, lowest ${JSON.stringify(lowest)}`);
  expect(Object.values(lowest).filter((ratio) => ratio < 4.5), JSON.stringify(lowest)).toEqual([]);
  expect(Object.keys(lowest)).toHaveLength(4);
});
