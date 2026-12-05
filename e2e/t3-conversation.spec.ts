// The conversation view on a thread T3 Code holds (docs/decisions/0015-engine-to-t3.md, phase 0), against the stand-in
// for T3's server (e2e/fixtures/t3-fake.mjs). The agent's answers are the recorded prose run with each test's words put
// where the recording had the agent's (`nextAnswer`); an approval is the recorded one (run3). Pictures go into
// MOZEL_SHOTS when it is set.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX } from '../src/shared/material.ts';
import { clipsOf } from '../src/shared/context-clip.ts';
import { displayHost } from '../src/shared/url.ts';
import { launchMozel, menuCommand, namedKeys, startServer, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const FIX = path.join(import.meta.dirname, 'fixtures');
/** The stand-in for a program that writes speech down, and where it notes each run. */
const TRANSCRIBER = path.join(FIX, 'fake-transcriber.mjs');
// A picture of 1 × 1 pixel: what the window's picture is made from does not matter here.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
/** How long the stand-in holds the windows of other apps back (windows-wait). */
const WINDOWS_DELAY = 2500;

interface Snapshot {
  activeSpaceId: string;
  spaces: Array<{ id: string; activeItemId: string | null; itemIds: string[]; groups: Array<{ id: string; name: string; root: string | null }>; groupOf: Record<string, string>; splits: Array<{ id: string; itemIds: string[] }> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string; cwd?: string; url?: string; filePath?: string | null }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const state = () => bridge('state:get') as Promise<Snapshot>;
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await state()).items).find((item) => item.threadId === threadId)?.id ?? null;
const frontItem = async () => {
  const snap = await state();
  const open = snap.spaces.find((s) => s.id === snap.activeSpaceId)!;
  return open.activeItemId ? snap.items[open.activeItemId] : undefined;
};
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const turns = () => conv().locator('.cv-turn');
const turn = (index: number) => turns().nth(index);
/** What the agent said in a turn, block by block. */
const said = (index: number) => turn(index).locator('.cv-said');
const strip = () => mozel.chrome.locator('.threadbar');
const bead = (itemId: string) => row(itemId).locator('.pball');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
const lastDispatch = () => dispatches().at(-1);
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
/** The thread's status as Mozel's list has it (T3's run ended: idle). */
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 30_000 }).toBe('idle');
/** Sends a message from the field, as a person does: the words, then Return; with `answer`, that is what the agent says. */
const send = async (words: string, answer?: string): Promise<void> => {
  if (answer !== undefined) fake.nextAnswer(answer);
  await field().fill(words);
  await field().press('Enter');
};
/** Waits for the turn with this index to have ended, and for the thread to be at rest. */
const ended = async (index: number, how: 'completed' | 'interrupted' | 'failed' = 'completed'): Promise<void> => {
  await expect(turns()).toHaveCount(index + 1, { timeout: 20_000 });
  await expect(turn(index).locator('.cv-foot')).toHaveClass(new RegExp(how), { timeout: 30_000 });
  await idle(threadId);
};
/** The conversation's thread as the link has it. */
const thread = async () => ((await bridge('agent:view', { threadId })) as { thread: { draft: string; stash: string; entries: Array<{ kind: string; text?: string }> } }).thread;
/** The window is the one in use: a conversation on its stage counts as seen (the page is told as the app tells it). */
const focusWindow = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))?.webContents.send('window:focus', { focused: true }));
const menuLabels = () => mozel.app.evaluate(() => (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.map((entry) => entry.label) ?? []);
const pressMenu = (label: string) =>
  mozel.app.evaluate((_electron, wanted) => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === wanted);
    if (!entry) throw new Error(`no menu entry ${wanted}`);
    (entry as unknown as { click: () => void }).click();
  }, label);
/** The send picker: its page, whether it is up, and a press on a sign of it and on a conversation. */
const pickerPage = () => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
const pickerUp = () => mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().endsWith('/picker.html') && v.getVisible()));
const pickTo = async (sign: string | null): Promise<void> => {
  await expect.poll(pickerUp).toBe(true);
  if (sign) await pickerPage().locator(`.pk-act[aria-label="${sign}"]`).click();
  // The suite's own thread by its id (its branch, made above, shares its title).
  await pickerPage().locator(`.pk-row[data-thread="${threadId}"]`).click();
  await expect.poll(pickerUp).toBe(false);
};
const menuRow = (label: RegExp) => mozel.chrome.locator('.cv-menu .cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label', { hasText: label }) });
const more = async (label: RegExp): Promise<void> => {
  await conv().locator('.cv-more-menu').click();
  await menuRow(label).click();
};
const clipboard = () => mozel.app.evaluate(({ clipboard: board }) => board.readText());
const emptyClipboard = () => mozel.app.evaluate(({ clipboard: board }) => board.writeText(''));
const heardLog = () => path.join(base, 'transcriber.jsonl');

