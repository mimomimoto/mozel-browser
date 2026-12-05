// The conversation screen as T3 Code draws it, against the stand-in for T3's server (e2e/fixtures/t3-fake.mjs): your
// message in a box at the left with its heading and the Steer mark, a skill's chip, the work under "Worked for Ns" with
// a row per call, the approval's slider as T3's three accept decisions, the question's circles and numbers, one chip
// for the model and its effort, the permissions chip in T3's words, the queued message's bubble, a turn's
// "Changes +N −N" tree, no minimap, a stopped run's divider, the microphone always there, and the thought's peek line
// held to the contrast floor.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL } from '../src/shared/material.ts';
import { launchMozel, menuCommand, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

/** A PNG of one colour, `width` × `height` (a large picture for the size tests). */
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

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const send = () => conv().locator('.cv-send');
const turns = () => conv().locator('.cv-turn');
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 20_000 }).toBe('idle');
const working = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 10_000 }).toBe('working');
const responds = () => fake.commands.filter((one) => one['type'] === 'runtime-request.respond');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const open = async (id: string): Promise<void> => {
  await row((await itemOf(id))!).click();
  await expect(conv()).toBeVisible();
};
let a = '';
let b = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-chat-')));
  fake = await startFakeT3({
    home: path.join(base, 't3home'),
    delayMs: 60,
    catalog: { commands: ['compact'], folderCommands: ['compact'], skills: ['hello'], folderSkills: ['hello'] },
    usageLimits: [
      { id: 'session', kind: 'session', label: 'Current session', usedPercent: 23, resetsAt: '2026-11-27T18:00:00.000Z' },
      { id: 'weekly', kind: 'weekly', label: 'Weekly limit', usedPercent: 37, resetsAt: '2026-12-01T09:00:00.000Z' },
      { id: 'fable', kind: 'weekly', label: 'Fable weekly', usedPercent: 80, modelIds: ['claude-fable-5-1'] },
    ],
  });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('your message stands in a box at the right with Copy, Copy prompt link and Edit from here; one another agent sent is headed Agent; a steered one wears Steer; a skill is its chip', async () => {
  await open(a);
  // The box ends at the column's right edge, not its left.
  const at = await conv().locator('.cv-you').first().evaluate((el) => {
    const col = el.closest('.cv-col')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { left: box.left - col.left, right: col.right - box.right };
  });
  expect(at.right, `the box ends ${at.right} px from the column's right edge, ${at.left} px from its left`).toBeLessThan(at.left);
  const first = conv().locator('.cv-you-row').first();
  await first.hover();
  expect(await first.locator('.cv-tools .iconbtn').evaluateAll((all) => all.map((el) => el.getAttribute('title')))).toEqual(['Copy', expect.stringMatching(/^Copy as a prompt link/), 'Edit from here']);
  await first.locator('.cv-rewind').click();
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label')).toHaveText(['Edit from here', 'Fork from here']);
  await mozel.chrome.keyboard.press('Escape');
  // Another agent's words (T3's `createdBy: agent`): the heading says so.
  void fake.sentAs(fake.threadIds.a, 'Words of another agent', { by: 'agent' });
  await working(a);
  await expect(conv().locator('.cv-you-row').last().locator('.cv-you-head')).toHaveText('Agent');
  await idle(a);
  // Words that steered a turn (T3's `inputIntent: steer`): the mark over them.
  void fake.sentAs(fake.threadIds.a, 'Steered words', { steer: true });
  await working(a);
  await expect(conv().locator('.cv-you-row').last().locator('.cv-you-steer')).toHaveText(/Steer$/);
  await idle(a);
  // T3 Code's own words (`creationSource: server`), and a skill named at the start as T3's chip.
  void fake.sentAs(fake.threadIds.a, '$hello and say hi', { by: 'agent', source: 'server' });
  await working(a);
  await expect(conv().locator('.cv-you-row').last().locator('.cv-you-head')).toHaveText('Sent by T3 Code');
  await expect(conv().locator('.cv-you-row').last().locator('.cv-skill')).toHaveText('hello');
  await idle(a);
  // The provider woke its own agent (Claude Code's notice that background work ended, `creationSource: provider`):
  // a quiet line at the head of the turn, not a message with "Agent" over it.
  const rows = await conv().locator('.cv-you-row').count();
  void fake.sentAs(fake.threadIds.a, 'Background command "npm run release" failed with exit code 1', { by: 'agent', source: 'provider' });
  await expect(conv().locator('.cv-ended-turn').last()).toHaveText('“npm run release” failed (exit code 1)');
  await expect(conv().locator('.cv-ended-turn').last()).not.toHaveAttribute('title', /./);
  await idle(a);
  await expect(conv().locator('.cv-you-row')).toHaveCount(rows);
  await shoot('t3-chat-message');
});

