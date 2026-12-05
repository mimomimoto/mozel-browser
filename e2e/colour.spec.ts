// Colour schemes end to end: the colours are each space's own (a main
// colour and its accent, Auto or chosen; the notification and undo colours always Auto from them). Picked in
// Settings or a space's menu, they recolour the chrome, the palette window and the title bar;
// every text tier keeps its contrast; all of it survives a restart, and an app colour of an older
// profile goes to the spaces once.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { policyFindings, tokenResolver } from '../src/shared/contrast-policy.ts';
import { autoAttention, buildScheme, SCHEME_PROPERTIES } from '../src/shared/scheme.ts';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

const ROSE = '#a8475e';
const FOREST = '#3a7a52';
const SAFFRON = '#f4d35e';
const CINNAMON = '#c46a4a';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
/** The custom properties a scheme writes on the root element of a page ('' where none is set). */
const rootTokens = (page: Page) => page.evaluate((names) => Object.fromEntries(names.map((name) => [name, document.documentElement.style.getPropertyValue(name).trim()])), [...SCHEME_PROPERTIES]);
/** What the chrome is made of, as the contrast policy wants it: the tokens that are not the paper's, nor what a finish is dyed with. */
const chromeTokens = async (page: Page) =>
  Object.fromEntries(Object.entries(await rootTokens(page)).filter(([name, value]) => value !== '' && !name.startsWith('--paper-') && !name.startsWith('--tint-') && name !== '--chrome-scheme'));
/**
 * The contrast of a real piece of text against a real surface, as the page draws them. The surface may be glass
 * (docs/decisions/0008-one-glass.md): its layers are laid on one another as drawn (a sidebar's ground lies in a
 * layer of its own, under its parts) down to the first solid one, or, in a clear window, onto what macOS lays
 * behind it; the worse of its two grounds is the answer.
 */