let base = '';
let repo = '';
/** The conversation of this suite: a T3 thread begun from Mozel in the project's folder (`t3-…`), and its tab. */
let threadId = '';
let tabId = '';
let reading = '';
/** How many turns the conversation has so far. */
let count = 0;
const FIRST = 'Greet the reader';
const TITLE = 'Greet the reader';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-conversation-')));
  repo = path.join(base, 'atlas');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  writeFileSync(path.join(repo, 'README.md'), '# Atlas\n\nA small project.\n');
  writeFileSync(path.join(repo, 'src/parser.ts'), 'export function parse(text: string): string[] {\n  return text.split(",");\n}\n');
  const front = path.join(base, 'Pull request 7.png');
  writeFileSync(front, Buffer.from(PNG, 'base64'));
  server = await startServer({
    '/': '<title>Reading</title><h1>A page</h1>',
    '/served': '<title>Served</title><p>What a command started.</p>',
  });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  // What the recorded command of thread A printed, as T3 gives it when asked (`getTurnItem`, once per command, when the
  // thread is first read): an address of this machine.
  fake.setOutput('echo spike-ok', `Serving at ${server.url}/served now.`);
  // The microphone of this suite is a made-up one (`--use-fake-device-for-media-stream`): no real device is ever
  // opened. The windows of other apps are held back and stood in for (windows-wait, window-shot).
  mozel = await launchMozel(undefined, {
    args: ['--use-mock-keychain', '--use-fake-device-for-media-stream'],
    env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', FAKE_TRANSCRIBER_LOG: heardLog(), MOZEL_FRONT_WINDOW: front, MOZEL_WINDOWS_DELAY_MS: String(WINDOWS_DELAY), MOZEL_OPEN_PATH_LOG: path.join(base, 'opened-paths.log') },
  });
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  // A preset with Claude's driver: the thread is launched on T3's Claude instance, on the recorded runs' model.
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: true } });
  // Paired by the call Settings makes (e2e/t3-link.spec.ts proves the page): Settings itself stays closed here, since
  // its send-key chooser names keys, which the conversation never does (the check below reads the whole page).
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  // A project of T3's whose folder is this Mac's: the thread's files are read from it.
  fake.addProjectElsewhere({ title: 'atlas', root: repo });
  await expect.poll(async () => (await state()).spaces.flatMap((space) => space.groups).some((group) => group.root === repo)).toBe(true);
  reading = ((await bridge('item:open-url', { input: `${server.url}/`, background: false })) as { itemId: string }).itemId;
  await expect(mozel.chrome.locator('.list .item', { hasText: 'Reading' })).toBeVisible();
  // The conversation: begun from Mozel in that folder, it is T3's thread, answered by the recorded prose run.
  fake.nextAnswer('Hello, reader. The parser lives in `src/parser.ts`, and the parser splits at commas.');
  const made = (await bridge('task:create', { prompt: FIRST, presetId: 'claude', cwd: repo, isolation: 'local', start: { access: 'supervised', model: 'claude-haiku-5-5' } })) as { taskId: string };
  expect(fake.commands.find((one) => one['type'] === 'launchThread')).toMatchObject({ modelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' } });
  threadId = made.taskId;
  expect(threadId).toMatch(/^t3-/);
  await expect.poll(() => itemOf(threadId)).not.toBeNull();
  tabId = (await itemOf(threadId))!;
  await expect(conv()).toBeVisible();
  await ended(0);
  count = 1;
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  await server?.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('all of the agent’s work is shown with what it says and what you said (Work shown is no setting)', async () => {
  await expect(bridge('settings:set', { agentWork: 'hidden' })).rejects.toThrow();
  // The file's chip shows its short name; the whole path is its label.
  await expect(said(0)).toHaveText(['Hello, reader. The parser lives in parser.ts, and the parser splits at commas.']);
  // A call that asks is shown; allowed, it stays in its line with what the agent says.
  void fake.approvalWaits(threadId.slice(3), 'Write spike.txt for me');
  await expect(ask()).toBeVisible({ timeout: 20_000 });
  await expect(ask()).toContainText('spike.txt');
  await expect(turn(count).locator('.cv-work')).toHaveCount(1);
  await ask().locator('button[data-choice="allow"]').click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['decision']).toBe('accept');
  await ended(count);
  count += 1;
  // Ended, the turn's work is one line above what it said; a press brings the call back.
  await expect(turn(count - 1).locator('.cv-work')).toHaveCount(0);
  await expect(said(count - 1)).toHaveText(['written.']);
  await turn(count - 1).locator('.cv-turn-fold').click();
  await expect(turn(count - 1).locator('.cv-work')).toHaveCount(1);
  await shoot('t3-cv-work');
});

test('an answer and its code block are copied; a passage is quoted into the field; sent messages come back with the arrow; a named file opens beside', async () => {
  const { chrome } = mozel;
  // Copy: the whole answer from its foot, and a block of code by its own button.
  await send('Show the change', 'Here is the change:\n```\nconst answer = 42;\n```');
  await ended(count);
  count += 1;
  const answer = turn(count - 1);
  await emptyClipboard();
  await answer.hover();
  await answer.getByRole('button', { name: 'Copy message' }).click();
  await expect.poll(clipboard).toContain('const answer = 42;');
  await emptyClipboard();
  await answer.locator('pre').hover();
  await answer.locator('.cv-copy').click();
  await expect.poll(async () => (await clipboard()).trim()).toBe('const answer = 42;');

  // Quote: words chosen in an answer offer "Quote"; its press puts them in the field as a quote.
  await send('What does it keep?', 'The parser keeps the query string.');
  await ended(count);
  count += 1;
  await chrome.evaluate(() => {
    const said = [...document.querySelectorAll('.pane.active .cv .cv-turn')].at(-1)!.querySelector('.cv-said p')!;
    const range = document.createRange();
    range.selectNodeContents(said);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector('.pane.active .cv .cv-scroll')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await conv().locator('.cv-quote').click();
  // A chip beside the field, the field itself left as it was, the keyboard in it.
  await expect(conv().locator('.cv-quote-chip .cv-quote-words')).toHaveText('The parser keeps the query string.');
  await expect(field()).toHaveValue('');
  await expect(field()).toBeFocused();
  await conv().locator('.cv-quote-chip .iconbtn').click();
  await expect(conv().locator('.cv-quote-chip')).toHaveCount(0);

  // Called back: at the top of an empty field the arrow brings the messages sent before, the newest first.
  await field().focus();
  await field().press('ArrowUp');
  await expect(field()).toHaveValue('What does it keep?');
  await field().press('Home');
  await field().press('ArrowUp');
  await expect(field()).toHaveValue('Show the change');
  await field().press('End');
  await field().press('ArrowDown');
  await field().press('End');
  await field().press('ArrowDown');
  await expect(field()).toHaveValue('');

  // A file the agent names opens in the app the system has for it, read from the thread's folder; the conversation
  // stays in front.
  await send('Where is it?', 'Look at `src/parser.ts` now.');
  await ended(count);
  count += 1;
  const named = turn(count - 1).locator('code.cv-path');
  // T3's file link: the short name shown, the whole path as its label.
  await expect(named).toHaveText('parser.ts');
  await expect(named).toHaveAttribute('aria-label', 'src/parser.ts');
  await named.click();
  const openedLog = path.join(base, 'opened-paths.log');
  await expect.poll(() => (existsSync(openedLog) ? readFileSync(openedLog, 'utf8') : ''), { timeout: 15_000 }).toContain(path.join(repo, 'src', 'parser.ts'));
  await expect(conv()).toBeVisible();
});

test('how full the context is stands under the field; pictures dropped on the conversation or chosen in the picker wait beside the field and go with the message', async () => {
  const { chrome } = mozel;
  // The context: a meter whose share and words come from what T3 reported for the last turn (the recorded prose run:
  // 44,322 of 1,000,000 tokens).
  const meter = conv().locator('.cv-bar .cv-meter');
  await expect(meter).toHaveCount(1);
  await expect(conv().locator('.cv-bar .cv-meter-btn')).toHaveAttribute('title', '4% of what the model can hold is in use (44.3k of 1.0M tokens)');
  expect(await meter.evaluate((el) => el.style.getPropertyValue('--share'))).toBe('0.044322');
  // Drawn as the planet's disc of 21 cells, filled from its lowest row: 4 % is one cell, the first of the lowest row, in
  // the quiet ink; nothing moves.
  expect(await meter.evaluate((el) => {
    const cells = [...el.querySelectorAll('.pxl-disc > i')];
    const lit = cells.flatMap((cell, i) => (cell.classList.contains('on') ? [i] : []));
    return { cells: cells.filter((cell) => !cell.classList.contains('x')).length, lit, moves: getComputedStyle(cells[21]!).animationName };
  })).toEqual({ cells: 21, lit: [21], moves: 'none' });

  // A drop of a picture on the conversation.
  await chrome.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 3);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'dropped.png', { type: 'image/png' }));
    const target = document.querySelector('.pane.active .cv')!;
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);

  // The picker: the clip's "A Picture…" asks the system's file chooser.
  const picture = path.join(base, 'chosen.png');
  writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkYPjPwMDAwMDEwMDAAAAOGgEDEoQJ5wAAAABJRU5ErkJggg==', 'base64'));
  await conv().locator('.cv-tool[title="Add a picture, a window or a file"]').click();
  const chooser = chrome.waitForEvent('filechooser');
  await menuRow(/^A Picture…$/).click();
  await (await chooser).setFiles(picture);
  await expect(conv().locator('.cv-pic img')).toHaveCount(2);
  // Drawn, both: the page's own policy lets them show.
  await expect.poll(() => chrome.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.pane.active .cv-pic img')].map((img) => img.naturalWidth))).toEqual([4, 2]);
  const before = fake.commands.filter((one) => one['type'] === 'persistChatAttachments').length;
  await send('Look at these', 'Seen.');
  await ended(count);
  count += 1;
  await expect(said(count - 1)).toHaveText(['Seen.']);
  // The pictures are T3's attachments (the bytes stay with it): the message shows them, each read from T3 at a signed
  // address when it is drawn, and none is named in the words.
  await expect(turn(count - 1).locator('.cv-you-text')).toHaveText('Look at these');
  const sent = turn(count - 1).locator('.cv-you-pic img');
  await expect.poll(() => sent.evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([4, 2]);
  expect(fake.commands.filter((one) => one['type'] === 'createAssetUrl').length).toBeGreaterThanOrEqual(2);
  // Pressed, a picture opens over the conversation; Escape closes it and gives the keyboard back to its thumbnail.
  await turn(count - 1).locator('.cv-you-pic').first().click();
  const viewer = conv().locator('.cv-picview');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.cv-picview-close')).toBeFocused();
  await expect.poll(() => viewer.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(4);
  await shoot('t3-cv-picture-open');
  await chrome.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(turn(count - 1).locator('.cv-you-pic').first()).toBeFocused();
  // The conversation is still open: Escape ended at the picture.
  await expect(conv()).toBeVisible();
  await expect(conv().locator('.cv-pic')).toHaveCount(0);
  // Both reached T3 as its own attachments, named in the message.
  const persisted = fake.commands.filter((one) => one['type'] === 'persistChatAttachments').slice(before);
  expect(persisted).toHaveLength(1);
  expect((persisted[0]!['attachments'] as Array<{ mimeType: string }>).map((one) => one.mimeType)).toEqual(['image/png', 'image/png']);
  expect((lastDispatch()!['attachments'] as unknown[]).length).toBe(2);
});

test('Find looks through the conversation: every place is marked, the one it is at is in view, and the bar counts them', async () => {
  const { chrome } = mozel;
  const bar = chrome.locator('.findbar');
  const marks = () => chrome.evaluate(() => [CSS.highlights.get('cv-find')?.size ?? 0, CSS.highlights.get('cv-find-at')?.size ?? 0]);
  await menuCommand(mozel, 'Find…');
  await expect(bar).toBeVisible();
  await expect(bar.locator('input')).toHaveAttribute('placeholder', 'Find in conversation');
  await expect(bar.locator('input')).toBeFocused();
  // What is in the conversation as it is shown: your words and the agent's, whatever their case.
  await bar.locator('input').fill('PARSER');
  await expect(bar.locator('.count')).toHaveText(/^\d+ \/ \d+$/);
  const [at, of] = ((await bar.locator('.count').textContent()) ?? '').split(' / ').map(Number);
  expect(of).toBeGreaterThan(2);
  expect(await marks()).toEqual([of, 1]);
  // Return goes to the next place, Shift Return to the one before; past the last comes the first.
  await bar.locator('input').press('Enter');
  await expect(bar.locator('.count')).toHaveText(`${(at! % of!) + 1} / ${of}`);
  await bar.locator('input').press('Shift+Enter');
  await expect(bar.locator('.count')).toHaveText(`${at} / ${of}`);
  // The place it is at is in view.
  const inView = () =>
    chrome.evaluate(() => {
      const place = [...(CSS.highlights.get('cv-find-at') ?? [])][0] as Range;
      const rect = place.getBoundingClientRect();
      const box = document.querySelector('.pane.active .cv-scroll')!.getBoundingClientRect();
      return rect.top >= box.top && rect.bottom <= box.bottom;
    });
  for (let step = 0; step < of!; step++) {
    await bar.locator('input').press('Enter');
    await expect.poll(inView).toBe(true);
  }
  // Words that stand nowhere; then the bar is closed, and its marks go with it.
  await bar.locator('input').fill('zebra crossing');
  await expect(bar.locator('.count')).toHaveText('No matches');
  expect(await marks()).toEqual([0, 0]);
  await bar.locator('input').fill('parser');
  await expect(bar.locator('.count')).toHaveText(/^\d+ \/ \d+$/);
  await bar.locator('input').press('Escape');
  await expect(bar).toBeHidden();
  expect(await marks()).toEqual([0, 0]);
});

test('Contents is not in More (T3 has none): the keys’ Previous and Next turn stay', async () => {
  const { chrome } = mozel;
  await conv().locator('.cv-more-menu').click();
  await expect(chrome.locator('.cv-menu')).toBeVisible();
  expect(await chrome.locator('.cv-menu .cv-menu-label').allTextContents()).not.toContain('Contents');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.cv-menu')).toHaveCount(0);
});

test('an answer says its model and its time, is quoted whole, and its shell block goes into a terminal of yours unrun', async () => {
  await send('Run this', 'Run this:\n```bash\necho pasted-by-test\n```');
  await ended(count);
  count += 1;
  const answer = turn(count - 1);
  // The model it ran on (the recorded run's, by the name T3's config gives it), and when it ended.
  await expect(answer.locator('.cv-foot-model')).toHaveText('Claude Haiku 5.5');
  await expect(answer.locator('.cv-foot-when')).toHaveText(/^\d{1,2}:\d{2}/);
  // T3 says no cost of a run: none is shown.
  await expect(answer.locator('.cv-foot-cost')).toHaveCount(0);
  // Quoted whole: a chip beside the field; sent, it goes first as a quote block, the user's words after it.
  await answer.locator('.cv-quote-all').click();
  await expect(conv().locator('.cv-quote-chip .cv-quote-words')).toHaveText(/^Run this: ```bash echo pasted-by-test/);
  await expect(field()).toBeFocused();
  await send('Why bash?', 'Because the shell is there.');
  await expect(conv().locator('.cv-quote-chip')).toHaveCount(0);
  await ended(count);
  count += 1;
  expect(lastDispatch()?.['text']).toBe('> Run this:\n> ```bash\n> echo pasted-by-test\n> ```\n\nWhy bash?');
  // The shell block offers a terminal of yours (the press itself is refused for a thread T3 holds:
  // docs/decisions/0015-engine-to-t3.md, F14).
  await answer.locator('pre[data-lang="bash"]').hover();
  await expect(answer.locator('pre[data-lang="bash"] .cv-to-terminal')).toBeVisible();
});

test('formulas in an answer are drawn as formulas, money stays words, and what cannot be read stays as written', async () => {
  await send('Some maths', 'The area is $\\pi r^2$, and $5 and $10 stay money.');
  await ended(count);
  count += 1;
  const inline = said(count - 1).first();
  await expect(inline).toContainText('The area is');
  // In a line: one formula, as MathML; the money is words.
  await expect(inline.locator('.cv-math math')).toHaveCount(1);
  await expect(inline.locator('.cv-math math mi', { hasText: 'π' })).toHaveCount(1);
  await expect(inline).toContainText('and $5 and $10 stay money.');
  // On a line of its own, and one that cannot be read.
  await send('On its own line', '$$E = mc^2$$');
  await ended(count);
  count += 1;
  await expect(said(count - 1).locator('.cv-math-block math[display="block"]')).toHaveCount(1);
  await send('A broken one', 'Broken: $\\frac{1}{$ stays.');
  await ended(count);
  count += 1;
  await expect(said(count - 1).locator('.cv-math.bad')).toHaveText('$\\frac{1}{$');
  await expect(said(count - 1).locator('math')).toHaveCount(0);
});

test('a Mermaid diagram in an answer is drawn apart and shown as a picture, its words a press away; one that does not read keeps its words', async () => {
  const fence = '```';
  await send('Draw it', `Here:\n${fence}mermaid\nflowchart LR\n  Ask --> Plan --> Build\n${fence}`);
  await ended(count);
  count += 1;
  const figure = turn(count - 1).locator('.md-diagram');
  const picture = figure.locator('.md-diagram-picture');
  await expect(picture).toBeVisible({ timeout: 20_000 });
  expect(await picture.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  await expect.poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
  await expect(figure.locator('pre')).toBeHidden();
  await figure.getByRole('button', { name: 'Code', exact: true }).click();
  await expect(figure.locator('pre')).toHaveText('flowchart LR\n  Ask --> Plan --> Build');
  await expect(picture).toBeHidden();
  await figure.getByRole('button', { name: 'Diagram', exact: true }).click();
  await expect(picture).toBeVisible();
  // One that does not read: its words stand, with why.
  await send('And a broken one', `${fence}mermaid\nflowchart LR\n  A -->\n${fence}`);
  await ended(count);
  count += 1;
  const broken = turn(count - 1).locator('.md-diagram');
  await expect(broken.locator('.md-diagram-note')).toHaveText(/^Not drawn: Parse error on line \d+$/, { timeout: 20_000 });
  await expect(broken.locator('pre')).toBeVisible();
  // It was drawn in a hidden window of its own, which has no bridge to Mozel.
  const drawer = await mozel.app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/diagram.html'));
    return win ? { visible: win.isVisible(), bridge: (await win.webContents.executeJavaScript('typeof window.mozel')) as string } : null;
  });
  expect(drawer).toEqual({ visible: false, bridge: 'undefined' });
});

test('a picture on this machine that an answer names is drawn in it; a file named like one that is none stays words', async () => {
  // `agent:picture` is routed for a thread T3 holds. A real picture of the repo's fixtures (16 × 16), as an agent would
  // leave one in the folder, and one it saved elsewhere and names by its whole path, as a `file:` address too (T3 Code
  // draws both).
  copyFileSync(path.resolve(FIX, 'hello-ext/icon.png'), path.join(repo, 'chart.png'));
  writeFileSync(path.join(repo, 'fake.png'), '<svg onload="alert(1)"></svg>');
  const away = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-picture-away-')));
  copyFileSync(path.resolve(FIX, 'hello-ext/icon.png'), path.join(away, 'shot.png'));
  await send('Show the chart', `Here: ![the chart](chart.png) and ![not one](fake.png) and ![far](../../etc/hosts.png) and ![the shot](${away}/shot.png) and ![by address](file://${away}/shot.png)`);
  await ended(count);
  count += 1;
  const answer = said(count - 1).last();
  await expect(answer.locator('.md-local-image.shown img')).toHaveCount(3, { timeout: 10_000 });
  await expect.poll(() => answer.locator('.md-local-image.shown img').evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([16, 16, 16]);
  expect(await answer.locator('.md-local-image.shown img').evaluateAll((imgs) => imgs.every((img) => /^data:image\/png;base64,/.test(img.getAttribute('src') ?? '')))).toBe(true);
  await expect(answer.locator('.md-local-image:not(.shown)')).toHaveText(['not one', 'far']);
});

test('Markdown as one writes it: a list goes on with Shift and Return, Tab nests an item, a fenced block opens and keeps its lines', async () => {
  const f = field();
  const sent = await turns().count();
  await f.fill('');
  await f.pressSequentially('- one');
  await f.press('Shift+Enter');
  await expect(f).toHaveValue('- one\n- ');
  // What the key wrote is taken back by the field's own undo, as typing is.
  await f.press('ControlOrMeta+z');
  await expect(f).toHaveValue('- one');
  await f.press('Shift+Enter');
  await f.pressSequentially('two');
  await f.press('Tab');
  await expect(f).toHaveValue('- one\n  - two');
  await f.press('Shift+Enter');
  await expect(f).toHaveValue('- one\n  - two\n  - ');
  // An empty item: out one level, then out of the list.
  await f.press('Shift+Enter');
  await expect(f).toHaveValue('- one\n  - two\n- ');
  await f.press('Shift+Enter');
  await expect(f).toHaveValue('- one\n  - two\n');
  // The list's signs stand on grounds of their own.
  await expect(conv().locator('.cv-grounds mark.bullet')).toHaveText(['-', '-']);
  // A fence and Return open a block; inside it Return is a new line, not a message.
  await f.pressSequentially('```');
  await f.press('Enter');
  await expect(f).toHaveValue('- one\n  - two\n```\n\n```');
  await f.pressSequentially('code');
  await f.press('Enter');
  await expect(f).toHaveValue('- one\n  - two\n```\ncode\n\n```');
  expect(await turns().count()).toBe(sent);
  await f.fill('');
});

test('nothing an agent writes is fetched or becomes markup, and no key is named in the conversation', async () => {
  await send('Try some markup', '![a picture](https://example.invalid/pixel.png) and <img src=x onerror=alert(1)> and [a link](https://example.com/)');
  await ended(count);
  count += 1;
  const answerEl = said(count - 1);
  await expect(answerEl).toContainText('and <img src=x onerror=alert(1)> and a link');
  // A picture on the web waits for a press that names its host: nothing is fetched before it.
  await expect(answerEl.locator('.md-image-ask')).toHaveText('a pictureShow · example.invalid');
  // No picture from the web anywhere in what the agent said: only a picture of the folder, read by Mozel as data (the
  // other pictures in the conversation are the user's own, sent earlier).
  await expect(answerEl.locator('img')).toHaveCount(0);
  // (Nor a diagram's: Mozel draws it apart and hands it over as data.)
  await expect(conv().locator('.cv-said img:not(.md-local-image img):not(.md-diagram-picture)')).toHaveCount(0);
  expect(await conv().locator('.md-local-image img, .md-diagram-picture[src]').evaluateAll((imgs) => imgs.every((img) => (img.getAttribute('src') ?? '').startsWith('data:image/')))).toBe(true);
  await expect(conv().locator('img')).toHaveCount((await conv().locator('.cv-you-pics img').count()) + (await conv().locator('.md-local-image img').count()) + (await conv().locator('.md-diagram-picture').count()));
  await expect(answerEl.locator('a')).toHaveText(['a link']);
  // With a menu open as well: tooltips, names and placeholders name no key.
  await conv().locator('.cv-more-menu').click();
  await expect(conv().locator('.cv-menu')).toBeVisible();
  expect(await namedKeys(mozel.chrome)).toEqual([]);
  await mozel.chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-menu')).toHaveCount(0);
});

test('a picture on the system clipboard, pasted as Edit › Paste does, waits beside the field; one dropped on the field too', async () => {
  // The real clipboard (a screenshot copied with ⌃⇧⌘4 lands there as PNG data) and the menu's own paste (`webContents.paste`).
  await field().focus();
  await mozel.app.evaluate(async ({ clipboard, ClipboardItem, nativeImage, webContents }) => {
    // A 4 × 3 picture drawn by the system, as a screenshot would be.
    const png = nativeImage.createEmpty().isEmpty() ? nativeImage.createFromBitmap(Buffer.alloc(4 * 3 * 4, 0x80), { width: 4, height: 3 }).toPNG() : Buffer.alloc(0);
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    webContents.getAllWebContents().find((one) => one.getURL().endsWith('/index.html'))!.paste();
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1, { timeout: 5_000 });
  await conv().locator('.cv-pic button[title="Take it out"]').first().click();
  await expect(conv().locator('.cv-pic img')).toHaveCount(0);
  // Dropped on the field itself (a file from the Finder): the conversation takes it, not the field's own default.
  await mozel.chrome.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'dropped.png', { type: 'image/png' }));
    const target = document.querySelector('.pane.active .cv-input')!;
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1, { timeout: 5_000 });
  await conv().locator('.cv-pic button[title="Take it out"]').first().click();
  await expect(conv().locator('.cv-pic img')).toHaveCount(0);
});

test('a drop that gives the page no file (macOS’s promise of one, as a screenshot’s thumbnail) takes the picture from the drag pasteboard', async () => {
  test.skip(process.platform !== 'darwin', 'the drag pasteboard is macOS’s');
  // What the thumbnail may leave on the drag pasteboard: a PNG and nothing the page can read. Put there by the system's
  // own scripting, then a drop with an empty DataTransfer, as Chromium gives one for a promise.
  const png = path.resolve(FIX, 'hello-ext/icon.png');
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); function run(argv) { const pb = $.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag); pb.clearContents; pb.setDataForType($.NSData.dataWithContentsOfFile(argv[0]), 'public.png'); return 'ok'; }`, png]);
  await mozel.chrome.evaluate(() => {
    const target = document.querySelector('.pane.active .cv-input')!;
    const data = new DataTransfer();
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1, { timeout: 10_000 });
  await expect.poll(() => mozel.chrome.evaluate(() => document.querySelector<HTMLImageElement>('.pane.active .cv-pic img')?.naturalWidth ?? 0)).toBe(16);
  await conv().locator('.cv-pic button[title="Take it out"]').first().click();
  await expect(conv().locator('.cv-pic img')).toHaveCount(0);
});

test('a picture pasted into the field waits beside it, is seen there, and goes with the message', async () => {
  // The clip offers a picture from the disk or another app's window (pressed, the window's list asks the system for
  // Screen Recording: not pressed here).
  await conv().locator('.cv-tool[title="Add a picture, a window or a file"]').click();
  await expect(conv().locator('.cv-menu .cv-menu-label')).toHaveText(['A Picture…', 'A Window…', 'A File…']);
  await mozel.chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-menu')).toHaveCount(0);
  await field().focus();
  await mozel.chrome.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 3);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
    document.querySelector('.pane.active .cv-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(conv().locator('.cv-pic img')).toHaveCount(1);
  // Drawn, not only placed: the page's own policy has to let it show.
  await expect.poll(() => mozel.chrome.evaluate(() => document.querySelector<HTMLImageElement>('.pane.active .cv-pic img')?.naturalWidth ?? 0)).toBe(4);
  await send('A pasted picture', 'Seen.');
  await ended(count);
  count += 1;
  await expect(said(count - 1)).toHaveText(['Seen.']);
  await expect(turn(count - 1).locator('.cv-you-text')).toHaveText('A pasted picture');
  await expect.poll(() => turn(count - 1).locator('.cv-you-pic img').evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth > 0))).toEqual([true]);
  await expect(conv().locator('.cv-pic')).toHaveCount(0);
  expect((lastDispatch()!['attachments'] as Array<{ type: string; name: string }>).map((one) => one.type)).toEqual(['image']);
});

test('a long paste stands beside the field as one thing, can be unfolded or taken out, and goes with the message in a fence', async () => {
  const paste = (text: string) =>
    mozel.chrome.evaluate((words) => {
      const data = new DataTransfer();
      data.setData('text/plain', words);
      return document.querySelector('.pane.active .cv-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  await field().focus();
  // A short paste is the field's own business: nothing is kept beside it (the event is left alone).
  expect(await paste('Short.')).toBe(true);
  await expect(conv().locator('.cv-paste')).toHaveCount(0);
  // One long line, and thirty lines: each is one thing beside the field, named by what it is.
  expect(await paste('x'.repeat(2100))).toBe(false);
  const lines = ['Pasted first.', ...Array.from({ length: 28 }, () => ''), 'Pasted last.'].join('\r\n');
  expect(await paste(lines)).toBe(false);
  await expect(conv().locator('.cv-paste-words')).toHaveText(['Pasted · 2,100 characters', 'Pasted · 30 lines']);
  await expect(field()).toHaveValue('');
  // With nothing written the button sends: a paste is something to send.
  await expect(conv().locator('.cv-send')).toBeEnabled();
  // Unfolded, it is in the field after all; taken out, it is gone.
  await conv().locator('.cv-paste').first().getByTitle('Unfold it into the field').click();
  await expect(field()).toHaveValue('x'.repeat(2100));
  await field().fill('');
  await expect(conv().locator('.cv-paste-words')).toHaveText(['Pasted · 30 lines']);
  await send('Typed.', 'Read it.');
  await ended(count);
  count += 1;
  // T3 got the words, then the paste in a fence of its own, with the line ends of this machine.
  expect(lastDispatch()?.['text']).toBe(`Typed.\n\n\`\`\`\nPasted first.${'\n'.repeat(29)}Pasted last.\n\`\`\``);
  await expect(conv().locator('.cv-paste')).toHaveCount(0);
});

