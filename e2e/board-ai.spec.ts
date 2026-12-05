// A board's own conversation (shared/board-ai.ts, main/board-chat.ts, components/board-ai.ts) against the stand-in for
// T3's server (e2e/fixtures/t3-fake.mjs): the panel opens at the right of the board's pane as an idle T3 thread titled
// after the board and tagged mozel:board; the first message carries the instructions and the board as an outline, a
// Mermaid graph and JSON; the AI's drawing (a board-ops block in a hand-written fixture answer) lands on the board as one
// change the board's own undo takes back; a hand edit goes with the next message and an unchanged board with none; the
// companion file `X.board.md` stands beside the board; the ✦ of the board's bar sends the board to a conversation of the
// space through the send picker, or into the New Task card; closing the tab settles the thread.
import { mkdtempSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BOARD_CHAT_INSTRUCTIONS } from '../src/shared/board-ai.ts';
import { clipsOf } from '../src/shared/context-clip.ts';
import { parseBoard, type Board, type BoardArrow, type BoardShape } from '../src/shared/board.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let base = '';
let boardTab = '';
let boardName = '';
let file = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
/** A board's tab (a tab kind of its own). */
type BoardTab = { id: string; kind: string; title: string; path: string; boardChat?: { threadId: string; open: boolean; about: string; path: string; drawn?: string[] } | null };
const items = async (): Promise<Record<string, BoardTab>> => ((await bridge('state:get')) as { items: Record<string, BoardTab> }).items;
const item = async (itemId: string): Promise<BoardTab | undefined> => (await items())[itemId];
const pane = () => mozel.chrome.locator('.pane[data-kind="board"]');
const panel = () => pane().locator('.pchat:not([hidden])');
const field = () => panel().locator('.cv-input');
/** The board's bar: one bar in the window's top row, for the pane with the keyboard. */
const bar = () => mozel.chrome.locator('.stage-bar');
const talk = () => bar().locator('.board-talk-tool');
const view = () => mozel.chrome.locator('.board .board-view');
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
/** The one record of Mozel's context a message carried (T3's `context.records`). */
type Told = { version: number; contextId: string; kind: string; label: string; payload: { text: string } };
const told = (sent: Record<string, unknown>): Told => {
  const records = (sent['context'] as { version: number; records: Told[] } | undefined)?.records ?? [];
  expect(records).toHaveLength(1);
  return records[0]!;
};
const kept = async (): Promise<Board> => parseBoard(await readFile(file, 'utf8')).board;
const shapes = async (): Promise<BoardShape[]> => (await kept()).items.filter((one): one is BoardShape => one.kind !== 'arrow');
const arrows = async (): Promise<BoardArrow[]> => (await kept()).items.filter((one): one is BoardArrow => one.kind === 'arrow');
const status = async (threadId: string) => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === threadId)?.status;
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
/** A place on the board (its own coordinates) as a place in the window. */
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
const pickerPage = (): Page => mozel.app.windows().find((candidate) => candidate.url().endsWith('/picker.html'))!;
/** The agent's answer the stand-in plays: a FIXTURE written by hand for this test, not a recording of any model. */
const fixtureAnswer = (ideaId: string): string =>
  [
    'A first structure: who it is for, what they get, both under Discovery. (This answer is a hand-written test fixture.)',
    '',
    '```board-ops',
    JSON.stringify({
      ops: [
        { op: 'add', id: 'users', kind: 'note', text: 'Who is it for?', colour: 'yellow' },
        { op: 'add', id: 'value', kind: 'note', text: 'What do they get?', colour: 'blue' },
        { op: 'connect', id: 'idea-users', from: ideaId, to: 'users', text: 'ask' },
        { op: 'group', id: 'discovery', text: 'Discovery', of: ['users', 'value'] },
      ],
    }),
    '```',
  ].join('\n');

