// A board: notes, shapes and arrows on a canvas, kept as a file in the notes
// folder and drawn by the editor in the place of the file's text. Drawn here with the pointer and
// the keys, as a person does; what is on the board is read from the page, and what is kept from
// the file on disk.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type CDPSession } from '@playwright/test';
import { parseBoard, type Board, type BoardArrow, type BoardShape } from '../src/shared/board.ts';
import { launchMozel, menuCommand, namedKeys, type App } from './helpers.ts';

let mozel: App;
let file = '';

const view = () => mozel.chrome.locator('.board .board-view');
/** A place on the board (its own coordinates) as a place in the window. The board shows its origin in the middle until it is moved. */
const at = async (x: number, y: number): Promise<{ x: number; y: number }> => {
  const box = (await view().boundingBox())!;
  const pan = await mozel.chrome.evaluate(() => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.board-world')!).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  return { x: box.x + pan.x + x * pan.zoom, y: box.y + pan.y + y * pan.zoom };
};
const drag = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
  const { mouse } = mozel.chrome;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
  await mouse.move(to.x, to.y, { steps: 3 });
  await mouse.up();
};
const tool = (name: string): Promise<void> => mozel.chrome.locator(`.board-tool[title="${name}"]`).click();
/** What the file on disk holds. */
const kept = async (): Promise<Board> => parseBoard(await readFile(file, 'utf8')).board;
const shapes = async (): Promise<BoardShape[]> => (await kept()).items.filter((item): item is BoardShape => item.kind !== 'arrow');
const arrows = async (): Promise<BoardArrow[]> => (await kept()).items.filter((item): item is BoardArrow => item.kind === 'arrow');
/** The words on the board, as drawn, in the order of the shapes. */
const words = (): Promise<string[]> => mozel.chrome.locator('.board-shape .board-text').allTextContents();
/** Every arrow as drawn: where its line begins and ends, in whole pixels of the board. */
const lines = (): Promise<number[][]> =>
  mozel.chrome.evaluate(() => [...document.querySelectorAll('.board-arrow line')].map((line) => ['x1', 'y1', 'x2', 'y2'].map((name) => Math.round(Number(line.getAttribute(name))))));
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.beforeAll(async () => {
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('New Board makes a file in the notes folder and opens it as a board; a shape that is drawn and named is in the file by itself', async () => {
  const { chrome } = mozel;
  // In the menu and in the dock, as a shape; no key is named in the window.
  expect(await mozel.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.some((top) => top.submenu?.items.some((item) => item.label === 'New Board')))).toBe(true);
  await menuCommand(mozel, 'New Board');
  await expect(view()).toBeVisible();
  await expect(view()).toBeFocused();
  const notes = path.join(mozel.userData, 'notes');
  // The board, and beside it its companion for people and AI agents.
  const names = (await readdir(notes)).sort();
  expect(names).toHaveLength(2);
  expect(names[0]).toMatch(/^\d{4}-\d\d-\d\d \d{4}\.board$/);
  expect(names[1]).toBe(`${names[0]}.md`);
  file = path.join(notes, names[0]!);
  expect(await readFile(file, 'utf8')).toBe('{\n  "mozel-board": 1,\n  "items": []\n}\n');
  await expect(chrome.locator('.statusbar')).toContainText('0 items');
  // Its row names no folder (Mozel's own boards folder says nothing) and the board draws no dots.
  await expect(chrome.locator('.sidebar:not(.sidebar-right) .item.active .where')).toHaveCount(0);
  expect(await view().evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none');
  // Seven tools and seven colours, each a shape with a name for whoever asks; the one in use is marked.
  expect(await chrome.locator('.board-tool').evaluateAll((els) => els.map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-pressed')]))).toEqual([
    ['Select', 'true'], ['Note', 'false'], ['Box', 'false'], ['Ellipse', 'false'], ['Diamond', 'false'], ['Text', 'false'], ['Arrow', 'false'],
  ]);
  await expect(chrome.locator('.board-colour')).toHaveCount(7);
  expect(await chrome.locator('.board-tools').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(50);
  expect(await namedKeys(chrome)).toEqual([]);
  // A box, drawn from corner to corner; its corners land on the grid (8 px), its words are typed at once, and Escape is "done".
  // A new board shows its origin in the middle, also when its pane had no size yet as it was shown (as on a loaded
  // machine). Within the middle half: the pane may change its height a little after.
  await expect
    .poll(() =>
      chrome.evaluate(() => {
        const world = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.board-world')!).transform);
        const box = document.querySelector('.board .board-view')!;
        return [world.e, world.f].map((at, i) => {
          const size = [box.clientWidth, box.clientHeight][i]!;
          return at > size / 4 && at < (size * 3) / 4;
        });
      }),
    )
    .toEqual([true, true]);
  await tool('Box');
  await drag(await at(-260, -120), await at(-100, -40));
  await expect(chrome.locator('.board-shape.editing .board-text')).toBeFocused();
  await chrome.keyboard.type('Idea');
  await chrome.keyboard.press('Escape');
  await expect(view()).toBeFocused();
  expect(await words()).toEqual(['Idea']);
  // The tool goes back to Select, and the file holds the box without anyone saving it.
  await expect(chrome.locator('.board-tool[title="Select"]')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(shapes).toEqual([expect.objectContaining({ kind: 'box', x: -256, y: -120, w: 160, h: 80, text: 'Idea', colour: 'plain' })]);
  await expect(chrome.locator('.statusbar')).toContainText('1 item');
  // A click with a tool puts a shape down at its usual size, its middle where the click was.
  await tool('Diamond');
  const middle = await at(120, -80);
  await chrome.mouse.click(middle.x, middle.y);
  await chrome.keyboard.type('Worth it?');
  await chrome.keyboard.press(`${MOD}+Enter`);
  await expect.poll(shapes).toEqual([expect.anything(), expect.objectContaining({ kind: 'diamond', x: 48, y: -136, w: 152, h: 112, text: 'Worth it?' })]);
});

test('an arrow holds on to its shapes: drawn with the tool, or from a shape\'s dot into the open, where a twin stands ready; what moves takes its arrows along', async () => {
  const { chrome } = mozel;
  // With the tool, from the box to the diamond: it ends where it meets each of them.
  await tool('Arrow');
  await drag(await at(-180, -80), await at(120, -80));
  await expect.poll(arrows).toEqual([expect.objectContaining({ from: { shape: (await shapes())[0]!.id }, to: { shape: (await shapes())[1]!.id } })]);
  // (The box ends at x = -96, the diamond's left tip is at x = 48, and both have their middles at y = -80.)
  expect(await lines()).toEqual([[-96, -80, 48, -80]]);
  // From the dot under the diamond into the open: another diamond, joined, and its words are asked for.
  const diamond = await at(124, -80);
  await chrome.mouse.click(diamond.x, diamond.y);
  const dot = (await chrome.locator('.board-link[data-side="s"]').boundingBox())!;
  await drag({ x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 }, await at(124, 130));
  await expect(chrome.locator('.board-shape.editing .board-text')).toBeFocused();
  await chrome.keyboard.type('Build it');
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).map((shape) => [shape.kind, shape.text, shape.x, shape.y])).toEqual([
    ['box', 'Idea', -256, -120],
    ['diamond', 'Worth it?', 48, -136],
    ['diamond', 'Build it', 48, 72],
  ]);
  expect(await lines()).toEqual([[-96, -80, 48, -80], [124, -24, 124, 72]]);
  // The box is taken somewhere else: its arrow comes along, and still ends at the diamond's edge.
  await drag(await at(-180, -80), await at(-180, 40));
  await expect.poll(async () => (await shapes())[0]!.y).toBe(0);
  const moved = (await lines())[0]!;
  expect(moved.slice(0, 2)).not.toEqual([-96, -80]);
  expect(moved[2]).toBeGreaterThanOrEqual(48);
  expect(moved[2]).toBeLessThan(124);
  // One step back is the move, whole; forward again brings it back.
  await chrome.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => (await shapes())[0]!.y).toBe(-120);
  expect((await lines())[0]).toEqual([-96, -80, 48, -80]);
  await chrome.keyboard.press(`Shift+${MOD}+z`);
  await expect.poll(async () => (await shapes())[0]!.y).toBe(0);
  await chrome.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => (await shapes())[0]!.y).toBe(-120);
  // A shape that is removed takes the arrows that held on to it.
  await chrome.mouse.click(diamond.x, diamond.y);
  await chrome.keyboard.press('Backspace');
  await expect.poll(async () => [(await shapes()).map((shape) => shape.text), (await arrows()).length]).toEqual([['Idea', 'Build it'], 0]);
  await chrome.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => [(await shapes()).length, (await arrows()).length]).toEqual([3, 2]);
});