test('words are stashed on T3’s list of twenty across conversations, restored from its menu or by ⌘S, or dropped', async () => {
  const thought = 'The long thought I was in the middle of';
  await field().fill(thought);
  await conv().getByTitle('Stash').click();
  await expect(field()).toHaveValue('');
  await expect(field()).toBeFocused();
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 1');
  await field().fill('Other words');
  await field().press('Meta+s');
  await expect(field()).toHaveValue('');
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 2');
  await conv().locator('.cv-stash-badge').click();
  await expect(conv().locator('.cv-menu .cv-menu-label')).toHaveText(['Other words', thought]);
  await conv().locator('.cv-menu-row', { hasText: thought }).click();
  await expect(field()).toHaveValue(thought);
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 1');
  // Something else is said: the list stays as it is (nothing comes back by itself, as in T3).
  await field().fill('');
  await send('Quick one.', 'Quick answer.');
  await ended(count);
  count += 1;
  await expect(field()).toHaveValue('');
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 1');
  await field().press('Meta+s');
  await expect(field()).toHaveValue('Other words');
  await expect(conv().locator('.cv-stash-badge')).toHaveCount(0);
  await field().press('Meta+s');
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 1');
  await conv().locator('.cv-stash-badge').click();
  await conv().locator('.cv-menu-row .cv-menu-drop').click();
  await expect(conv().locator('.cv-stash-badge')).toHaveCount(0);
  await expect(field()).toHaveValue('');
});