test('the work of a turn stands under "Worked for Ns" with a row per call and its kind’s icon, read without opening; the heading folds the rows', async () => {
  await open(a);
  // An ended turn shows its work as one line; a press unfolds its calls and thoughts.
  const fold = turns().last().locator('.cv-turn-fold');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(fold.locator('.cv-work-time')).toHaveText(/^Worked( for \d+(\.\d+)?s)?$/);
  await expect(turns().last().locator('.cv-work, .cv-thought')).toHaveCount(0);
  await expect(turns().last().locator('.cv-said').first()).toBeVisible();
  await shoot('t3-chat-turn-folded');
  // Where the line stands among what the agent said, and what follows it.
  const place = () => turns().last().evaluate((turn) => {
    const kids = [...turn.children].filter((el) => !el.classList.contains('cv-foot'));
    const at = kids.findIndex((el) => el.classList.contains('cv-turn-fold'));
    return { said: kids.slice(0, at).filter((el) => el.classList.contains('cv-said')).length, next: kids[at + 1]?.className ?? '' };
  });
  const before = await place();
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect(fold).toBeFocused();
  // Opened, the line has not moved among the agent's words, and the work stands right under it.
  const after = await place();
  expect(after.said).toBe(before.said);
  expect(after.next).toMatch(/cv-(work|thought)/);
  const work = turns().last().locator('.cv-work').first();
  await expect(work.locator('.cv-work-time')).toHaveText(/^Worked( for \d+(\.\d+)?s)?$/);
  await expect(work.locator('.cv-work-rows .cv-call-line')).toHaveCount(1);
  await expect(work.locator('.cv-work-rows .cv-call-line svg').first()).toBeVisible();
  // The row says what the command does, the command itself in its tooltip and in the opened row.
  await expect(work.locator('.cv-work-rows .cv-call-title')).toHaveText('Print text');
  await expect(work.locator('.cv-work-rows .cv-call-title')).toHaveAttribute('data-detail', 'echo spike-ok');
  // No tooltip over the row: the command is read where the row opens.
  await expect(work.locator('.cv-work-rows .cv-call-title')).not.toHaveAttribute('title', /./);
  await work.locator('.cv-work-rows .cv-call-line').click();
  await expect(work.locator('.cv-call-body .cv-out.detail')).toHaveText('echo spike-ok');
  await work.locator('.cv-work-rows .cv-call-line').click();
  await work.locator('.cv-work-line').click();
  await expect(work.locator('.cv-work-rows')).toHaveCount(0);
  await work.locator('.cv-work-line').click();
  await expect(work.locator('.cv-work-rows .cv-call-line')).toHaveCount(1);
});

test('an approval’s buttons: one for each accept decision T3 offers (Claude’s request: no Always); Allow sends accept, Allow · this session acceptForSession; Cancel stands under More', async () => {
  await open(b);
  void fake.approvalWaits(fake.threadIds.b, 'Write the file');
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  // One button for each stop T3 offers (buttons, not a slider); Deny at the right. A request without options (T3's
  // Claude adapter sends none) offers what T3's own card does: no Always, which T3 takes for a refusal.
  await expect(ask().locator('.cv-reach-acts .btn')).toHaveText(['Allow', 'Allow · this session', 'Deny']);
  await expect(ask().locator('button[data-reach="everywhere"]')).toHaveCount(0);
  await expect(ask().locator('.cv-reach-rail')).toHaveCount(0);
  await ask().locator('.cv-ask-more-menu').click();
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label')).toHaveText(['Cancel']);
  await mozel.chrome.keyboard.press('Escape');
  await shoot('t3-chat-approval');
  await ask().locator('button[data-choice="allow"]').click();
  await expect.poll(() => responds().at(-1)?.['decision']).toBe('accept');
  await idle(b);
  void fake.approvalWaits(fake.threadIds.b, 'Write it again');
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await ask().locator('button[data-reach="conversation"]').click();
  await expect.poll(() => responds().at(-1)?.['decision']).toBe('acceptForSession');
  await idle(b);
});