const launch = async (userData?: string): Promise<App> => launchMozel(userData, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
const connected = () => expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-board-ai-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launch(path.join(base, 'profile'));
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await connected();
  // The board shares the stage with the panel beside it and with the projects' sidebar at the right: the window a first
  // run opens with is wide enough for both (at 1280 the drawn box's first corner would fall off).
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a board’s bar has the brainstorm button and the ✦; the panel opens at the board’s right as an idle T3 thread titled after the board, tagged mozel:board', async () => {
  await menuCommand(mozel, 'New Board');
  await expect(view()).toBeVisible();
  const tab = Object.values(await items()).find((one) => one.kind === 'board')!;
  boardTab = tab.id;
  boardName = path.basename(tab.path).replace(/\.board$/, '');
  file = tab.path;
  await expect(talk()).toBeVisible();
  await expect(talk()).toHaveAttribute('aria-pressed', 'false');
  await expect(bar().locator('.agent-tool')).toHaveAttribute('title', 'Send this board to an agent: its outline, graph and JSON');
  expect(fake.scratch()).toBe(null);
  await talk().click();
  await expect(panel()).toBeVisible();
  await expect(panel()).toHaveAttribute('aria-label', 'Brainstorm on this board');
  await expect(field()).toBeVisible();
  await expect(field()).toBeFocused();
  await expect(talk()).toHaveAttribute('aria-pressed', 'true');
  const chat = (await item(boardTab))!.boardChat!;
  expect(chat).toEqual({ threadId: expect.stringMatching(/^t3-/), open: true, about: '', path: tab.path });
  const launched = launches().at(-1)!;
  expect(launched['projectId']).toBe(fake.scratch()!.projectId);
  expect(launched['title']).toBe(boardName);
  expect(launched['generateTitle']).toBe(false);
  expect(launched['initialMessage']).toBeUndefined();
  await expect.poll(() => fake.shellOf(chat.threadId.slice(3))?.thread['tags']).toEqual(['mozel:board']);
  expect(await status(chat.threadId)).toBe('idle');
  // At the right of the board: the board's view ends where the panel begins.
  const board = (await view().boundingBox())!;
  const side = (await panel().boundingBox())!;
  expect(board.x + board.width).toBeLessThanOrEqual(side.x + 1);
  expect(side.x + side.width).toBeGreaterThan(board.x + board.width + 200);
  await expect(panel().locator('.cv-empty-who')).toHaveText('Brainstorm on this board');
  await expect(panel().locator('.cv-empty-where')).toHaveText(boardName);
  await expect(field()).toHaveAttribute('placeholder', 'Think out loud: the AI sees the board');
  await shoot('board-ai-01-open');
});