test('scrolled away from what is asked, a strip above the field says so; its press brings the card, and it has no Allow', async () => {
  void fake.approvalWaits(threadId.slice(3), 'Write the file once more');
  await expect(ask()).toBeVisible({ timeout: 20_000 });
  await expect(ask()).toHaveClass(/in-turn/);
  // Scrolled to the top: the card is out of sight, the strip stands above the field.
  await conv().locator('.cv-scroll').evaluate((el) => (el.scrollTop = 0));
  const askStrip = conv().locator('.cv-ask-strip');
  await expect(askStrip).toBeVisible();
  await expect(askStrip.locator('.cv-ask-strip-title')).toContainText('spike.txt');
  // T3's banner words.
  await expect(askStrip.getByRole('button')).toHaveText(['Open approval']);
  // Its press brings the card into view, with the keyboard on its first press; the strip goes.
  await askStrip.getByRole('button', { name: 'Open approval' }).click();
  await expect(askStrip).toBeHidden();
  await expect(ask().locator('.cv-ask-actions .btn').first()).toBeFocused();
  await ask().locator('button[data-choice="allow"]').click();
  await ended(count);
  count += 1;
  await expect(ask()).toBeHidden();
  await expect(askStrip).toBeHidden();
});

test('from another tab: the strip rises with what is asked, and it is allowed from there; an answer can be replied to', async () => {
  await bridge('item:activate', { itemId: reading });
  await expect(conv()).toHaveCount(0);
  void fake.approvalWaits(threadId.slice(3), 'Write strip.txt from the strip');
  // The request, where the user is: whose it is, what it wants, and the two answers.
  await expect(strip()).toHaveClass(/open/, { timeout: 20_000 });
  await expect(strip().locator('.who')).toHaveText(TITLE);
  // Whose it is, plainly: its own figure, asking, and its project under the title (a thread T3 holds names no agent of
  // Mozel's).
  await expect(strip().locator('> .pball')).toHaveClass(/\bpb-lead\b.*\bs-asks\b/);
  // In its agent's colour, not the ink.
  await expect(strip().locator('> .pball')).toHaveClass(/\btoned\b/);
  await expect(strip().locator('> .pball')).toHaveAttribute('data-hue', /^[0-3]$/);
  await expect(strip().locator('.whose')).toHaveText('atlas');
  await expect(strip().locator('.line')).toContainText('spike.txt');
  await expect(bead(tabId)).toHaveAttribute('data-bead', 'waits');
  await shoot('t3-cv-strip');
  await strip().locator('.btn', { hasText: /^Allow$/ }).click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['decision']).toBe('accept');
  // When it has answered, the strip says so, with a field to go on from here.
  await expect(strip().locator('.line')).toHaveText('written.', { timeout: 20_000 });
  await expect(strip()).toHaveClass(/open/);
  fake.nextAnswer('Replied from the strip.');
  await strip().locator('.reply').fill('Go on from the strip');
  await strip().locator('.reply').press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect.poll(async () => (await threads()).find((t) => t.id === threadId)?.lastSaid, { timeout: 20_000 }).toBe('Replied from the strip.');
  count += 2;
  // Back at the conversation: both turns are there, and nothing waits any more.
  await bridge('item:activate', { itemId: tabId });
  await ended(count - 1);
  await expect(said(count - 1)).toHaveText(['Replied from the strip.']);
  await focusWindow();
  await expect(bead(tabId)).not.toHaveAttribute('data-bead', 'waits');
  await expect(strip()).not.toHaveClass(/open/);
});