test('a question’s options wear T3’s circle (a box where several may be chosen) and their number at the right', async () => {
  await open(a);
  void fake.questionWaits(fake.threadIds.a, 'Ask me two things', { two: true });
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(ask().locator('.cv-option .cv-option-mark.radio')).toHaveCount(2);
  await expect(ask().locator('.cv-other .cv-option-mark.radio')).toHaveCount(1);
  await expect(ask().locator('.cv-option-n')).toHaveText(['1', '2']);
  await shoot('t3-chat-question');
  await ask().locator('.cv-option', { hasText: 'Blue' }).click();
  await ask().locator('.cv-q-next').click();
  await expect(ask().locator('.cv-option .cv-option-mark.box')).toHaveCount(3);
  await expect(ask().locator('.cv-other .cv-option-mark.box')).toHaveCount(1);
  await ask().locator('.cv-option', { hasText: 'Apple' }).click();
  await expect(ask().locator('.cv-option.on .cv-option-mark.box')).toHaveCount(1);
  await ask().locator('.cv-q-next').click();
  await expect(ask()).toBeHidden();
  await idle(a);
  // Answered, the call that asked stays in the turn with the question and what was chosen after it (T3's recorded
  // answer, Blue), so that what was picked can be read later.
  const asked = turns().last().locator('.cv-call', { has: mozel.chrome.locator('.cv-call-answer') });
  await expect(asked.locator('.cv-call-title')).toHaveText('Which colour do you prefer?');
  await expect(asked.locator('.cv-call-answer')).toHaveText('Blue');
  await shoot('t3-chat-question-answered');
});

test('the bar: one chip for the model and its effort, the permissions chip in T3’s words; a pick sends T3’s mode', async () => {
  await open(a);
  await expect(conv().locator('.cv-pick.model')).toHaveText(/^Claude Haiku 5\.5$/);
  await expect(conv().locator('.cv-pick.effort')).toHaveCount(0);
  await conv().locator('.cv-pick.model').click();
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label', { hasText: /^Default effort$/ })).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-pick.access')).toHaveText('Supervised');
  await conv().locator('.cv-pick.access').click();
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label')).toHaveText(['Supervised', 'Auto-accept edits', 'Auto', 'Full access']);
  await shoot('t3-chat-permissions');
  await mozel.chrome.locator('.cv-menu-row', { hasText: /^Auto-accept edits/ }).click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.runtime-mode.set').at(-1)?.['runtimeMode']).toBe('auto-accept-edits');
  await expect(conv().locator('.cv-pick.access')).toHaveText('Auto-accept edits');
  await conv().locator('.cv-pick.access').click();
  await mozel.chrome.locator('.cv-menu-row', { hasText: /^Supervised/ }).click();
  await expect(conv().locator('.cv-pick.access')).toHaveText('Supervised');
});

test('a queued message is T3’s dashed bubble at the right with Send now, the pencil and the cross; Send now takes it into the turn', async () => {
  // A message sent while a request waits goes behind it (the stand-in queues it as T3's `queue_after_active`): typed
  // while the approval arrives, so that the typing guard holds the card and Return sends the words, not an answer.
  await open(b);
  await expect(field()).toBeVisible();
  await field().click();
  await field().type('After ', { delay: 120 });
  void fake.approvalWaits(fake.threadIds.b, 'Write once more');
  await field().type('this one', { delay: 120 });
  await field().press('Enter');
  const queued = conv().locator('.cv-queued');
  await expect(queued).toHaveCount(1);
  await expect(queued.locator('.cv-queued-text')).toHaveText('After this one');
  await expect(queued.locator('.cv-queued-now')).toHaveText('Send now');
  await expect(queued.locator('.cv-queued-edit')).toHaveAttribute('aria-label', 'Edit in the composer');
  await expect(queued.locator('[aria-label="Remove from queue"]')).toHaveCount(1);
  const at = await queued.evaluate((el) => {
    const col = el.closest('.cv-dock-col')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { left: box.left - col.left, right: col.right - box.right };
  });
  expect(at.right, `the bubble ends ${at.right} px from the right edge, ${at.left} px from the left`).toBeLessThan(at.left);
  await shoot('t3-chat-queued');
  await queued.locator('.cv-queued-now').click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'queued-message.promote-to-steer').length).toBe(1);
  await expect(queued).toHaveCount(0);
  await expect(ask()).toBeVisible();
  await ask().locator('button[data-choice="allow"]').click();
  await idle(b);
});