const drawn = async (page: Page, text: string, surface: string): Promise<number> => {
  const { fg, layers, clear } = await page.evaluate(([t, s]) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string): number[] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const found: number[][] = [];
    for (let node: Element | null = document.querySelector(s); node; node = node.parentElement) {
      const own = rgba(getComputedStyle(node).backgroundColor);
      if (own[3]! > 0) found.push(own);
      if (own[3]! >= 0.999) break;
      const under = getComputedStyle(node, '::before');
      if (under.content !== 'none' && under.position === 'absolute') {
        const layer = rgba(under.backgroundColor);
        if (layer[3]! > 0) found.push([layer[0]!, layer[1]!, layer[2]!, layer[3]! * Number(under.opacity)]);
      }
    }
    return { fg: rgba(getComputedStyle(document.querySelector(t)!).color), layers: found, clear: document.documentElement.classList.contains('blur') };
  }, [text, surface] as const);
  const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const grounds = clear ? BEHIND_GROUNDS[dark ? 'dark' : 'light'].map(parseColour) : [parseColour('#000000')];
  const over = (top: number[], bottom: number[]): number[] => [0, 1, 2].map((i) => top[i]! * top[3]! + bottom[i]! * (1 - top[3]!));
  let worst = 99;
  for (const ground of grounds) {
    let colour = [ground[0], ground[1], ground[2]];
    for (const layer of [...layers].reverse()) colour = over(layer, colour);
    worst = Math.min(worst, contrast([fg[0]!, fg[1]!, fg[2]!, 1], [colour[0]!, colour[1]!, colour[2]!, 1]));
  }
  return worst;
};
const overlayPage = () => mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
type SpaceColours = { id: string; name: string; colour: string | null; accent: string | null };
const spaces = async () => ((await bridge('state:get')) as { spaces: SpaceColours[] }).spaces;
const activeId = async () => ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
/** Sets colours of the open space, as Settings does. */
const colours = async (patch: Partial<Omit<SpaceColours, 'id' | 'name'>>) => bridge('space:colours', { spaceId: await activeId(), ...patch });

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Reading</title><h1>A page</h1>' });
  mozel = await launchMozel();
  // Main and the page agree on the appearance (Playwright draws pages light whatever the system says).
  await bridge('settings:set', { theme: 'light' });
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a main colour picked in Appearance is the open space\'s: it recolours the chrome, and every text tier keeps its contrast', async () => {
  const { chrome } = mozel;
  // Out of the box nothing is written on the root: the built-in palettes apply.
  expect(Object.values(await rootTokens(chrome)).every((value) => value === '')).toBe(true);
  await chrome.locator('.dock button[title^="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  await expect(chrome.locator('.settings .space-colours .section-head h3')).toHaveText(`Colours of “${(await spaces())[0]!.name}”`);
  const palette = chrome.locator('.settings .colour-palette');
  await expect(palette.locator('.colour-swatch.none')).toHaveAttribute('aria-checked', 'true');

  await palette.locator('.colour-swatch[title="Rose"]').click();
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).not.toBe('');
  await expect(palette.locator('.colour-swatch[title="Rose"]')).toHaveAttribute('aria-checked', 'true');
  expect((await spaces())[0]!.colour).toBe(ROSE);
  // What the page wears is what the generator makes of the colour, and it passes the policy the built-in palettes are held to.
  const tokens = await chromeTokens(chrome);
  expect(tokens).toEqual(buildScheme(ROSE, 'light')!.chrome);
  // What a finish would be dyed with is written beside them (styles/material.css reads it).
  expect([(await rootTokens(chrome))['--tint-h'], (await rootTokens(chrome))['--tint-c']]).toEqual([String(buildScheme(ROSE, 'light')!.tint!.h), String(buildScheme(ROSE, 'light')!.tint!.c)]);
  expect(policyFindings(tokenResolver(tokens))).toEqual([]);
  // As drawn: the three tiers on the sidebar, and ink on the paper of the Settings page.
  for (const [text, surface] of [
    ['.space.active .name', '.space.active'],
    ['.newtab', '.sidebar'],
    ['.search-row .search-btn', '.sidebar'],
    ['.settings .hint', '.panel-layer'],
    ['.settings-nav .nav-item.on', '.panel-layer'],
  ] as const) {
    expect(await drawn(chrome, text, surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }
  // A vivid colour carries light text; the strip under the palette says how it reads.
  expect(tokens['--fg']).toMatch(/^#f/);
  await expect(palette.locator('.colour-sample .tier').first()).toContainText(': 1');

  // A pale colour turns the chrome over: ink on a pale surface, still within the policy.
  await palette.locator('.colour-swatch[title="Saffron"]').click();
  await expect.poll(async () => (await rootTokens(chrome))['--chrome-scheme']).toBe('light');
  const pale = await chromeTokens(chrome);
  expect(pale).toEqual(buildScheme(SAFFRON, 'light')!.chrome);
  expect(policyFindings(tokenResolver(pale))).toEqual([]);
  expect(await drawn(chrome, '.space.active .name', '.space.active')).toBeGreaterThanOrEqual(4.5);
  expect(await drawn(chrome, '.search-row .search-btn', '.sidebar')).toBeGreaterThanOrEqual(4.5);

  // The keyboard: the palette is one tab stop, arrows walk it, and a pick keeps the keyboard where it was.
  await palette.locator('.colour-swatch[title="Saffron"]').focus();
  await chrome.keyboard.press('ArrowRight');
  await expect(palette.locator('.colour-swatch[title="Mint"]')).toBeFocused();
  expect((await spaces())[0]!.colour).toBe(SAFFRON); // walking does not pick
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await spaces())[0]!.colour).toBe('#9ed9c3');
  await expect(palette.locator('.colour-swatch[title="Mint"]')).toBeFocused();
  expect(await palette.locator('.colour-swatch[tabindex="0"]').count()).toBe(1);

  // Back to the default: nothing stays on the root.
  await palette.locator('.colour-swatch.none').click();
  await expect.poll(async () => Object.values(await rootTokens(chrome)).every((value) => value === '')).toBe(true);
  await chrome.keyboard.press('Escape');
});

test('the palette window and the title bar follow; the dark appearance gets its own tones', async () => {
  const { chrome, app } = mozel;
  await colours({ colour: FOREST });
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(buildScheme(FOREST, 'light')!.chrome['--g1']);
  // The palette is a window of its own: it wears the same scheme.
  await expect.poll(async () => (await rootTokens(overlayPage()))['--g1']).toBe(buildScheme(FOREST, 'light')!.chrome['--g1']);
  // The native window behind the page: clear where macOS blurs behind it (the glass; Electron reads a clear window
  // back as black), else the chrome's colour (no flash of another one at the edges).
  const MAC = process.platform === 'darwin';
  const windowColour = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.getBackgroundColor().toLowerCase());
  await expect.poll(windowColour).toBe(MAC ? '#000000' : buildScheme(FOREST, 'light')!.window);

  // Dark: deep surfaces in the colour's hue, light text, the same policy.
  await bridge('settings:set', { theme: 'dark' });
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(buildScheme(FOREST, 'dark')!.chrome['--g1']);
  const dark = await chromeTokens(chrome);
  expect((await rootTokens(chrome))['--chrome-scheme']).toBe('dark');
  expect(policyFindings(tokenResolver(dark))).toEqual([]);
  expect(await drawn(chrome, '.space.active .name', '.space.active')).toBeGreaterThanOrEqual(4.5);
  expect(await drawn(chrome, '.search-row .search-btn', '.sidebar')).toBeGreaterThanOrEqual(4.5);
  await expect.poll(windowColour).toBe(MAC ? '#000000' : buildScheme(FOREST, 'dark')!.window);
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'light' });
  await colours({ colour: null });
});