test('what a command printed is read where it ran: an address in it opens as a tab, and a failure says the code it left with', async () => {
  // What the recorded command printed (set before the thread was read: T3 is asked once per command). A command that
  // failed, with the code it left with: no recording of T3's has one.
  const a = `t3-${fake.threadIds.a}`;
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  // Ended turns show their work as one line: each is unfolded, then the call is found.
  const folds = conv().locator('.cv-turn-fold[aria-expanded="false"]');
  // Asked again until none is left: a redraw between the count and the press can take the one that was counted.
  await expect(async () => {
    if ((await folds.count()) > 0) await folds.first().click({ timeout: 2_000 });
    expect(await folds.count()).toBe(0);
  }).toPass({ timeout: 20_000 });
  // The row says what the command does; the command is its title's tooltip.
  const call = conv().locator('.cv-call', { has: mozel.chrome.locator('.cv-call-title[data-detail="echo spike-ok"]') });
  await expect(call).toHaveCount(1);
  await call.locator('.cv-call-line').click();
  await expect(call.locator('.cv-out.detail')).toHaveText('echo spike-ok');
  await expect(call.locator('.cv-out:not(.detail)')).toHaveText(`Serving at ${server.url}/served now.`);
  // The address is a link, without the full stop after it; pressed, it is a tab.
  await expect(call.locator('.cv-out:not(.detail) a')).toHaveText([`${server.url}/served`]);
  await call.locator('.cv-out:not(.detail) a').click();
  await expect.poll(async () => (await frontItem())?.title).toBe('Served');
  const served = (await frontItem())!;
  expect([served.kind, served.url]).toEqual(['web', `${server.url}/served`]);
  await bridge('item:close', { itemId: served.id });
  await bridge('item:activate', { itemId: tabId });
  await expect(conv()).toBeVisible();
});