test('a turn’s changes: "Changes +N −N" unfolds the files it changed, each with Open diff', async () => {
  await open(b);
  // The last turn that changed a file (the approval's run wrote spike.txt); its edit's own counts, or the files' number
  // where the recording carries no diff.
  const turn = turns().filter({ has: mozel.chrome.locator('.cv-files') }).last();
  const files = turn.locator('.cv-files');
  await expect(files).toHaveText(/^(Changes \+\d+\s*−\d+|\d+ files?)$/);
  await files.click();
  await expect(turn.locator('.cv-change-name')).toHaveText(['spike.txt']);
  await expect(turn.locator('.cv-change-open')).toHaveText('Open diff');
  await shoot('t3-chat-changes');
  await files.click();
  await expect(turn.locator('.cv-changes')).toHaveCount(0);
});

test('no minimap at the conversation’s edge (the tabs above are the way back); Previous and Next turn stay the keys’', async () => {
  await open(a);
  await expect(conv().locator('.cv-map')).toHaveCount(0);
  await expect(conv().locator('.cv-map-mark')).toHaveCount(0);
  // The column's left margin balances its right with nothing beside it.
  const at = await conv().locator('.cv-col').evaluate((el) => {
    const cv = el.closest('.cv')!.getBoundingClientRect();
    const col = el.getBoundingClientRect();
    return { left: col.left - cv.left, right: cv.right - col.right };
  });
  expect(Math.abs(at.left - at.right), `the column stands ${at.left} px from the left, ${at.right} px from the right`).toBeLessThanOrEqual(2);
});

test('a stopped run is one divider, "Run interrupted · Stopped by user", not a box and a foot word', async () => {
  await open(a);
  void fake.otherClientSends(fake.threadIds.a, 'A run to stop');
  await working(a);
  await expect(send()).toHaveAttribute('data-does', 'stop');
  await send().click();
  await expect(turns().last().locator('.cv-foot .cv-notice.divider')).toHaveText('Run interrupted · Stopped by user');
  await expect(turns().last().locator('.cv-foot-word')).toHaveCount(0);
  await expect(turns().last().locator('.cv-notice.divider')).toHaveAttribute('role', 'separator');
  await shoot('t3-chat-divider');
  await idle(a);
});

test('a run that ended while T3 waits on what it left (an awaited command, a sub-agent) is at work: under the turn, on the row, and done when the wait ends', async () => {
  await open(a);
  await idle(a);
  const itemId = (await itemOf(a))!;
  await expect(row(itemId)).not.toHaveClass(/\bworking\b/);
  await expect(conv().locator('.cv-foot-held')).toHaveCount(0);
  fake.backgroundElsewhere(fake.threadIds.a, [{ kind: 'command', taskId: 'bg-1', command: 'npm run release:alpha', awaited: true }]);
  await working(a);
  await expect(conv().locator('.cv-foot-held')).toHaveText('Waiting · npm run release:alpha');
  await expect(row(itemId)).toHaveClass(/\bworking\b/);
  // Stop is offered, as T3 offers one for its background work.
  await expect(conv().locator('.cv-send')).toHaveAttribute('title', 'Stop');
  await shoot('t3-chat-held');
  // A sub-agent instead: T3's words follow.
  fake.backgroundElsewhere(fake.threadIds.a, [{ kind: 'subagent', taskId: 'sa-1' }]);
  await expect(conv().locator('.cv-foot-held')).toHaveText('Waiting on a subagent');
  // A command left running that nobody waits on (a dev server) does not hold the thread, as in T3.
  fake.backgroundElsewhere(fake.threadIds.a, [{ kind: 'command', taskId: 'dev', command: 'npm run dev' }]);
  await idle(a);
  await expect(conv().locator('.cv-foot-held')).toHaveCount(0);
  await expect(row(itemId)).not.toHaveClass(/\bworking\b/);
  fake.backgroundElsewhere(fake.threadIds.a, []);
});