test('each space has colours of its own; a new space starts with those of the space it is made from; switching spaces switches the chrome', async () => {
  const { chrome, app } = mozel;
  await colours({ colour: ROSE });
  const home = (await spaces())[0]!;
  await chrome.locator('.fleet .add').click();
  await expect(chrome.locator('.spaces .space')).toHaveCount(2);
  const second = (await spaces())[1]!;
  const rose = buildScheme(ROSE, 'light')!.chrome['--g1'];
  const forest = buildScheme(FOREST, 'light')!.chrome['--g1'];
  // A new space wears the colours of the space it was made from, as its own.
  expect(second.colour).toBe(ROSE);
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(rose);

  // The open space's disc is its colour: a click on it opens the palette next to its row, another closes it.
  const pop = chrome.locator('.space-colour');
  const disc = chrome.locator(`.space[data-id="${second.id}"] button.space-glyph`);
  await disc.click();
  await expect(pop).toBeVisible();
  await disc.click();
  await expect(pop).toHaveCount(0);
  // So does "Colour…" in its menu (the menu is native: its click is sent as main sends it).
  await app.evaluate(({ BrowserWindow }, spaceId) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))!.webContents.send('ui:space-colour', { spaceId }), second.id);
  await expect(pop).toBeVisible();
  await expect(pop.locator('.colour-swatch[title="Rose"]')).toHaveAttribute('aria-checked', 'true');
  await expect(pop.locator('.colour-swatch.none')).toHaveAttribute('title', 'Default (Midnight and Sunny)');
  await pop.locator('.colour-swatch[title="Forest"]').click();
  await expect.poll(async () => (await spaces())[1]!.colour).toBe(FOREST);
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(forest);
  await expect(pop.locator('.colour-swatch[title="Forest"]')).toHaveAttribute('aria-checked', 'true');
  await chrome.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  // Its mark wears the colour, in the sidebar's row.
  expect(await chrome.locator(`.space[data-id="${second.id}"] .space-glyph`).evaluate((el) => (el as HTMLElement).style.getPropertyValue('--space-colour'))).toBe(FOREST);

  // Home keeps its own; going back and forth switches the chrome and the palette window with it.
  await chrome.locator(`.space[data-id="${home.id}"]`).click();
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(rose);
  await expect.poll(async () => (await rootTokens(overlayPage()))['--g1']).toBe(rose);
  await chrome.locator(`.space[data-id="${second.id}"]`).click();
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(forest);
  await expect.poll(async () => (await rootTokens(overlayPage()))['--g1']).toBe(forest);
  // Home goes back to the default: the other space keeps its own.
  await bridge('space:colours', { spaceId: home.id, colour: null });
  expect((await rootTokens(chrome))['--g1']).toBe(forest);
  await chrome.locator(`.space[data-id="${home.id}"]`).click();
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe('');
});