test('"Close Others" closes the other tabs of the place the tab stands in, and never a conversation', async () => {
  const agentRows = async () => Object.values((await state()).items).filter((item) => item.kind === 'agent').map((item) => item.id);
  const before = await agentRows();
  expect(before.length).toBeGreaterThan(0);
  const open = async (url: string) => ((await bridge('item:create', { kind: 'web', url, background: true })) as { itemId: string }).itemId;
  const one = await open('about:blank#one');
  const two = await open('about:blank#two');
  await row(one).click({ button: 'right' });
  await pressMenu('Close Others');
  const items = async () => (await state()).items;
  await expect.poll(async () => Boolean((await items())[two])).toBe(false);
  expect(Boolean((await items())[one])).toBe(true);
  // The project's conversations are where they were.
  expect((await agentRows()).sort()).toEqual([...before].sort());
  await bridge('item:activate', { itemId: tabId });
  await expect(conv()).toBeVisible();
});

test('the bar’s More menu holds what lived on hover and right-click: setup, find, taking back, a branch, a snooze', async () => {
  const { chrome } = mozel;
  // For a thread T3 holds: what Mozel can do with it as it stands, T3's own row actions, and T3 Code itself for the rest.
  await conv().locator('.cv-more-menu').click();
  await expect(chrome.locator('.cv-menu')).toBeVisible();
  expect(await chrome.locator('.cv-menu .cv-menu-label').allTextContents()).toEqual(['Find in thread', 'Open the folder in…', 'iOS Simulator', 'Open in New Window', 'Save as Markdown…', 'Keep Sign-ins', 'Branch off', 'Snooze…', 'Mark as Unread', 'Copy Path', 'Copy Thread ID', 'Archive', 'Open T3 Code']);
  await shoot('t3-cv-more');
  // The find field over the conversation, at the end of the page's bar.
  await menuRow(/^Find in thread$/).click();
  await expect(chrome.locator('.pane-header input[placeholder="Find in conversation"]')).toBeVisible();
  await chrome.keyboard.press('Escape');
  // A branch is T3's fork: a thread of its own, a tab of its own.
  const agentRows = async () => Object.values((await state()).items).filter((item) => item.kind === 'agent').length;
  const rows = await agentRows();
  await more(/^Branch off$/);
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.fork').length).toBe(1);
  await expect.poll(agentRows, { timeout: 15_000 }).toBe(rows + 1);
  await row(tabId).click();
  await expect(chrome.locator(`.pane.active .cv[data-item="${tabId}"]`)).toBeVisible();
  // Snoozed with one of T3's presets, the menu offers to wake it.
  await more(/^Snooze…$/);
  await expect(chrome.locator('.cv-menu')).toBeVisible();
  await chrome.locator('.cv-menu .cv-menu-row').first().click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.snooze').length).toBe(1);
  await expect.poll(() => fake.shellOf(threadId.slice(3))?.thread['snoozedUntil'] ?? null).not.toBeNull();
  await more(/^Snooze…$/);
  await expect(chrome.locator('.cv-menu .cv-menu-label', { hasText: /^Wake$/ })).toBeVisible();
  await menuRow(/^Wake$/).click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.unsnooze').length).toBe(1);
});

test('a conversation is saved as Markdown and as JSON from its menu, and its folder opens in an app of the user’s', async () => {
  const saveAs = (file: string) =>
    mozel.app.evaluate(({ dialog }, chosen) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: chosen });
    }, file);
  // Markdown: what was said, to read.
  const md = path.join(base, 'saved.md');
  await saveAs(md);
  await more(/^Save as Markdown…$/);
  await expect.poll(() => existsSync(md), { timeout: 15_000 }).toBe(true);
  const text = readFileSync(md, 'utf8');
  // Headed by the agent as T3 names it, the link, and the recorded runs' model.
  expect(text).toMatch(new RegExp(`^# ${TITLE}\\n\\nClaude · T3 Code · claude-haiku-5-5 · `));
  expect(text).toContain(`**You**\n\n${FIRST}`);
  expect(text).toContain('\nHello, reader. The parser lives in `src/parser.ts`, and the parser splits at commas.\n');
  // JSON: everything it holds (the menu of a thread T3 holds offers Markdown; the call stands).
  const json = path.join(base, 'saved.json');
  await saveAs(json);
  await bridge('agent:export', { threadId, format: 'json' });
  await expect.poll(() => existsSync(json), { timeout: 15_000 }).toBe(true);
  const kept = JSON.parse(readFileSync(json, 'utf8')) as { format: string; agent: string; thread: { id: string; entries: unknown[] } };
  expect([kept.format, kept.agent, kept.thread.id]).toEqual(['mozel-conversation', 'Claude · T3 Code', threadId]);
  expect(kept.thread.entries.length).toBeGreaterThan(1);
  // Its folder: Copy Path puts the project's folder on the clipboard (T3's row action; "Open the folder in…" is not
  // offered for a thread T3 holds).
  await emptyClipboard();
  await more(/^Copy Path$/);
  await expect.poll(clipboard).toBe(repo);
});