test('a page the agent showed (html_render) is drawn in the turn with no network and no reach; its link opens it as a tab', async () => {
  await open(a);
  await idle(a);
  const html = '<!doctype html><title>Eight marks</title><h1>Marks</h1><script>fetch("https://example.com/x").then(() => { document.body.dataset.fetched = "yes"; }, () => { document.body.dataset.fetched = "no"; });</script>';
  fake.pageElsewhere(fake.threadIds.a, { title: 'Eight marks', html });
  const link = turns().last().locator('.cv-said a.cv-frame-open', { hasText: /^Open in Mozel$/ });
  await expect(link).toBeVisible({ timeout: 10_000 });
  await expect(turns().last().locator('.cv-said strong', { hasText: /^Eight marks$/ })).toBeVisible();
  // Drawn where its link stands, as T3 draws it: Mozel's own page scheme, sandboxed, at the height T3 asked for.
  const frame = turns().last().locator('.cv-said iframe.cv-frame');
  await expect(frame).toHaveAttribute('src', /^mozel-page:\/\/[0-9a-f]{32}\/[\w-]+\.html$/, { timeout: 10_000 });
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  expect(Math.round((await frame.boundingBox())!.height)).toBe(600);
  // A still preview in the turn: it takes no press itself; its box does, and opens the page large.
  expect(await frame.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  const box = turns().last().locator('.cv-said .cv-frame-box');
  await box.click();
  const large = conv().locator('.cv-frameview .cv-frameview-page');
  await expect(large).toBeVisible();
  await expect(large).toHaveAttribute('sandbox', 'allow-scripts');
  expect((await large.boundingBox())!.height).toBeGreaterThan(600);
  await mozel.chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-frameview')).toHaveCount(0);
  await expect(box).toBeFocused();
  const framed = () => mozel.chrome.frames().find((one) => one.url().startsWith('mozel-page:'));
  await expect.poll(() => framed()?.url() ?? '', { timeout: 10_000 }).toMatch(/^mozel-page:/);
  const inner = framed()!;
  await expect.poll(() => inner.evaluate(() => document.body.dataset['fetched'] ?? ''), { timeout: 10_000 }).toBe('no');
  expect(await inner.evaluate(() => document.querySelector('h1')?.textContent)).toBe('Marks');
  await frame.scrollIntoViewIfNeeded();
  await shoot('t3-chat-frame');
  // Nothing of Mozel's is within its reach: not the page around it, not its bridge, not the clipboard.
  const reach = await inner.evaluate(async () => {
    let top = 'refused';
    try {
      top = String((window.top as unknown as { document: Document }).document.title);
    } catch {
      // an opaque origin
    }
    const clip = await navigator.clipboard.readText().then(() => 'read', () => 'refused');
    return { top, bridge: typeof (window as unknown as { mozel?: unknown }).mozel, clip, origin: window.origin };
  });
  expect(reach).toEqual({ top: 'refused', bridge: 'undefined', clip: 'refused', origin: 'null' });
  await link.click();
  type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null; groups: Array<{ id: string; name: string; root: string | null; tray?: string }>; groupOf: Record<string, string> }>; items: Record<string, { id: string; title?: string; url?: string }> };
  const snap = async () => (await bridge('state:get')) as Snap;
  const front = async () => {
    const now = await snap();
    const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
    return space.activeItemId ? now.items[space.activeItemId] : undefined;
  };
  await expect.poll(async () => (await front())?.title, { timeout: 20_000 }).toBe('Eight marks');
  const shown = (await front())!;
  expect(shown.url).toMatch(/^mozel-page:\/\/[0-9a-f]{32}\/[^/]+\.html$/);
  const page = mozel.app.windows().find((candidate) => candidate.url() === shown.url)!;
  await expect.poll(() => page.evaluate(() => document.body.dataset['fetched'] ?? ''), { timeout: 10_000 }).toBe('no');
  // On the left, in the tray of the conversation's project (the right holds the agents, the left what they made); made
  // when there was none.
  const placed = await snap();
  const space = placed.spaces.find((one) => one.id === placed.activeSpaceId)!;
  const frontId = (await front())!.id;
  const holder = space.groups.find((group) => group.id === space.groupOf[frontId]);
  const conversation = Object.values(placed.items).find((item) => (item as { threadId?: string }).threadId === a)!;
  const project = placed.spaces.flatMap((one) => one.groups.filter((group) => group.root !== null && group.id === one.groupOf[conversation.id]))[0];
  expect(holder?.root).toBeNull();
  expect(holder?.tray).toBe(project?.root);
  expect(holder?.name).toBe(project?.name);
  expect(project?.name).toBeTruthy();
  await expect(mozel.chrome.locator(`.sidebar:not(.sidebar-right) .ptray .item[data-id="${frontId}"]`)).toBeVisible();
  await shoot('t3-chat-frame-left');
  // Pressed again: the same tab comes to the front, no second one.
  await open(a);
  await turns().last().locator('.cv-said a.cv-frame-open').click();
  await expect.poll(async () => (await front())?.url, { timeout: 10_000 }).toBe(shown.url);
  expect(Object.values((await snap()).items).filter((item) => item.url === shown.url)).toHaveLength(1);
  // The page was read at the address T3 signs for it.
  expect(fake.commands.some((one) => one['type'] === 'createAssetUrl')).toBe(true);
});