test('a note is made with two clicks on the open board and grows with its words; a colour, a copy, several at once', async () => {
  const { chrome } = mozel;
  const open = await at(-220, 150);
  await chrome.mouse.dblclick(open.x, open.y);
  await expect(chrome.locator('.board-shape.k-note.editing .board-text')).toBeFocused();
  await chrome.keyboard.type('Memo: ask about the budget, then write the plan. This line is long enough to wrap, and the note grows with it.');
  await chrome.keyboard.press('Escape');
  // It was 120 high; the words needed more.
  await expect.poll(async () => (await shapes()).at(-1)).toEqual(expect.objectContaining({ kind: 'note', colour: 'yellow', w: 160 }));
  const note = (await shapes()).at(-1)!;
  expect(note.h).toBeGreaterThan(120);
  expect(await chrome.locator('.board-shape.k-note').evaluate((el) => el.querySelector('.board-text')!.scrollHeight <= el.clientHeight)).toBe(true);
  // Its colour, from the strip; the strip marks the colour of what is selected.
  await chrome.locator('.board-colour[title="Rose"]').click();
  await expect.poll(async () => (await shapes()).at(-1)!.colour).toBe('rose');
  await expect(chrome.locator('.board-colour[title="Rose"]')).toHaveAttribute('aria-pressed', 'true');
  // A copy stands beside it, selected.
  await chrome.keyboard.press(`${MOD}+d`);
  await expect.poll(async () => (await shapes()).filter((shape) => shape.kind === 'note').map((shape) => [shape.x - note.x, shape.y - note.y, shape.colour])).toEqual([[0, 0, 'rose'], [16, 16, 'rose']]);
  await chrome.keyboard.press('Backspace');
  await expect.poll(async () => (await shapes()).filter((shape) => shape.kind === 'note').length).toBe(1);
  // A rectangle drawn over the open board selects what lies wholly in it: the two diamonds and the arrow between them.
  await drag(await at(20, -160), await at(230, 200));
  await expect(chrome.locator('.board-shape.selected')).toHaveCount(2);
  await expect(chrome.locator('.board-arrow.selected')).toHaveCount(1);
  // Moved by a key, a grid step at a time, together.
  await chrome.keyboard.press('ArrowRight');
  await expect.poll(async () => (await shapes()).filter((shape) => shape.kind === 'diamond').map((shape) => shape.x)).toEqual([56, 56]);
  await chrome.keyboard.press(`${MOD}+z`);
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.board-shape.selected')).toHaveCount(0);
});