test('a conversation’s text and column are as Mozel draws them, not settings', async () => {
  const { chrome } = mozel;
  // The column follows the pane: the dock's is the transcript's and the 16 px its scroller keeps for its bar, and neither
  // is zoomed.
  const look = () =>
    chrome.evaluate(() => {
      const col = document.querySelector<HTMLElement & { currentCSSZoom?: number }>('.pane.active .cv-col');
      const dock = document.querySelector<HTMLElement & { currentCSSZoom?: number }>('.pane.active .cv-dock-col');
      return col && dock ? [col.currentCSSZoom, getComputedStyle(col).maxWidth, dock.currentCSSZoom, getComputedStyle(dock).maxWidth] : null;
    });
  await expect.poll(look).not.toBeNull();
  const drawn = (await look())!;
  expect([drawn[0], drawn[2], Number.parseFloat(String(drawn[3])) - Number.parseFloat(String(drawn[1]))]).toEqual([1, 1, 16]);
  await expect(bridge('settings:set', { conversationText: 'largest' })).rejects.toThrow();
  await expect(bridge('settings:set', { conversationWidth: 'wide' })).rejects.toThrow();
  await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  for (const label of ['Their text', 'Their column', 'Work shown', 'While it works', 'Said aloud', 'Review guides', 'Their programs', 'What to say next', 'The score’s summaries', 'Names of tasks']) {
    await expect(chrome.locator('.settings-body .setting-row .label', { hasText: new RegExp(`^${label}$`) }), label).toHaveCount(0);
  }
  await chrome.keyboard.press('Escape');
  await expect.poll(look).toEqual(drawn);
});

test('keys of the menu bar answer a request, walk the turns and open the model’s menu; ⌘↩ sends when Settings say so', async () => {
  const { chrome } = mozel;
  const responds = () => fake.commands.filter((one) => one['type'] === 'runtime-request.respond');
  // Allowed by its key.
  void fake.approvalWaits(threadId.slice(3), 'Write keyed.txt, allowed by a key');
  await expect(ask()).toBeVisible({ timeout: 20_000 });
  let before = responds().length;
  await menuCommand(mozel, 'Allow the Request');
  await expect.poll(() => responds().slice(before).map((one) => one['decision'])).toEqual(['accept']);
  await ended(count);
  count += 1;
  // Denied by its key.
  void fake.approvalWaits(threadId.slice(3), 'Write refused.txt, not wanted');
  await expect(ask()).toBeVisible({ timeout: 20_000 });
  before = responds().length;
  await menuCommand(mozel, 'Deny the Request');
  await expect.poll(() => responds().slice(before).map((one) => one['decision'])).toEqual(['decline']);
  await ended(count);
  count += 1;
  // The turns, walked: long enough to scroll, then from the end one turn back, and on again.
  const long = 'A line long enough to wrap. '.repeat(40);
  for (let n = 0; n < 3; n += 1) {
    await send(`Say something long ${n + 1}`, long);
    await ended(count);
    count += 1;
  }
  const scroller = conv().locator('.cv-scroll');
  await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  const atEnd = await scroller.evaluate((el) => el.scrollTop);
  await menuCommand(mozel, 'Turn Before');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(atEnd);
  const back = await scroller.evaluate((el) => el.scrollTop);
  await menuCommand(mozel, 'Turn Before');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(back);
  await menuCommand(mozel, 'Turn After');
  await expect.poll(() => scroller.evaluate((el) => Math.round(el.scrollTop))).toBe(Math.round(back));
  // The model's menu: T3's models for the thread's agent.
  await menuCommand(mozel, 'Choose the Model…');
  await expect(chrome.locator('.cv-menu')).toBeVisible();
  await expect(chrome.locator('.cv-menu .cv-menu-row').first()).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.cv-menu')).toHaveCount(0);
  // ⌘↩ sends; a plain Return is a new line.
  await bridge('settings:set', { agentSendKey: 'command-return' });
  fake.nextAnswer('Sent by the command key, indeed.');
  await field().fill('Sent by the command key.');
  await field().press('Enter');
  await expect(field()).toHaveValue('Sent by the command key.\n');
  expect(await turns().count()).toBe(count);
  await field().press('Meta+Enter');
  await ended(count);
  count += 1;
  await bridge('settings:set', { agentSendKey: 'return' });
});

test('"A Window…" shows a row that says what the list waits for; it cannot be pressed, and closed, the list does not come back', async () => {
  const { chrome } = mozel;
  const openWindows = async () => {
    await conv().locator('.cv-tool[title="Add a picture, a window or a file"]').click();
    await menuRow(/^A Window…$/).click();
  };
  await openWindows();
  const waiting = conv().locator('.cv-menu-row.inert');
  await expect(waiting).toHaveCount(1, { timeout: WINDOWS_DELAY - 500 });
  await expect(waiting.locator('.cv-menu-label')).toHaveText('Waiting for macOS…');
  await expect(waiting.locator('.cv-menu-says')).toHaveText('it may be asking you to allow Screen Recording');
  await expect(waiting).toHaveAttribute('aria-disabled', 'true');
  // A press does nothing: the row stays (forced: Playwright waits for a row marked disabled to become enabled).
  await waiting.click({ force: true });
  await expect(waiting).toHaveCount(1);
  // Closed while it waits: when the list arrives it is not drawn.
  await chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-menu')).toHaveCount(0);
  await chrome.waitForTimeout(WINDOWS_DELAY + 1500);
  await expect(conv().locator('.cv-menu')).toHaveCount(0);
});