test('a page shown before more words of the turn keeps its frame and its Open in Mozel', async () => {
  await open(a);
  await idle(a);
  const html = '<!doctype html><title>Early</title><h1>Early</h1>';
  fake.pageElsewhere(fake.threadIds.a, { title: 'Early page', html });
  fake.pageElsewhere(fake.threadIds.a, { title: 'Later page', html: html.replace(/Early/g, 'Later') });
  const early = turns().last().locator('.cv-said', { has: mozel.chrome.locator('strong', { hasText: /^Early page$/ }) });
  await expect(turns().last().locator('.cv-said strong', { hasText: /^Later page$/ })).toBeVisible({ timeout: 10_000 });
  // The earlier words of a turn are quieted (interim), and its page is still drawn and can still be opened.
  await expect(early).toHaveClass(/interim/);
  const seen = await early.evaluate((block) => {
    const frame = block.querySelector('iframe.cv-frame')!;
    const link = block.querySelector('a.cv-frame-open')!;
    // Nothing of it is cut off (a clamped block keeps the rest below its two lines, out of sight).
    const whole = block.scrollHeight - block.clientHeight <= 1;
    link.scrollIntoView({ block: 'center' });
    const box = block.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
    return { whole, frame: getComputedStyle(frame).display, height: Math.round(frame.getBoundingClientRect().height), inside: at.bottom <= box.bottom + 0.5 && at.top >= box.top - 0.5, hit: hit === link || link.contains(hit) };
  });
  expect(seen).toEqual({ whole: true, frame: 'block', height: 600, inside: true, hit: true });
});

test('a picture and a page in a turn keep a reading size, not the column’s width', async () => {
  await open(a);
  await idle(a);
  // A large picture (1600 × 1000) the agent looked at.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-pic-'));
  const file = path.join(dir, 'wide.png');
  writeFileSync(file, solidPng(1600, 1000));
  fake.viewedElsewhere(fake.threadIds.a, file);
  const img = turns().last().locator('.md-local-image.shown img').last();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10_000 }).toBe(1600);
  const box = (await img.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(420.5);
  expect(box.height).toBeLessThanOrEqual(320.5);
  // Its proportions kept.
  expect(Math.abs(box.width / box.height - 1.6)).toBeLessThan(0.02);
  // Pressed, it is shown whole in the conversation's viewer; Escape closes it and gives the keyboard back to the picture.
  const holder = turns().last().locator('.md-local-image.shown.opens').last();
  await expect(holder).toHaveAttribute('role', 'button');
  await holder.click();
  const view = conv().locator('.cv-picview');
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('aria-label', 'A picture in the answer');
  const whole = (await view.locator('.cv-picview-img').boundingBox())!;
  expect(whole.width).toBeGreaterThan(box.width * 1.5);
  await mozel.chrome.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(holder).toBeFocused();
  // Return on it opens it too.
  await mozel.chrome.keyboard.press('Enter');
  await expect(conv().locator('.cv-picview')).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await expect(conv().locator('.cv-picview')).toHaveCount(0);
  // A page asked at 1000 px: at most 720 wide and 640 tall in the turn.
  fake.pageElsewhere(fake.threadIds.a, { title: 'Tall', html: '<!doctype html><title>Tall</title><h1>Tall</h1>' });
  await expect.poll(() => turns().last().locator('iframe.cv-frame').count(), { timeout: 10_000 }).toBeGreaterThan(0);
  const frame = (await turns().last().locator('iframe.cv-frame').last().boundingBox())!;
  expect(frame.width).toBeLessThanOrEqual(720.5);
  expect(frame.height).toBeLessThanOrEqual(640.5);
  await shoot('t3-chat-reading-size');
});

