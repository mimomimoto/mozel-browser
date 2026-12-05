// Saving what a conversation shows, on a thread T3 Code holds (the stand-in, e2e/fixtures/t3-fake.mjs): a picture of the
// answer (read from the folder, drawn as a data address), a picture that was sent (read from T3's server at its signed
// address), a code block, a Mermaid diagram (SVG and PNG), a table (CSV) and a call's change (a patch). Each offers
// Save…; the system's dialog is stood in for in main and answers a path in this suite's folder, and the exact bytes land
// there; the toast offers Show in Finder. Pictures go into MOZEL_SHOTS when it is set.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, namedKeys, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
/** A PNG of one colour at its own size (as e2e/t3-chat.spec.ts makes one). */
function solidPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3, 0);
  for (let x = 0; x < width; x += 1) row.set([47, 143, 143], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Two pictures of their own sizes (320 × 200 and 2 × 2), to tell them apart by their bytes.
const SHOT_PNG = solidPng(320, 200);
const SENT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkYPjPwMDAwMDEwMDAAAAOGgEDEoQJ5wAAAABJRU5ErkJggg==', 'base64');
const ANSWER = [
  'Here is what I made.',
  '',
  '![a shot](shots/shot.png)',
  '',
  '```ts',
  'export const answer = 42;',
  '```',
  '',
  '```mermaid',
  'graph TD; A-->B',
  '```',
  '',
  '| Name | Note |',
  '| --- | --- |',
  '| =SUM(1) | a, b |',
].join('\n');

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const turns = () => conv().locator('.cv-turn');
const turn = (index: number) => turns().nth(index);
const menuRow = (label: RegExp) => mozel.chrome.locator('.cv-menu .cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: label }) });
const toast = () => mozel.chrome.locator('.toast');
/** A picture of the window, light and dark (the pointer stays where it was), when MOZEL_SHOTS names a folder. */
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await mozel.chrome.waitForTimeout(400);
};
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 30_000 }).toBe('idle');
const ended = async (index: number): Promise<void> => {
  await expect(turns()).toHaveCount(index + 1, { timeout: 20_000 });
  await expect(turn(index).locator('.cv-foot')).toHaveClass(/completed/, { timeout: 30_000 });
  await idle(threadId);
};

let base = '';
let repo = '';
let saves = '';
let threadId = '';

/** The save dialog answers `file` next time (in main: the page never sees it), and what it proposed is kept. */
const saveAs = (file: string) =>
  mozel.app.evaluate(({ dialog }, chosen) => {
    const kept = globalThis as unknown as { __proposed: string[] };
    kept.__proposed ??= [];
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const options = (args.length > 1 ? args[1] : args[0]) as { defaultPath?: string };
      // The name it proposed (main's `path` is not in this scope: the last part by hand).
      kept.__proposed.push((options.defaultPath ?? '').split('/').pop() ?? '');
      return Promise.resolve({ canceled: false, filePath: chosen });
    });
  }, file);