test('a note takes Japanese: the keys of a word that is being composed are the input method\'s, also Return', async () => {
  const { chrome } = mozel;
  const cdp: CDPSession = await chrome.context().newCDPSession(chrome);
  const key = (type: 'rawKeyDown' | 'keyUp', more: Record<string, string> = {}): Promise<unknown> => cdp.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, ...more });
  await tool('Text');
  const place = await at(-240, -200);
  await chrome.mouse.click(place.x, place.y);
  await expect(chrome.locator('.board-shape.k-text.editing .board-text')).toBeFocused();
  for (const step of ['け', 'けい', 'けいか', 'けいかく']) {
    await key('rawKeyDown');
    await cdp.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
    await key('keyUp');
  }
  // Return and Escape while the word is open: the text is still being written.
  await key('rawKeyDown', { key: 'Enter', code: 'Enter' });
  await key('keyUp', { key: 'Enter', code: 'Enter' });
  await key('rawKeyDown', { key: 'Escape', code: 'Escape' });
  await key('keyUp', { key: 'Escape', code: 'Escape' });
  await expect(chrome.locator('.board-shape.k-text.editing .board-text')).toBeFocused();
  await key('rawKeyDown');
  await cdp.send('Input.insertText', { text: '計画' });
  await key('keyUp');
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).find((shape) => shape.kind === 'text')?.text).toBe('計画');
  // Plain text with no words in it is not left on the board.
  await tool('Text');
  const empty = await at(-240, 260);
  await chrome.mouse.click(empty.x, empty.y);
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).filter((shape) => shape.kind === 'text').length).toBe(1);
  await cdp.detach();
});