test('the ring beside the field is the week’s limit of the plan, its number in the middle; pressed, every limit and the context; no Plan switch', async () => {
  await open(a);
  // Plan mode is chosen in the host: the bar has no switch for it.
  await expect(conv().locator('.cv-input')).toBeVisible();
  await expect(conv().locator('.cv-pick.plan')).toHaveCount(0);
  await expect(conv().locator('.cv-bar, .cv-foot').filter({ hasText: /^Plan$/ })).toHaveCount(0);
  // T3's usageLimits of the provider (the Fable-only window is not this model's and is left out).
  const ring = conv().locator('.cv-meter-btn.wide');
  await expect(ring.locator('.cv-meter-n')).toHaveText('37', { timeout: 70_000 });
  await expect(ring).toHaveAttribute('aria-label', /^37% of Weekly limit used/);
  // In cells: 28 round a square of eight, lit clockwise from the top middle, 37 % ten of them.
  expect(await ring.locator('.cv-meter').evaluate((el) => {
    const cells = [...el.querySelectorAll('.pxl-ring > i')];
    return { ring: cells.filter((cell) => !cell.classList.contains('x')).length, lit: cells.flatMap((cell, i) => (cell.classList.contains('on') ? [i] : [])) };
  })).toEqual({ ring: 28, lit: [4, 5, 6, 7, 15, 23, 31, 39, 47, 55] });
  // Its number is read on the bar's own ground in both appearances (never white on white).
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme, material: { through: DEFAULT_MATERIAL.through } });
    await expect.poll(() => mozel.chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await mozel.chrome.waitForTimeout(300);
    const low = await wordsOnGlass(mozel.chrome, '.pane.active .cv-meter-n', BEHIND_GROUNDS[scheme]);
    console.log(`ring number ${scheme} ${low.low.toFixed(2)} (${low.lines} lines)`);
    expect(low.lines, `${scheme}: lines read`).toBeGreaterThan(0);
    expect(low.low, `${scheme}: ${low.which}`).toBeGreaterThanOrEqual(4.5);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await ring.click();
  const labels = mozel.chrome.locator('.cv-menu .cv-menu-label');
  await expect(labels.first()).toHaveText('23% · Current session');
  await expect(labels.nth(1)).toHaveText('37% · Weekly limit');
  await expect(mozel.chrome.locator('.cv-menu')).not.toContainText('Fable weekly');
  await expect(labels.last()).toHaveText('Make it shorter');
  await shoot('t3-chat-limits');
  await mozel.chrome.keyboard.press('Escape');
});

test('the microphone is always there, "Start voice input"; More has Find in thread and neither Contents nor Read Answers Aloud', async () => {
  await open(a);
  await expect(conv().locator('.cv-voice')).toHaveAttribute('aria-label', 'Start voice input');
  await conv().locator('.cv-more-menu').click();
  const labels = await mozel.chrome.locator('.cv-menu .cv-menu-label').allTextContents();
  expect(labels).toContain('Find in thread');
  expect(labels).not.toContain('Contents');
  expect(labels).not.toContain('Read Answers Aloud');
  await mozel.chrome.keyboard.press('Escape');
});