test('the first message carries the instructions and the board (outline, Mermaid, JSON); the AI’s drawing lands as one change, folded in its answer; undo takes it back whole', async () => {
  const { chrome } = mozel;
  // A box drawn by hand, named, before anything is asked.
  await chrome.locator('.board-tool[title="Box"]').click();
  await drag(await at(-260, -120), await at(-100, -40));
  await expect(chrome.locator('.board-shape.editing .board-text')).toBeFocused();
  await chrome.keyboard.type('Idea');
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).map((one) => one.text)).toEqual(['Idea']);
  const idea = (await shapes())[0]!;
  fake.nextAnswer(fixtureAnswer(idea.id));
  await field().fill('Give this a structure');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(1);
  // The words go as typed, after a link that names the board; the board rides as T3's structured context.
  const sentFirst = dispatches()[0]!;
  const record = told(sentFirst);
  expect(sentFirst['text']).toBe(`[Board “${boardName}”](t3-context://v1/mozel-board/${record.contextId})\n\nGive this a structure`);
  expect(record.kind).toBe('mozel-board');
  expect(record.label).toBe(`Board “${boardName}”`);
  const text = record.payload.text;
  expect(text.startsWith(BOARD_CHAT_INSTRUCTIONS)).toBe(true);
  expect(text).toContain(`The board “${boardName}”:`);
  expect(text).toContain('### Outline');
  expect(text).toContain(`- [box ${idea.id}] Idea`);
  expect(text).toContain('```mermaid\nflowchart TD\n');
  expect(text).toContain(`"id":"${idea.id}","kind":"box"`);
  expect(text).not.toContain('Give this a structure');
  expect((dispatches()[0]!['attachments'] as unknown[]).length).toBe(0);
  // The sent bubble shows what was typed, nothing of the board.
  await expect(panel().locator('.cv-you-text')).toHaveText(['Give this a structure']);
  const chat = (await item(boardTab))!.boardChat!;
  expect(chat.about).toMatch(/^[0-9a-f]{8}$/);
  expect(chat.drawn ?? []).toEqual([]);
  // The drawing lands: two notes, an arrow from the box, a group box around the notes; the file holds it.
  await expect.poll(async () => (await shapes()).map((one) => one.text).sort(), { timeout: 30_000 }).toEqual(['Discovery', 'Idea', 'What do they get?', 'Who is it for?']);
  const drawn = await shapes();
  const users = drawn.find((one) => one.id === 'users')!;
  const value = drawn.find((one) => one.id === 'value')!;
  const group = drawn.find((one) => one.id === 'discovery')!;
  expect([users.kind, users.colour, value.colour]).toEqual(['note', 'yellow', 'blue']);
  for (const member of [users, value]) {
    expect(member.x).toBeGreaterThanOrEqual(group.x);
    expect(member.y).toBeGreaterThanOrEqual(group.y);
    expect(member.x + member.w).toBeLessThanOrEqual(group.x + group.w);
    expect(member.y + member.h).toBeLessThanOrEqual(group.y + group.h);
  }
  // An AI's arrow is routed at right angles round the shapes between its ends.
  expect(await arrows()).toEqual([{ id: 'idea-users', kind: 'arrow', from: { shape: idea.id }, to: { shape: 'users' }, text: 'ask', colour: 'plain', route: 'elbow' }]);
  // On the board as drawn, and the toast says what landed.
  await expect(chrome.locator('.board-shape .board-text', { hasText: /^Who is it for\?$/ })).toBeVisible();
  await expect(chrome.locator('.board-arrow')).toHaveCount(1);
  await expect(chrome.locator('.toast')).toHaveText('Drew on the board: 2 added, 1 connected, 1 grouped');
  await expect.poll(async () => (await item(boardTab))!.boardChat!.drawn?.length).toBe(1);
  // The answer shows its words; the block is folded into one line, its operations under it on a press.
  await expect(panel().locator('.cv-said').last()).toContainText('A first structure');
  const fold = panel().locator('.cv-board-ops');
  await expect(fold).toHaveCount(1);
  await expect(fold.locator('summary')).toHaveText('A drawing for the board');
  await expect(fold.locator('pre')).toBeHidden();
  await shoot('board-ai-02-drawn');
  // One step back is the whole drawing; forward again brings it back.
  // A press on the open board, in its corner (what was drawn stands in the middle): the board has the keyboard.
  await view().click({ position: { x: 24, y: 24 } });
  await expect(view()).toBeFocused();
  await chrome.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => [(await shapes()).map((one) => one.text), (await arrows()).length]).toEqual([['Idea'], 0]);
  await chrome.keyboard.press(`Shift+${MOD}+z`);
  await expect.poll(async () => [(await shapes()).length, (await arrows()).length]).toEqual([4, 1]);
});

test('the user’s edit goes with the next message as the board as it is now; a message after no change carries the words alone', async () => {
  const { chrome } = mozel;
  const chat = (await item(boardTab))!.boardChat!;
  await expect.poll(() => status(chat.threadId), { timeout: 30_000 }).toBe('idle');
  const before = chat.about;
  // Two clicks on the open board, in its corner (what was drawn stands in the middle): a note, ready for its words.
  await view().dblclick({ position: { x: 90, y: 90 } });
  await expect(chrome.locator('.board-shape.k-note.editing .board-text')).toBeFocused();
  await chrome.keyboard.type('Budget');
  await chrome.keyboard.press('Escape');
  await expect.poll(async () => (await shapes()).some((one) => one.text === 'Budget')).toBe(true);
  await field().fill('What about money?');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(2);
  expect((dispatches()[1]!['text'] as string).endsWith(')\n\nWhat about money?')).toBe(true);
  const text = told(dispatches()[1]!).payload.text;
  expect(text.startsWith(`The board changed since you last saw it; it is now “${boardName}”:`)).toBe(true);
  expect(text).not.toContain(BOARD_CHAT_INSTRUCTIONS);
  expect(text).toContain('Budget');
  await expect(panel().locator('.cv-you-text')).toHaveText(['Give this a structure', 'What about money?']);
  const now = (await item(boardTab))!.boardChat!;
  expect(now.about).not.toBe(before);
  await expect.poll(() => status(chat.threadId), { timeout: 30_000 }).toBe('idle');
  // Nothing changed: the words alone.
  await field().fill('And again?');
  await field().press('Enter');
  await expect.poll(() => dispatches().length).toBe(3);
  expect(dispatches()[2]!['text']).toBe('And again?');
  expect(dispatches()[2]!['context']).toBeUndefined();
  expect((await item(boardTab))!.boardChat!.about).toBe(now.about);
  await expect.poll(() => status(chat.threadId), { timeout: 30_000 }).toBe('idle');
});