test('a board is there again after a restart, takes what another program wrote into its file, and does not draw or write over a file that is not a board', async () => {
  const earlier = await kept();
  expect(earlier.items.length).toBeGreaterThan(4);
  // Everything is moved down a step and Mozel is quit at once. A board saves itself 0.4 s after a
  // change: that moment is not over, and the move is kept all the same (Mozel keeps what saves
  // itself before it goes).
  await mozel.chrome.keyboard.press(`${MOD}+a`);
  await mozel.chrome.keyboard.press('ArrowDown');
  expect(await kept()).toEqual(earlier);
  const userData = mozel.userData;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  const before = await kept();
  const heights = (board: Board): number[] => board.items.flatMap((item) => (item.kind === 'arrow' ? [] : [item.y]));
  expect(heights(before)).toEqual(heights(earlier).map((y) => y + 8));
  mozel = await launchMozel(userData);
  const { chrome } = mozel;
  await expect(view()).toBeVisible();
  expect(await words()).toEqual(before.items.filter((item) => item.kind !== 'arrow').map((item) => item.text));
  await expect(chrome.locator('.board-arrow')).toHaveCount(2);
  expect(await kept()).toEqual(before);
  // Everything on it is in sight when it is opened.
  expect(
    await chrome.evaluate(() => {
      const frame = document.querySelector('.board-view')!.getBoundingClientRect();
      return [...document.querySelectorAll('.board-shape')].every((el) => {
        const box = el.getBoundingClientRect();
        return box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
      });
    }),
  ).toBe(true);
  // Another program writes the file (a board is a file like any other: it can be kept in git, or made by a script).
  await writeFile(file, '{"mozel-board": 1, "items": [{"id": "one", "kind": "ellipse", "x": 0, "y": 0, "w": 144, "h": 96, "text": "From outside", "colour": "green"}]}\n');
  await expect.poll(words).toEqual(['From outside']);
  await expect(chrome.locator('.board-shape.k-ellipse.c-green')).toHaveCount(1);
  // A file that is not a board says so; nothing is drawn, the tools are away, and the file stays as it is.
  await writeFile(file, 'not a board at all\n');
  await expect(chrome.locator('.board-problem')).toHaveText('This file is not a board: its text is not JSON.');
  await expect(view()).toBeHidden();
  await expect(chrome.locator('.board-tools')).toBeHidden();
  await expect(chrome.locator('.statusbar')).toContainText('Not a board');
  await chrome.waitForTimeout(900);
  expect(await readFile(file, 'utf8')).toBe('not a board at all\n');
  // Put right again from outside, it is a board again.
  await writeFile(file, '{\n  "mozel-board": 1,\n  "items": []\n}\n');
  await expect(view()).toBeVisible();
  await expect(chrome.locator('.board-shape')).toHaveCount(0);
});