test('the thought’s peek line reaches the contrast floor on the glass, dark and light', async () => {
  await open(a);
  // Reached first: a page drawn in a later turn can leave it out of sight, where its row is not laid out.
  await expect(conv().locator('.cv-thought-peek').first()).toBeAttached();
  await conv().locator('.cv-thought-peek').first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(conv().locator('.cv-thought-peek').first()).toBeVisible();
  // In the middle of the column, not under the pane's head at the top edge (where its words would be read on the
  // head's glass).
  await conv().locator('.cv-thought-line').first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await mozel.chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme, material: { through: DEFAULT_MATERIAL.through } });
    await expect.poll(() => mozel.chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await mozel.chrome.waitForTimeout(300);
    lowest[scheme] = await wordsOnGlass(mozel.chrome, '.pane.active .cv-thought-line', BEHIND_GROUNDS[scheme]);
    await shoot(`t3-chat-thought-${scheme}`);
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`thought peek lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  for (const [name, low] of Object.entries(lowest)) {
    expect(low.lines, `${name}: lines read`).toBeGreaterThan(0);
    expect(low.low, `${name}: ${low.which}`).toBeGreaterThanOrEqual(4.5);
  }
  expect(mozel.errors()).toEqual([]);
});

test('the timeline is named on its button at the band’s right; opened, its rows are as tall as the conversations they show', async () => {
  await open(a);
  const score = mozel.chrome.locator('.score');
  const toggle = score.locator('.score-toggle');
  await expect(toggle).toHaveText('Timeline');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveAttribute('aria-label', 'Hide the timeline');
  // One row of 38 px a conversation (two here), and 8 px of air: no empty rows under them.
  const rows = await score.locator('.score-names-in > *').count();
  expect(rows).toBeGreaterThan(0);
  await expect.poll(() => score.locator('.score-lanes').evaluate((el) => el.getBoundingClientRect().height)).toBe(Math.min(rows, 5) * 38 + 8);
  await shoot('t3-chat-timeline');
  // A turn's card, taller than two rows, stands inside the band: the band grows for it while the pointer is there.
  await score.locator('.score-spot').first().hover();
  await expect(score.locator('.score-card')).toBeVisible();
  await expect.poll(() => score.evaluate((band) => {
    const card = band.querySelector('.score-card')!.getBoundingClientRect();
    return Math.round(band.getBoundingClientRect().bottom - card.bottom) >= 0;
  })).toBe(true);
  await shoot('t3-chat-timeline-card');
  await mozel.chrome.mouse.move(5, 600);
  await expect.poll(() => score.locator('.score-lanes').evaluate((el) => el.getBoundingClientRect().height)).toBe(Math.min(rows, 5) * 38 + 8);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(mozel.errors()).toEqual([]);
});

test('D2 · D5: words still coming end in the twinkle of work, gone when the answer is whole; the plan’s usage under the field is counted in cells', async () => {
  await open(a);
  await idle(a);
  // The mark at the end of an answer that streams is the twinkle, 21 cells on the page's clock. An answer streams in a
  // moment here: the page notes the mark the first time it is drawn (a watcher set beforehand).
  await mozel.chrome.evaluate(() => {
    const seen: unknown[] = [];
    (window as unknown as { __marks: unknown[] }).__marks = seen;
    const look = (): void => {
      const el = document.querySelector('.pane.active .cv-said.streaming .cv-said-mark');
      if (!el || seen.length > 0) return;
      const cells = [...el.querySelectorAll('i:not(.x)')];
      seen.push({ cells: cells.length, moves: getComputedStyle(cells[0]!).animationName, hidden: el.getAttribute('aria-hidden'), copied: getComputedStyle(el).userSelect, inLine: el.parentElement!.tagName, last: el.parentElement!.lastChild === el });
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
  void fake.otherClientSends(fake.threadIds.a, 'Say something long', 'The tests pass now and the types check too. Next the settings page gets its new switch, then the docs say why.');
  await expect.poll(() => mozel.chrome.evaluate(() => (window as unknown as { __marks: unknown[] }).__marks.length), { timeout: 15_000 }).toBe(1);
  expect(await mozel.chrome.evaluate(() => (window as unknown as { __marks: unknown[] }).__marks[0])).toEqual({ cells: 21, moves: 'pxl-twinkle', hidden: 'true', copied: 'none', inLine: expect.stringMatching(/^(P|LI|H[1-6]|DIV)$/), last: true });
  await idle(a);
  await expect(conv().locator('.cv-said-mark')).toHaveCount(0);

  // The program's word on its plan (as main hands it on): seven cells a window, lit for its share; from 80 % in the
  // colour of what needs you.
  const driver = ((await threads()).find((one) => one.id === a) as unknown as { driver: string }).driver;
  await mozel.app.evaluate(({ BrowserWindow }, d) => {
    const at = Date.now();
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('agent:usage', [{ driver: d, plan: 'Max', unavailable: false, at, windows: [
        { key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 42, resetsAt: at + 3_600_000, state: 'ok' },
        { key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: 88, resetsAt: at + 86_400_000, state: 'warning' },
      ] }]);
  }, driver);
  const usage = conv().locator('.cv-usage');
  await expect(usage).toBeVisible();
  const cells = (key: string) =>
    usage.locator(`.cv-usage-w[data-key="${key}"]`).evaluate((el) => {
      const all = [...el.querySelectorAll('.cv-usage-bar .pxl-row > i')];
      const probe = document.createElement('b');
      probe.style.color = 'var(--attention)';
      el.append(probe);
      const attention = getComputedStyle(probe).color;
      probe.remove();
      return { all: all.length, lit: all.filter((cell) => cell.classList.contains('on')).length, warns: getComputedStyle(all[0]!).backgroundColor === attention, share: getComputedStyle(el.querySelector('.cv-usage-bar')!).getPropertyValue('--share').trim() };
    });
  expect(await cells('five_hour')).toEqual({ all: 7, lit: 3, warns: false, share: '0.42' });
  expect(await cells('seven_day')).toEqual({ all: 7, lit: 6, warns: true, share: '0.88' });
  await mozel.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('agent:usage', []);
  });
  expect(mozel.errors()).toEqual([]);
});