const proposed = () => mozel.app.evaluate(() => (globalThis as unknown as { __proposed?: string[] }).__proposed?.at(-1) ?? null);
/** Waits for the file and for the toast that says so, with its Show in Finder. */
const savedAt = async (file: string): Promise<Buffer> => {
  await expect.poll(() => existsSync(file), { timeout: 15_000 }).toBe(true);
  await expect(toast()).toContainText(`Saved ${path.basename(file)}`);
  await expect(toast().locator('.toast-undo')).toHaveText('Show in Finder');
  return readFileSync(file);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-chat-downloads-')));
  repo = path.join(base, 'atlas');
  saves = path.join(base, 'saved');
  mkdirSync(path.join(repo, 'shots'), { recursive: true });
  mkdirSync(saves);
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n');
  writeFileSync(path.join(repo, 'shots/shot.png'), SHOT_PNG);
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', MOZEL_OPEN_PATH_LOG: path.join(base, 'opened-paths.log') } });
  // Menus of main are kept, not shown; Show in Finder is noted, not done.
  await mozel.app.evaluate(({ shell }) => {
    (shell as unknown as { showItemInFolder: (file: string) => void }).showItemInFolder = (file: string) => {
      (globalThis as unknown as { __revealed: string[] }).__revealed = [...((globalThis as unknown as { __revealed?: string[] }).__revealed ?? []), file];
    };
  });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: true } });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  fake.addProjectElsewhere({ title: 'atlas', root: repo });
  fake.nextAnswer(ANSWER);
  const made = (await bridge('task:create', { prompt: 'Make me some things', presetId: 'claude', cwd: repo, isolation: 'local', start: { access: 'supervised', model: 'claude-haiku-5-5' } })) as { taskId: string };
  threadId = made.taskId;
  await expect(conv()).toBeVisible({ timeout: 20_000 });
  await ended(0);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a picture of the answer is saved at its own size and in its own format; its press stands on it on hover and with the keyboard', async () => {
  const said = turn(0).locator('.cv-said');
  const picture = said.locator('.cv-pic-keep').first();
  await expect(picture.locator('.md-local-image.shown img')).toHaveCount(1);
  await expect.poll(() => picture.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(320);
  const press = picture.locator('.cv-pic-save');
  await expect(press).toHaveAttribute('aria-label', 'Save image…');
  // Out of sight until the pointer is over the picture.
  await mozel.chrome.mouse.move(2, 2);
  await expect(press).toHaveCSS('opacity', '0');
  await picture.hover();
  await expect(press).toHaveCSS('opacity', '1');
  await shoot('chat-downloads-picture-hover');
  const file = path.join(saves, 'shot-saved.png');
  await saveAs(file);
  await press.click();
  expect(await savedAt(file)).toEqual(SHOT_PNG);
  expect(await proposed()).toBe('shot.png');
  // Never runnable.
  expect(statSync(file).mode & 0o111).toBe(0);
  // Show in Finder shows that file, and nothing is opened.
  await toast().locator('.toast-undo').click();
  await expect.poll(() => mozel.app.evaluate(() => (globalThis as unknown as { __revealed?: string[] }).__revealed ?? [])).toEqual([file]);
  expect(existsSync(path.join(base, 'opened-paths.log'))).toBe(false);
  // With the keyboard: the press is reached by Tab from the picture, and is simply there (no fade).
  await mozel.chrome.mouse.move(2, 2);
  await picture.locator('.md-local-image').focus();
  await mozel.chrome.keyboard.press('Tab');
  await expect(press).toBeFocused();
  await expect(press).toHaveCSS('opacity', '1');
  await expect(press).toHaveCSS('transition-duration', '0s');
  // Its menu offers it too, and the picture shown whole carries a Save of its own.
  await picture.locator('.md-local-image').click({ button: 'right' });
  await expect(menuRow(/^Save Image…$/)).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await picture.locator('.md-local-image').click();
  const viewer = conv().locator('.cv-picview');
  await expect(viewer.locator('.cv-picview-save')).toHaveAttribute('title', 'Save Image…');
  const again = path.join(saves, 'shot-from-viewer.png');
  await saveAs(again);
  await viewer.locator('.cv-picview-save').click();
  expect(await savedAt(again)).toEqual(SHOT_PNG);
  // The press did not close the picture; Escape does.
  await expect(viewer).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

test('a code block is saved with its language’s extension; a table as CSV whose cells run no formula', async () => {
  const said = turn(0).locator('.cv-said');
  const pre = said.locator('pre[data-lang="ts"]');
  await pre.hover();
  await expect(pre.locator('.cv-save-code')).toHaveAttribute('title', 'Save code…');
  await shoot('chat-downloads-code-hover');
  const code = path.join(saves, 'answer.ts');
  await saveAs(code);
  await pre.locator('.cv-save-code').click();
  expect((await savedAt(code)).toString('utf8')).toBe('export const answer = 42;\n');
  expect(await proposed()).toBe('snippet.ts');
  const table = said.locator('.cv-table-keep');
  await table.hover();
  await expect(table.locator('.cv-save-table')).toHaveCSS('opacity', '1');
  // The press belongs to the table: at its own top right, not at the column's far edge (a small table).
  const corner = await table.evaluate((holder) => {
    // The cells as drawn (a row's box; the table's own box may be stretched to the column).
    const cells = holder.querySelector('table tr')!.getBoundingClientRect();
    const tools = holder.querySelector('.cv-table-tools')!.getBoundingClientRect();
    const said = holder.closest('.cv-turn')!.getBoundingClientRect();
    return { right: cells.right - tools.right, top: tools.top - cells.top, cells: cells.width, column: said.width };
  });
  expect(corner.right, JSON.stringify(corner)).toBeGreaterThanOrEqual(0);
  expect(corner.right, JSON.stringify(corner)).toBeLessThanOrEqual(8);
  expect(corner.top, JSON.stringify(corner)).toBeGreaterThanOrEqual(0);
  expect(corner.top, JSON.stringify(corner)).toBeLessThanOrEqual(8);
  expect(corner.cells, JSON.stringify(corner)).toBeLessThan(corner.column / 2);
  await shoot('chat-downloads-table-hover');
  const csv = path.join(saves, 'table.csv');
  await saveAs(csv);
  await table.locator('.cv-save-table').click();
  expect((await savedAt(csv)).toString('utf8')).toBe(`Name,Note\r\n'=SUM(1),"a, b"\r\n`);
  expect(await proposed()).toBe('Make me some things table.csv');
});

test('a Mermaid diagram is saved as SVG and as PNG, drawn again by main', async () => {
  const figure = turn(0).locator('.md-diagram');
  await expect(figure.locator('.md-diagram-picture')).toHaveAttribute('src', /^data:image\/svg\+xml/, { timeout: 20_000 });
  const press = figure.locator('.md-diagram-save');
  await expect(press).toHaveText('Save…');
  await press.scrollIntoViewIfNeeded();
  await press.click();
  await expect(menuRow(/^Save as PNG…$/)).toBeVisible();
  await shoot('chat-downloads-diagram-menu');
  await mozel.chrome.keyboard.press('Escape');
  const svg = path.join(saves, 'diagram.svg');
  await saveAs(svg);
  await press.click();
  await menuRow(/^Save as SVG…$/).click();
  const svgText = (await savedAt(svg)).toString('utf8');
  expect(svgText.startsWith('<svg')).toBe(true);
  // What is saved is what is shown: the same drawing as the page's picture (each drawing has an id of its own).
  const shown = await figure.locator('.md-diagram-picture').evaluate((img) => decodeURIComponent((img as HTMLImageElement).src.replace(/^data:image\/svg\+xml;charset=utf-8,/, '')));
  const unnumbered = (svg: string) => svg.replace(/diagram-\d+/g, 'diagram');
  expect(unnumbered(svgText) === unnumbered(shown)).toBe(true);
  const png = path.join(saves, 'diagram.png');
  await saveAs(png);
  await press.click();
  await menuRow(/^Save as PNG…$/).click();
  const pngBytes = await savedAt(png);
  expect([...pngBytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Twice the drawing's size.
  const size = await figure.locator('.md-diagram-picture').evaluate((img) => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight]);
  expect([pngBytes.readUInt32BE(16), pngBytes.readUInt32BE(20)]).toEqual(size.map((n) => Math.round(n * 2)));
});

test('a picture the user sent is saved as T3 keeps it', async () => {
  fake.nextAnswer('Seen.');
  await bridge('agent:send', { threadId, text: 'Look at this', images: [{ mediaType: 'image/png', data: SENT_PNG.toString('base64') }] });
  await ended(1);
  const pic = turn(1).locator('.cv-you-pics .cv-pic-keep');
  await expect.poll(() => pic.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(2);
  await pic.hover();
  await shoot('chat-downloads-sent-hover');
  const file = path.join(saves, 'sent.png');
  await saveAs(file);
  await pic.locator('.cv-pic-save').click();
  expect(await savedAt(file)).toEqual(SENT_PNG);
});

test('a call’s change is saved as a patch, read by main from the call; a picture the agent looked at as itself', async () => {
  // T3 sends the change with its own diff on the item (the recordings carry none), in the last turn.
  const DIFF = '--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1,3 +1,3 @@\n export function parse(text: string): string[] {\n-  return text.split(",");\n+  return text.split(";");\n }';
  fake.editedElsewhere(threadId.slice(3), { file: path.join(repo, 'src/parser.ts'), diff: DIFF });
  const entries = () => bridge('agent:view', { threadId }).then((view) => (view as { thread: { entries: Array<{ kind: string; id: string; diff?: string }> } }).thread.entries);
  await expect.poll(async () => (await entries()).some((entry) => entry.kind === 'tool' && entry.diff === DIFF), { timeout: 15_000 }).toBe(true);
  const edit = (await entries()).find((entry) => entry.kind === 'tool' && entry.diff === DIFF)!;
  const call = conv().locator(`.cv-call[data-call="${edit.id}"]`);
  // Folded into the turn's line once the turn has ended: unfolded first.
  if ((await call.count()) === 0) await turns().last().locator('.cv-turn-fold').click();
  await call.locator('.cv-call-line').click();
  const press = call.locator('.cv-save-patch');
  await expect(press).toHaveText('Save patch…');
  await press.scrollIntoViewIfNeeded();
  await shoot('chat-downloads-patch');
  const file = path.join(saves, 'parser.patch');
  await saveAs(file);
  await press.click();
  expect((await savedAt(file)).toString('utf8')).toBe(`${DIFF}\n`);
  expect(await proposed()).toBe('parser.ts.patch');
  // A picture the agent looked at (Codex's view_image), drawn in the turn: saved as the file it is.
  const looked = path.join(repo, 'shots/looked.png');
  writeFileSync(looked, SENT_PNG);
  fake.viewedElsewhere(threadId.slice(3), looked);
  const keep = conv().locator(`.cv-pic-keep:has(> .md-local-image[data-src="${looked}"])`);
  await expect.poll(() => keep.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBe(2);
  await keep.hover();
  const saved = path.join(saves, 'looked.png');
  await saveAs(saved);
  await keep.locator('.cv-pic-save').click();
  expect(await savedAt(saved)).toEqual(SENT_PNG);
  expect(await proposed()).toBe('looked.png');
});

test('the page never names where to write, and the window names no key', async () => {
  // A request that carries a path, or a picture of the web that is not https, is refused before main does anything.
  await expect(bridge('chat:save', { threadId, what: { kind: 'code', lang: 'ts', text: 'x' }, path: path.join(saves, 'evil') })).rejects.toThrow();
  await expect(bridge('chat:save', { threadId, what: { kind: 'code', lang: 'ts', text: 'x', path: path.join(saves, 'evil') } })).rejects.toThrow();
  await expect(bridge('chat:save', { threadId, what: { kind: 'web-picture', url: 'http://127.0.0.1/a.png' } })).rejects.toThrow();
  expect(existsSync(path.join(saves, 'evil'))).toBe(false);
  expect(await namedKeys(mozel.chrome)).toEqual([]);
});