test('the companion file stands beside the board, written with each save; after a restart the board and its panel are there', async () => {
  const companion = `${file}.md`;
  await expect.poll(() => readFile(companion, 'utf8').then((text) => text.includes('Budget'), () => false), { timeout: 5_000 }).toBe(true);
  const text = await readFile(companion, 'utf8');
  expect(text.startsWith(`# ${boardName}\n`)).toBe(true);
  expect(text).toContain(`\`${boardName}.board\``);
  expect(text).toContain('## Outline\n\n- [note ');
  expect(text).toContain('- [box discovery] Discovery\n  - [note users yellow] Who is it for?\n  - [note value blue] What do they get?');
  expect(text).toContain('## Graph (Mermaid)\n\n```mermaid\nflowchart TD\n');
  expect(text).toContain('## JSON\n\n```json\n{\n  "mozel-board": 1,\n  "shapes": [');
  expect(text).toContain('"text":"ask"');
  const userData = mozel.userData;
  const chat = (await item(boardTab))!.boardChat!;
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
  await mozel.close();
  mozel = await launch(userData);
  await connected();
  await expect(view()).toBeVisible();
  expect(await mozel.chrome.locator('.board-shape .board-text').allTextContents()).toEqual(expect.arrayContaining(['Idea', 'Budget', 'Discovery']));
  // Its conversation is kept through the restart (T3 names it once the link has connected), and its panel is there again.
  await expect.poll(() => status(chat.threadId), { timeout: 20_000 }).toBe('idle');
  await expect(panel()).toBeVisible({ timeout: 20_000 });
  expect((await item(boardTab))!.boardChat).toEqual(chat);
  await expect(panel().locator('.cv-said', { hasText: 'A first structure' })).toBeVisible({ timeout: 20_000 });
  // The drawing that landed before the restart is not drawn again (its turn ended before this watch began).
  await mozel.chrome.waitForTimeout(1_500);
  expect((await shapes()).length).toBe(5);
  expect((await arrows()).length).toBe(1);
  await expect(mozel.chrome.locator('.toast')).not.toHaveText(/^Drew on the board/);
  expect(await readFile(companion, 'utf8')).toBe(text);
});