test('what waits and what cannot be undone are Auto, worked out per space from its colours: Settings offers the accent only', async () => {
  const { chrome } = mozel;
  const second = (await spaces())[1]!;
  await chrome.locator(`.space[data-id="${second.id}"]`).click();
  await expect.poll(async () => (await rootTokens(chrome))['--g1']).toBe(buildScheme(FOREST, 'light')!.chrome['--g1']);
  // Settings › Appearance, opened again once a switch of space has closed it (it closes as the space changes).
  const appearance = async () => {
    await expect(chrome.locator('.settings')).toBeHidden();
    await chrome.locator('.dock button[title^="Settings"]').click();
    await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
    await expect(chrome.locator('.settings .space-colours')).toBeVisible();
  };
  await appearance();
  const chip = (kind: string, id: string) => chrome.locator(`.settings .accent-swatch[data-${kind}="${id}"]`);
  // The accent's chips, Auto pressed; none for what waits or what cannot be undone, and a space refuses either.
  await expect(chip('accent', 'mono')).toHaveAttribute('aria-pressed', 'true');
  await expect(chrome.locator('.settings .accent-swatch[data-attention], .settings .accent-swatch[data-destroy]')).toHaveCount(0);
  await expect(bridge('space:colours', { spaceId: second.id, attention: 'red' })).rejects.toThrow();
  await expect(bridge('space:colours', { spaceId: second.id, destroy: 'rose' })).rejects.toThrow();
  // Auto for forest: amber is far enough from green.
  expect(autoAttention(FOREST, 'mono')).toBe('amber');
  await expect.poll(async () => (await rootTokens(chrome))['--attention']).toBe(buildScheme(FOREST, 'light')!.chrome['--attention']);
  await expect.poll(async () => (await rootTokens(chrome))['--destroy-bg']).toBe(buildScheme(FOREST, 'light')!.chrome['--destroy-bg']);

  // The other space has its own: Auto, which for a warm colour is not amber.
  const home = (await spaces())[0]!;
  await bridge('space:colours', { spaceId: home.id, colour: CINNAMON });
  await chrome.locator(`.space[data-id="${home.id}"]`).click();
  await appearance();
  await expect(chrome.locator('.settings .space-colours .section-head h3')).toHaveText(`Colours of “${home.name}”`);
  const warm = autoAttention(CINNAMON, 'mono');
  expect(warm).not.toBe('amber');
  await expect.poll(async () => (await rootTokens(chrome))['--attention']).toBe(buildScheme(CINNAMON, 'light')!.chrome['--attention']);
  await chrome.keyboard.press('Escape');
});

test('main takes only a colour of the form #rrggbb', async () => {
  const second = (await spaces())[1]!;
  for (const colour of ['red', '#12345', '#1234567', 'rgb(1,2,3)', '#gggggg', 42]) {
    await expect(bridge('settings:set', { colour }), String(colour)).rejects.toThrow();
    await expect(bridge('space:colour', { spaceId: second.id, colour }), String(colour)).rejects.toThrow();
    await expect(bridge('space:colours', { spaceId: second.id, colour }), String(colour)).rejects.toThrow();
  }
  expect((await spaces())[1]!.colour).toBe(FOREST);
});

test('colours come back after a restart, on the first frame; an app colour of an older profile goes to the spaces once, its colour of what waits does not', async () => {
  const second = (await spaces())[1]!;
  await mozel.chrome.locator(`.space[data-id="${second.id}"]`).click();
  await expect.poll(async () => (await rootTokens(mozel.chrome))['--g1']).toBe(buildScheme(FOREST, 'light')!.chrome['--g1']);
  // An older profile had one colour for the app: home has none of its own now, the second space has its own.
  const home = (await spaces())[0]!;
  await bridge('space:colours', { spaceId: home.id, colour: null, accent: null });
  await bridge('settings:set', { colour: SAFFRON, accent: 'blue' });
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  const userData = mozel.userData;
  await mozel.close();
  // Its colour of what waits, as such a profile kept it (Settings refuses it, so it is written here), and a
  // space's own of before.
  const settingsFile = path.join(userData, 'settings.json');
  writeFileSync(settingsFile, JSON.stringify({ ...(JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>), attention: 'violet' }));
  const stateFile = path.join(userData, 'state.json');
  const kept = JSON.parse(readFileSync(stateFile, 'utf8')) as { spaces: Array<Record<string, unknown>> };
  kept.spaces[1]!['destroy'] = 'rose';
  writeFileSync(stateFile, JSON.stringify(kept));
  mozel = await launchMozel(userData);
  // The scheme reaches the page with its first script (a start-up argument), not with a later message.
  expect((await rootTokens(mozel.chrome))['--g1']).toBe(buildScheme(FOREST, 'light', 'blue')!.chrome['--g1']);
  const after = (await spaces()) as unknown as Array<Record<string, unknown>>;
  // Home took the app's colours; the second kept its own colour and took the accent it had none of. Neither has a
  // colour of what waits or of what cannot be undone: both are Auto.
  expect([after[0]!['colour'], after[0]!['accent']]).toEqual([SAFFRON, 'blue']);
  expect([after[1]!['colour'], after[1]!['accent']]).toEqual([FOREST, 'blue']);
  for (const space of after) expect(['attention' in space, 'destroy' in space]).toEqual([false, false]);
  // The app's own then say nothing.
  const settings = (await bridge('settings:get')) as Record<string, unknown>;
  expect([settings['colour'], settings['accent'], 'attention' in settings]).toEqual([null, 'mono', false]);
  await mozel.chrome.locator('.spaces .space').first().click();
  await expect.poll(async () => (await rootTokens(mozel.chrome))['--g1']).toBe(buildScheme(SAFFRON, 'light', 'blue')!.chrome['--g1']);
});
