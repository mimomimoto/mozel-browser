// Where the palette stands: in the middle of the window, sidebar and all. It is a window of its own over the chrome
// window, placed there by main.
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, paletteShown, pressInMenu, type App } from './helpers.ts';

let mozel: App;

test.beforeAll(async () => {
  mozel = await launchMozel();
});

test.afterAll(async () => {
  await mozel?.close();
});

test('the palette stands in the middle of the window, and its field stays put while results change', async () => {
  const { chrome } = mozel;
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await expect(overlay.locator('.palette input')).toBeFocused();
  // The chrome window's content box and the palette's own window, as main has them (screen coordinates), and the
  // palette's box in its page.
  const place = async () => {
    const windows = await mozel.app.evaluate(({ BrowserWindow, webContents }) => {
      const page = webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/overlay.html'))!;
      const palette = BrowserWindow.fromWebContents(page)!;
      return { content: palette.getParentWindow()!.getContentBounds(), palette: palette.getBounds() };
    });
    const box = await overlay.evaluate(() => {
      const box = document.querySelector('.palette')!.getBoundingClientRect();
      const field = document.querySelector('.palette .inputrow')!.getBoundingClientRect();
      return { left: box.left, right: box.right, height: box.height, fieldTop: field.top, fieldBottom: field.bottom, width: innerWidth };
    });
    const { content, palette } = windows;
    return { content, palette, box, left: palette.x - content.x + box.left, right: palette.x - content.x + box.right, fieldTop: palette.y - content.y + box.fieldTop, fieldBottom: palette.y - content.y + box.fieldBottom };
  };
  // The window takes the box's height (the page says it) once the rows are in.
  await expect.poll(async () => { const now = await place(); return Math.abs(now.palette.height - Math.ceil(now.box.height)); }).toBeLessThanOrEqual(1);
  const empty = await place();
  const content = empty.content;
  // The box fills its window's width, and the window stands in the middle of the chrome window.
  expect(empty.box.width).toBe(empty.palette.width);
  expect(empty.box.left).toBe(0);
  expect(Math.abs((empty.left + empty.right) / 2 - content.width / 2)).toBeLessThanOrEqual(1);
  // With nothing typed the box is the field and the row of new things (a fresh profile has no recent things yet).
  await expect(overlay.locator('.lt-tile')).toHaveCount(4);
  expect(await overlay.locator('.result').count()).toBe(0);
  // The field a little above the middle: its centre at 40 % of the height.
  expect(Math.abs((empty.fieldTop + empty.fieldBottom) / 2 - content.height * 0.4)).toBeLessThanOrEqual(2);
  // Words bring results; the field does not move.
  await overlay.keyboard.type('mozel', { delay: 10 });
  await expect(overlay.locator('.results > *').first()).toBeVisible();
  const typed = await place();
  expect(typed.fieldTop).toBe(empty.fieldTop);
  // Nothing of the palette reaches past the window's bottom.
  await expect.poll(async () => { const now = await place(); return Math.abs(now.palette.height - Math.ceil(now.box.height)); }).toBeLessThanOrEqual(1);
  const grown = await place();
  expect(grown.palette.y + grown.palette.height).toBeLessThanOrEqual(content.y + content.height);
  await overlay.keyboard.press('Escape');
});

test('⌘T opens the search for a new tab, and ⌘T again puts it away', async () => {
  // The menu's own item, as the key reaches it (Playwright's keys never reach a menu accelerator).
  const shown = (): Promise<boolean> => paletteShown(mozel);
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(true);
  await expect(overlay.locator('.palette input')).toBeFocused();
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(false);
  // And a third time it is there again, with the keyboard in its field.
  await menuCommand(mozel, 'New Tab');
  await expect.poll(shown).toBe(true);
  await expect(overlay.locator('.palette input')).toBeFocused();
  await overlay.keyboard.press('Escape');
  await expect.poll(shown).toBe(false);
});