test('dictation: the microphone only between two presses, the user’s own program writes it down, and the words stand in the field', async () => {
  // The microphone of this suite is a made-up one: where that were not so, nothing here would be run.
  expect(await mozel.app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream'))).toBe(true);
  const sign = () => conv().locator('.cv-voice');
  /** The app's own page asks for a microphone (or a camera) by itself, as a fault in it would: what it is told. */
  const asks = (what: 'audio' | 'video') =>
    mozel.chrome.evaluate(
      (kind) =>
        navigator.mediaDevices.getUserMedia({ [kind]: true }).then(
          (stream) => {
            for (const track of stream.getTracks()) track.stop();
            return 'allowed';
          },
          (error: DOMException) => error.name,
        ),
      what,
    );
  const runs = () => (existsSync(heardLog()) ? readFileSync(heardLog(), 'utf8').trim().split('\n').length : 0);

  // No program is named: the sign stands under the field all the same (as T3's does), quieter, and no microphone for the
  // page; a press says where to name one.
  await expect(sign()).toHaveClass(/\bunset\b/);
  await expect(sign()).toHaveAttribute('title', 'Start voice input');
  expect(await asks('audio')).toBe('NotAllowedError');
  // Named in Settings: the sign is the live one. Naming one opens no microphone either.
  await bridge('settings:set', { dictation: `node "${TRANSCRIBER}" -f {file}` });
  await expect(sign()).toHaveAttribute('aria-pressed', 'false');
  await expect(sign()).not.toHaveClass(/\bunset\b/);
  await expect(sign()).toHaveAttribute('title', 'Start voice input');
  expect(await asks('audio')).toBe('NotAllowedError');

  // Pressed, it listens and says for how long; the camera is refused all the while.
  await field().fill('Make the header ');
  await sign().click();
  await expect(sign()).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(sign().locator('.cv-voice-time')).toHaveText(/^0:0[1-9]$/, { timeout: 15_000 });
  expect(await asks('video')).toBe('NotAllowedError');
  await expect(field()).toBeFocused();
  // Pressed again: the user's program writes it down, and the words stand where the caret was.
  await sign().click();
  await expect(field()).toHaveValue('Make the header Heard 1 channel at 16000 hertz, and wrote it down. ', { timeout: 30_000 });
  await expect(sign()).toHaveAttribute('aria-pressed', 'false');
  await expect(field()).toBeFocused();
  expect(runs()).toBe(1);
  // The leave ended with the dictation, and the recording is gone from the profile.
  expect(await asks('audio')).toBe('NotAllowedError');
  expect(readdirSync(path.join(mozel.userData, 'dictation'))).toEqual([]);

  // Escape in the field lets a dictation go unheard: nothing is written, the program is not started, the leave is over.
  await field().fill('');
  await sign().click();
  await expect(sign()).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await field().press('Escape');
  await expect(sign()).toHaveAttribute('aria-pressed', 'false');
  await mozel.chrome.waitForTimeout(600);
  expect([await field().inputValue(), runs()]).toEqual(['', 1]);
  expect(await asks('audio')).toBe('NotAllowedError');

  // The command of the menu does what the sign does.
  await menuCommand(mozel, 'Dictate');
  await expect(sign()).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(sign().locator('.cv-voice-time')).toHaveText(/^0:0[1-9]$/, { timeout: 15_000 });
  await menuCommand(mozel, 'Dictate');
  await expect(field()).toHaveValue('Heard 1 channel at 16000 hertz, and wrote it down. ', { timeout: 30_000 });
  expect(runs()).toBe(2);

  // Taken out of Settings again: the sign stays, quiet.
  await bridge('settings:set', { dictation: '' });
  await expect(sign()).toHaveClass(/\bunset\b/);
  await field().fill('');
});

test('a page gives the conversation what it has: the words that are selected, the element under the pointer, a picture of itself', async () => {
  const { chrome } = mozel;
  // The page, opened anew ("Close Others" above took the first one with the other tabs of its place).
  reading = ((await bridge('item:open-url', { input: `${server.url}/`, background: false })) as { itemId: string }).itemId;
  await expect.poll(async () => (await state()).items[reading]?.title).toBe('Reading');
  await expect.poll(() => mozel.app.windows().some((candidate) => candidate.url().startsWith(server.url))).toBe(true);
  const page = mozel.app.windows().find((candidate) => candidate.url().startsWith(server.url))!;
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('h1')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.click('h1', { button: 'right' });
  // The page's own menu has one entry for it (the words that are selected first); the send picker says to whom.
  await expect.poll(menuLabels).toContain('Ask an Agent About the Selection…');
  expect(await menuLabels()).toContain('Point at Parts of the Page…');
  await pressMenu('Ask an Agent About the Selection…');
  await pickTo(null);
  // A chip beside the conversation's field that says what and where from, kept in its draft; the page stays in front, and
  // a line says to whom.
  await expect(chrome.locator('.toast')).toHaveText(`Sent to “${TITLE}” · atlas`);
  const host = displayHost(`${server.url}/`);
  const chipsKept = async () => clipsOf((await thread()).draft).clips.map((one) => [one.kind, one.label, one.text]);
  const quoted = ['selection', `Selection · 2 words · ${host}`, `> A page\n\nFrom Reading (${server.url}/).`];
  await expect.poll(chipsKept, { timeout: 10_000 }).toEqual([quoted]);
  expect((await frontItem())?.id).toBe(reading);
  // The element the pointer is on: how to find it again, its markup, and (beside the field) a picture of it.
  await page.click('h1', { button: 'right' });
  await pressMenu('Ask an Agent About the Selection…');
  await pickTo('Send the element under the pointer');
  const element = ['element', `Element · h1 “A page” · ${host}`, `The element \`body > h1\` on Reading (${server.url}/):\n\`\`\`html\n<h1>A page</h1>\n\`\`\``];
  await expect.poll(chipsKept, { timeout: 10_000 }).toEqual([quoted, element]);
  await page.click('h1', { button: 'right' });
  await pressMenu('Ask an Agent About the Selection…');
  await pickTo('Send a picture of the page');
  await bridge('item:activate', { itemId: tabId });
  // Both pictures wait beside the field, to go with the next message: the element's is as small as the element.
  await expect(conv().locator('.cv-pic img')).toHaveCount(2, { timeout: 10_000 });
  const sizes = await mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.pane.active .cv-pic img')].map((img) => [img.naturalWidth, img.naturalHeight]));
  expect(sizes[0]![1]).toBeLessThan(sizes[1]![1]! / 3);
  await expect(field()).toHaveValue('');
  await expect(conv().locator('.cv-pics .cv-clip .cv-peek-words')).toHaveText([quoted[1]!, element[1]!, `Picture · ${host} — Reading`]);
  // Sent: T3 is given the pictures with the words.
  fake.nextAnswer('Thanks for the page.');
  await field().press('Enter');
  await ended(count);
  count += 1;
  await expect(said(count - 1)).toHaveText(['Thanks for the page.']);
  // The page's pictures are JPEGs (as the send picker takes them): shown in the message, read back from T3.
  await expect(turn(count - 1).locator('.cv-you')).not.toContainText('[picture-');
  await expect(turn(count - 1).locator('.cv-you .cv-clip')).toHaveText([quoted[1]!, element[1]!, `Picture · ${host} — Reading`]);
  await expect.poll(() => turn(count - 1).locator('.cv-you-pic img').evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth > 0))).toEqual([true, true]);
  await expect(conv().locator('.cv-pic')).toHaveCount(0);
  expect((lastDispatch()!['attachments'] as Array<{ type: string }>).map((one) => one.type)).toEqual(['image', 'image']);
});

test('answers are not read aloud: no entry in More, and nothing is spoken when an answer ends', async () => {
  const { chrome } = mozel;
  await conv().locator('.cv-more-menu').click();
  await expect(chrome.locator('.cv-menu')).toBeVisible();
  expect(await chrome.locator('.cv-menu .cv-menu-label').allTextContents()).not.toContain('Read Answers Aloud');
  expect(await chrome.locator('.cv-menu .cv-menu-label').allTextContents()).not.toContain('Voice Mode');
  await chrome.keyboard.press('Escape');
  await chrome.evaluate(() => {
    const synth = window.speechSynthesis;
    const speak = synth.speak.bind(synth);
    (window as unknown as { __spoke: number }).__spoke = 0;
    synth.speak = (utterance) => {
      (window as unknown as { __spoke: number }).__spoke += 1;
      speak(utterance);
    };
  });
  await send('Say something quietly', 'Not read.');
  await ended(count);
  count += 1;
  await chrome.waitForTimeout(500);
  expect(await chrome.evaluate(() => (window as unknown as { __spoke: number }).__spoke)).toBe(0);
});

test('the conversation stands on the glass: every word it shows keeps its contrast, by night and by day, as far as the setting goes', async () => {
  test.setTimeout(180_000);
  // The thought's peek line takes the words' own ink, so that it keeps the contrast floor by night.
  const { chrome } = mozel;
  await chrome.mouse.move(900, 400);
  await expect(conv()).toBeVisible();
  // The pane is the window's sheet: nothing of its own under it (docs/decisions/0008-one-glass.md).
  expect(await chrome.evaluate(() => getComputedStyle(document.querySelector('.pane.active .pane-body')!).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const through of [DEFAULT_MATERIAL.through, 80, THROUGH_MAX]) {
      await bridge('settings:set', { material: { through } });
      await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
      await expect.poll(() => chrome.evaluate(() => getComputedStyle(document.body).textShadow)).toBeTruthy();
      // Read once the colours have changed: no transition of the new appearance under way (the thought's peek line would
      // still be easing from the day's colour).
      await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
      await chrome.waitForTimeout(300);
      lowest[`${scheme} at ${through} %`] = await wordsOnGlass(chrome, '.pane.active .cv', BEHIND_GROUNDS[scheme]);
    }
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  // The readings, one line per run, for the record.
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}; weakest: ${Object.entries(lowest).reduce((a, b) => (b[1].low < a[1].low ? b : a))[1].which}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(20);
});