test('the ✦ of the board’s bar opens the send picker with the board as its one act: a conversation of the space gets the board’s readings in its field; the start row opens the New Task card with them', async () => {
  // A conversation of a project: the picker names the right sidebar's rows only, no quick chat.
  const folder = path.join(base, 'helper-project');
  (await import('node:fs')).mkdirSync(folder, { recursive: true });
  fake.addProjectElsewhere({ title: 'helper-project', root: folder });
  await expect.poll(async () => ((await bridge('state:get')) as { spaces: Array<{ groups: Array<{ root: string | null }> }> }).spaces.flatMap((space) => space.groups).some((group) => group.root === folder), { timeout: 15_000 }).toBe(true);
  const { taskId } = (await bridge('task:create', { prompt: 'Reply with the word hello.', presetId: 'claude', cwd: folder, isolation: 'local', title: 'Helper chat', start: { access: 'supervised' } })) as { taskId: string };
  await expect.poll(async () => Object.values(await items()).some((one) => (one as unknown as { threadId?: string }).threadId === taskId), { timeout: 20_000 }).toBe(true);
  await bridge('item:activate', { itemId: boardTab });
  await expect(view()).toBeVisible();
  await bar().locator('.agent-tool').click();
  const picker = pickerPage();
  await expect(picker.locator('.pk-card')).toBeVisible();
  expect(await picker.locator('.pk-act').evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-checked')]))).toEqual([['Send the board: its outline, graph and JSON', 'true']]);
  await expect(picker.locator('.pk-label')).toHaveText('Board');
  await expect(picker.locator('.pk-foot')).toHaveText('Start a conversation about this board');
  await expect(picker.locator('.pk-chat')).toHaveCount(0);
  await shoot('board-ai-03-picker');
  await picker.locator('.pk-row', { has: picker.locator('.pk-t', { hasText: /^Helper chat$/ }) }).click();
  await expect(mozel.chrome.locator('.toast')).toHaveText(/^Sent to “Helper chat”/);
  // One chip beside the conversation's field that names the board, kept in its draft; none of it in the field.
  const kept = async () => clipsOf(((await bridge('agent:view', { threadId: taskId })) as { thread: { draft: string } }).thread.draft);
  await expect.poll(async () => (await kept()).clips.map((one) => [one.kind, one.label]), { timeout: 10_000 }).toEqual([['board', `Board · ${boardName}`]]);
  const handed = (await kept()).clips[0]!.text;
  expect(handed).toContain(`Brainstorm from the board “${boardName}”`);
  expect(handed).toContain('### Outline');
  expect(handed).toContain('Budget');
  expect(handed).toContain('```json');
  expect((await kept()).words).toBe('');
  // Sent with the typed words: T3 gets the board as its context record, the bubble shows the chip, which opens and closes.
  const helperTab = Object.values(await items()).find((one) => (one as unknown as { threadId?: string }).threadId === taskId)!.id;
  await bridge('item:activate', { itemId: helperTab });
  const helper = mozel.chrome.locator('.pane.active .cv');
  await expect(helper.locator('.cv-pics .cv-clip .cv-peek-words')).toHaveText([`Board · ${boardName}`]);
  await expect(helper.locator('.cv-input')).toHaveValue('');
  await expect.poll(() => status(taskId), { timeout: 30_000 }).toBe('idle');
  const before = dispatches().length;
  fake.nextAnswer('A plan it is.');
  await helper.locator('.cv-input').fill('Make a plan of it');
  await helper.locator('.cv-input').press('Enter');
  await expect.poll(() => dispatches().length, { timeout: 10_000 }).toBe(before + 1);
  const sent = dispatches().at(-1)!;
  expect(sent['text']).toMatch(new RegExp(`^Make a plan of it\\n\\n\\[Board · ${boardName}\\]\\(t3-context://v1/mozel-clip/board-[0-9a-f]{8}-1-1\\)$`));
  expect((sent['context'] as { records: Array<{ kind: string; payload: { text: string } }> }).records.map((one) => [one.kind, one.payload.text])).toEqual([['mozel-clip', handed]]);
  const bubble = helper.locator('.cv-you').last();
  await expect(bubble.locator('.cv-you-text')).toHaveText('Make a plan of it', { timeout: 20_000 });
  await expect(bubble.locator('.cv-you-clips .cv-clip')).toHaveText([`Board · ${boardName}`]);
  await expect(bubble).not.toContainText('Brainstorm from the board');
  await bubble.locator('.cv-you-clips .cv-clip').click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toContainText('### Outline');
  await bubble.locator('.cv-you-clips .cv-clip').click();
  await expect(bubble.locator('.cv-you-clips > .cv-peek:not([hidden])')).toHaveCount(0);
  await bridge('item:activate', { itemId: boardTab });
  await expect(view()).toBeVisible();
  // The start row: the New Task card, the board's readings in its field, the project chosen there.
  await bar().locator('.agent-tool').click();
  await expect(picker.locator('.pk-card')).toBeVisible();
  await picker.locator('.pk-foot').click();
  const prompt = mozel.chrome.locator('.task-prompt');
  await expect(prompt).toBeVisible();
  await expect(mozel.chrome.locator('.task-clips .cv-clip .cv-peek-words')).toHaveText([`Board · ${boardName}`]);
  expect(await prompt.inputValue()).toBe('');
  await shoot('board-ai-04-start');
  await mozel.chrome.keyboard.press('Escape');
});

test('closing the board’s tab settles its thread in T3; a board conversation that said nothing is deleted there', async () => {
  const threadId = (await item(boardTab))!.boardChat!.threadId;
  await expect.poll(() => status(threadId), { timeout: 30_000 }).toBe('idle');
  await bridge('item:close', { itemId: boardTab });
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.settle').map((one) => one['threadId']), { timeout: 20_000 }).toContain(threadId.slice(3));
  expect(fake.shellOf(threadId.slice(3))?.thread['settledOverride']).toBe('settled');
  await menuCommand(mozel, 'New Board');
  await expect(view()).toBeVisible();
  const second = Object.values(await items()).find((one) => one.kind === 'board' && one.id !== boardTab)!;
  const { threadId: silent } = (await bridge('boardchat:open', { itemId: second.id })) as { threadId: string };
  await expect.poll(() => fake.shellOf(silent.slice(3))).not.toBe(null);
  await bridge('item:close', { itemId: second.id });
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.delete').map((one) => one['threadId'])).toContain(silent.slice(3));
  await expect.poll(() => fake.shellOf(silent.slice(3))).toBe(null);
  const errors = mozel.errors();
  expect(errors, errors.join('\n')).toEqual([]);
});
