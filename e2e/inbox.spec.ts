// The inbox: Projects or Inbox at the top of the right sidebar, as two signs (a folder, a tray) at the right end of its
// top row with a lens under the chosen one; on Inbox, a card for each conversation that waits for the user, answered
// where it stands. A card answered is gone at once, without motion. On the T3 Code stand-in.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, menuCommand, rightSidebarOnGlass, signsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
let a = '';
let b = '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 20_000 }).toBe('idle');
const right = () => mozel.chrome.locator('.sidebar-right');
const inboxTab = () => right().getByRole('tab', { name: /^Inbox/ });
const projectsTab = () => right().getByRole('tab', { name: 'Projects', exact: true });
type Box = { l: number; t: number; r: number; b: number; w: number; h: number };
/** Where the switch's parts stand: the sidebar, its top row and fold button, the tabs, the lens, the projects' list. */
const layout = () =>
  mozel.chrome.evaluate(() => {
    const box = (el: Element | null | undefined): Box | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
    };
    const side = document.querySelector('.sidebar-right')!;
    const bar = side.querySelector(':scope > .titlebar')!;
    const list = side.querySelector('[role="tablist"]')!;
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    return {
      side: box(side)!,
      bar: box(bar)!,
      fold: box(bar.querySelector('button'))!,
      inBar: bar.contains(list),
      tabs: tabs.map((one) => box(one)!),
      words: tabs.map((one) => one.innerText.trim()),
      lens: box(list.querySelector('.rsw-lens')),
      projects: box(side.querySelector(':scope > .projects'))!,
    };
  });
/** The lens's left edge at every frame for `ms` from now (read back with `lensFrames`). */
const recordLens = (ms: number) =>
  mozel.chrome.evaluate((span) => {
    const g = window as unknown as { __lens: number[] };
    g.__lens = [];
    const lens = document.querySelector('.sidebar-right [role="tablist"] .rsw-lens');
    if (!lens) throw new Error('no lens under the switch');
    const until = performance.now() + span;
    const step = (): void => {
      g.__lens.push(lens.getBoundingClientRect().left);
      if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, ms);
const lensFrames = () => mozel.chrome.evaluate(() => (window as unknown as { __lens: number[] }).__lens);
const card = (threadId: string) => right().locator(`.ib-card[data-thread="${threadId}"]`);
const responds = () => fake.commands.filter((one) => one['type'] === 'runtime-request.respond');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-inbox-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 60 });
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
  await mozel.chrome.keyboard.press('Escape');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('Lens pair: two signs at the right end of the top row, no words, a lens under the chosen one, and the list starts right under that row, also at the narrowest', async () => {
  await mozel.chrome.mouse.move(2, 400);
  await expect(right().getByRole('tablist', { name: 'Projects or Inbox' }).getByRole('tab')).toHaveCount(2);
  await expect(projectsTab()).toHaveAttribute('aria-selected', 'true');
  await expect(projectsTab()).toHaveAttribute('title', 'Projects');
  await expect(inboxTab()).toHaveAttribute('title', 'Inbox');
  for (const width of [null, 220, 420]) {
    if (width) await mozel.chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', `${w}px`), width);
    await expect.poll(async () => Math.round((await layout()).side.w)).toBe(width ?? Math.round((await layout()).side.w));
    const at = await layout();
    // In the top row, beside the fold button, at its right end; each sign 42 × 26, none squeezed.
    expect(at.inBar).toBe(true);
    expect(at.tabs.map((one) => [Math.round(one.w), Math.round(one.h)])).toEqual([[42, 26], [42, 26]]);
    for (const one of at.tabs) expect(Math.abs((one.t + one.b) / 2 - (at.fold.t + at.fold.b) / 2)).toBeLessThan(1);
    expect(at.side.r - at.tabs[1]!.r).toBeGreaterThanOrEqual(4);
    expect(at.side.r - at.tabs[1]!.r).toBeLessThanOrEqual(12);
    expect(at.tabs[0]!.l - at.fold.r).toBeGreaterThan(60);
    // No words on the glass: Projects says nothing, Inbox at most its number.
    expect(at.words[0]).toBe('');
    expect(at.words[1]).toMatch(/^\d*\+?$/);
    // The lens lies exactly under the chosen sign.
    expect(at.lens).not.toBeNull();
    expect(Math.abs(at.lens!.l - at.tabs[0]!.l) + Math.abs(at.lens!.w - at.tabs[0]!.w) + Math.abs(at.lens!.t - at.tabs[0]!.t)).toBeLessThan(1);
    // No row of its own for the switch: the list begins where the top row ends.
    expect(Math.round(at.bar.h)).toBe(40);
    expect(Math.abs(at.projects.t - at.bar.b)).toBeLessThan(1);
  }
  await mozel.chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
});

test('a press on the other sign glides the lens to it (240 ms) and shows the other list; ← → Home End move it at once, with nothing moving', async () => {
  const { tabs } = await layout();
  await recordLens(700);
  await inboxTab().click();
  await expect(inboxTab()).toHaveAttribute('aria-selected', 'true');
  await expect(right().locator('.projects')).toBeHidden();
  await expect(right().locator('.ib-body')).toBeVisible();
  await mozel.chrome.waitForTimeout(800);
  const glide = await lensFrames();
  expect(Math.abs(glide[0]! - tabs[0]!.l)).toBeLessThan(1);
  expect(Math.abs(glide.at(-1)! - tabs[1]!.l)).toBeLessThan(1);
  expect(glide.filter((left) => left > tabs[0]!.l + 1 && left < tabs[1]!.l - 1).length).toBeGreaterThan(3);
  // The keyboard: from the chosen sign, ← chooses Projects and takes the keyboard with it; the lens is there at once.
  await expect(inboxTab()).toHaveAttribute('tabindex', '0');
  await expect(projectsTab()).toHaveAttribute('tabindex', '-1');
  await inboxTab().focus();
  const still = async (on: 'projects' | 'inbox') => {
    const now = await mozel.chrome.evaluate(() => {
      const list = document.querySelector('.sidebar-right [role="tablist"]')!;
      const lens = list.querySelector('.rsw-lens')!;
      const shown = document.querySelector('.sidebar-right :is(.projects, .ib-body):not([hidden])');
      return { left: lens.getBoundingClientRect().left, moving: lens.getAnimations().length + (shown?.getAnimations().length ?? 0) };
    });
    expect(now.moving).toBe(0);
    expect(Math.abs(now.left - tabs[on === 'projects' ? 0 : 1]!.l)).toBeLessThan(1);
  };
  for (const [key, on] of [['ArrowLeft', 'projects'], ['ArrowLeft', 'projects'], ['End', 'inbox'], ['Home', 'projects'], ['ArrowRight', 'inbox'], ['ArrowRight', 'inbox']] as const) {
    await mozel.chrome.keyboard.press(key);
    const tab = on === 'projects' ? projectsTab() : inboxTab();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('tabindex', '0');
    await still(on);
  }
  await expect(right().locator('.ib-body')).toBeVisible();
  expect(mozel.errors()).toEqual([]);
});

test('Projects or Inbox: the switch shows the cards in place of the projects, and how many wait', async () => {
  await projectsTab().click();
  await expect(right().getByRole('tab')).toHaveCount(2);
  await expect(right().locator('.projects')).toBeVisible();
  await inboxTab().click();
  await expect(right().locator('.projects')).toBeHidden();
  await expect(right().locator('.ib-body')).toBeVisible();
  await expect(inboxTab()).toHaveAttribute('aria-selected', 'true');
});

test('an approval is a card with its buttons; Allow answers it, and the card is gone at once, with no motion', async () => {
  const before = responds().length;
  void fake.approvalWaits(fake.threadIds.b, 'Write the inbox file');
  await expect(card(b)).toBeVisible({ timeout: 15_000 });
  await expect(card(b).locator('.ib-kind')).toHaveText('Approval');
  await expect(inboxTab().locator('.rsw-count')).toHaveText(/^[1-9]/);
  await shoot('inbox-approval');
  await card(b).locator('.ib-chip.primary').click();
  await expect.poll(() => responds().length).toBe(before + 1);
  expect(responds().at(-1)?.['decision']).toBe('accept');
  await expect(card(b)).toHaveCount(0);
  await expect(mozel.chrome.locator('body > canvas')).toHaveCount(0);
  await idle(b);
});

test('a question is answered from its card: its options, or words of one’s own in Other', async () => {
  void fake.questionWaits(fake.threadIds.b, 'Ask me in the inbox');
  await expect(card(b).locator('.ib-kind')).toHaveText('Question', { timeout: 15_000 });
  const options = card(b).locator('.ib-option');
  await expect(options.first()).toBeVisible({ timeout: 10_000 });
  await expect(card(b).locator('.ib-q-send')).toBeDisabled();
  await options.nth(1).click();
  await expect(card(b).locator('.ib-option.on')).toHaveCount(1);
  // Words of one's own win over the option.
  await card(b).locator('.ib-other-input').fill('Teal');
  await expect(card(b).locator('.ib-option.on')).toHaveCount(0);
  await shoot('inbox-question');
  await card(b).locator('.ib-other-input').press('Enter');
  await expect.poll(() => JSON.stringify(responds().at(-1)?.['answers'] ?? null)).toContain('Teal');
  await expect(card(b)).toHaveCount(0);
  await idle(b);
});

test('a finished turn not yet seen is a card with a reply box; a reply sent goes to the conversation; × marks it seen', async () => {
  // A turn another client started, finished while this conversation is not in front.
  void fake.otherClientSends(fake.threadIds.a, 'Tell me something', 'Here is something to read.');
  await expect(card(a).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await expect(card(a).locator('.ib-says')).toContainText('Here is something to read.');
  const sent = fake.commands.filter((one) => one['type'] === 'message.dispatch').length;
  await card(a).locator('.ib-reply-input').fill('Thanks, go on.');
  await card(a).locator('.ib-reply-input').press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'message.dispatch').length, { timeout: 10_000 }).toBe(sent + 1);
  expect(JSON.stringify(fake.commands.filter((one) => one['type'] === 'message.dispatch').at(-1))).toContain('Thanks, go on.');
  await expect(card(a)).toHaveCount(0);
  // The card goes at once, before the conversation has even begun the reply's turn (it is still idle then): wait for
  // that turn to have run and ended (its own answer said), or the next turn would overlap it in the stand-in.
  await expect.poll(async () => {
    const one = (await threads()).find((thread) => thread.id === a);
    return one?.status === 'idle' && one.lastSaid !== '' && !one.lastSaid.includes('Here is something to read.');
  }, { timeout: 20_000 }).toBe(true);
  // Done again (a turn from another client: one sent from Mozel ends seen); this time put away unanswered.
  void fake.otherClientSends(fake.threadIds.a, 'Once more', 'Another thing to read.');
  await expect(card(a).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await card(a).locator('.ib-dismiss').click();
  await expect(card(a)).toHaveCount(0);
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.unseen).toBe(false);
  await shoot('inbox-empty');
});

test('two cards: the one answered is gone at once, and the one under it takes its place without moving through frames', async () => {
  void fake.otherClientSends(fake.threadIds.a, 'First of two', 'The first answer.');
  await expect(card(a).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await idle(a);
  void fake.otherClientSends(fake.threadIds.b, 'Second of two', 'The second answer.');
  await expect(card(b).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await idle(b);
  // Newest first: b on top, a under it.
  await expect(right().locator('.ib-card')).toHaveCount(2);
  // Two wait: the tray's name says so, and beside it stands the number alone (no pill, the muted ink, tabular).
  await expect(inboxTab()).toHaveAttribute('aria-label', 'Inbox, 2 waiting');
  const count = await inboxTab().evaluate((tab) => {
    const el = tab.querySelector('span:not(.rsw-lens)')!;
    const probe = document.createElement('span');
    probe.style.color = 'var(--fg-muted)';
    tab.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    const s = getComputedStyle(el);
    return { text: el.textContent, hidden: el.getAttribute('aria-hidden'), ground: s.backgroundColor, ring: s.boxShadow, padding: s.padding, figures: s.fontVariantNumeric, ink: s.color === muted };
  });
  expect(count).toEqual({ text: '2', hidden: 'true', ground: 'rgba(0, 0, 0, 0)', ring: 'none', padding: '0px', figures: 'tabular-nums', ink: true });
  expect(await right().locator('.ib-card').first().getAttribute('data-thread')).toBe(b);
  const fromTop = (await card(a).boundingBox())!.y;
  const topOf = (await card(b).boundingBox())!.y;
  // Its top, frame by frame, from the press until it rests.
  await mozel.chrome.evaluate((id) => {
    const g = window as unknown as { __tops: number[] };
    g.__tops = [];
    const el = document.querySelector(`.sidebar-right .ib-card[data-thread="${id}"]`)!;
    const until = performance.now() + 1400;
    const step = (): void => {
      g.__tops.push(el.getBoundingClientRect().top);
      if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, a);
  await card(b).locator('.ib-dismiss').click();
  await expect(card(b)).toHaveCount(0);
  await mozel.chrome.waitForTimeout(1500);
  const tops = await mozel.chrome.evaluate(() => (window as unknown as { __tops: number[] }).__tops);
  // No scan and no glide: it jumps from where it was straight to where the answered one stood.
  expect(Math.abs(tops[0]! - fromTop)).toBeLessThan(1);
  const between = tops.filter((top) => top < fromTop - 1 && top > topOf + 1);
  expect(between).toEqual([]);
  expect(Math.abs(tops.at(-1)! - topOf)).toBeLessThan(1);
  expect(await mozel.chrome.locator('body > canvas').count()).toBe(0);
  await card(a).locator('.ib-dismiss').click();
  await expect(card(a)).toHaveCount(0);
});

test('a reply sent from the top card: sent once for two quick Returns, and the card under it takes its place without motion', async () => {
  void fake.otherClientSends(fake.threadIds.a, 'Under', 'The lower answer.');
  await expect(card(a).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await idle(a);
  void fake.otherClientSends(fake.threadIds.b, 'Over', 'The upper answer.');
  await expect(card(b).locator('.ib-kind')).toHaveText('Done', { timeout: 20_000 });
  await idle(b);
  await expect(right().locator('.ib-card')).toHaveCount(2);
  expect(await right().locator('.ib-card').first().getAttribute('data-thread')).toBe(b);
  const fromTop = (await card(a).boundingBox())!.y;
  const topOf = (await card(b).boundingBox())!.y;
  const sent = fake.commands.filter((one) => one['type'] === 'message.dispatch').length;
  await card(b).locator('.ib-reply-input').fill('Go on, please.');
  await expect(card(b).locator('.ib-reply-input')).toBeFocused();
  // Two Returns in one go (before the first send has come back), and the lower card's top at every frame from there.
  await mozel.chrome.evaluate(([lower, upper]) => {
    const g = window as unknown as { __tops: number[] };
    g.__tops = [];
    const el = document.querySelector(`.sidebar-right .ib-card[data-thread="${lower}"]`)!;
    const until = performance.now() + 1600;
    const step = (): void => {
      g.__tops.push(el.getBoundingClientRect().top);
      if (performance.now() < until) requestAnimationFrame(step);
    };
    // Where it stands before the press (the send may come back, and the card go, before the next frame).
    g.__tops.push(el.getBoundingClientRect().top);
    requestAnimationFrame(step);
    const input = document.querySelector<HTMLInputElement>(`.sidebar-right .ib-card[data-thread="${upper}"] .ib-reply-input`)!;
    for (let i = 0; i < 2; i += 1) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }, [a, b] as const);
  // The conversation takes the message and goes to work (the stand-in answers in 60 ms).
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'message.dispatch').length, { timeout: 10_000 }).toBe(sent + 1);
  await mozel.chrome.waitForTimeout(1700);
  expect(fake.commands.filter((one) => one['type'] === 'message.dispatch').length).toBe(sent + 1);
  const tops = await mozel.chrome.evaluate(() => (window as unknown as { __tops: number[] }).__tops);
  expect(Math.abs(tops[0]! - fromTop)).toBeLessThan(1);
  const between = tops.filter((top) => top < fromTop - 1 && top > topOf + 1);
  expect(between).toEqual([]);
  expect(Math.abs(tops.at(-1)! - topOf)).toBeLessThan(1);
  await idle(b);
  await card(a).locator('.ib-dismiss').click();
  await expect(card(a)).toHaveCount(0);
});

test('pressing a card’s title opens its conversation; Projects brings the list back', async () => {
  void fake.questionWaits(fake.threadIds.b, 'Ask me once more');
  await expect(card(b)).toBeVisible({ timeout: 15_000 });
  await card(b).locator('.ib-head').click();
  const itemId = (await itemOf(b))!;
  await expect.poll(async () => {
    const snap = (await bridge('state:get')) as { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }> };
    return snap.spaces.find((one) => one.id === snap.activeSpaceId)?.activeItemId;
  }).toBe(itemId);
  await projectsTab().click();
  await expect(right().locator('.projects')).toBeVisible();
  await expect(right().locator('.ib-body')).toBeHidden();
  expect(mozel.errors()).toEqual([]);
});

test('two fingers sideways over the right sidebar turn Projects and Inbox, one turn a gesture; an up-and-down scroll turns nothing', async () => {
  await expect(projectsTab()).toHaveAttribute('aria-selected', 'true');
  const box = (await right().boundingBox())!;
  await mozel.chrome.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Towards the left: Inbox; the rest of the same gesture does not turn it back.
  for (const dx of [30, 30, 30, 30]) await mozel.chrome.mouse.wheel(dx, 0);
  await expect(inboxTab()).toHaveAttribute('aria-selected', 'true');
  await mozel.chrome.waitForTimeout(400);
  // Up and down: nothing.
  for (const dy of [60, 60]) await mozel.chrome.mouse.wheel(0, dy);
  await mozel.chrome.waitForTimeout(400);
  await expect(inboxTab()).toHaveAttribute('aria-selected', 'true');
  // Towards the right: Projects.
  for (const dx of [-40, -40]) await mozel.chrome.mouse.wheel(dx, 0);
  await expect(projectsTab()).toHaveAttribute('aria-selected', 'true');
  // A short swipe that leans a little: 45 px sideways with some up-and-down in it turns it at once.
  await mozel.chrome.waitForTimeout(200);
  for (const [dx, dy] of [[15, 10], [15, 8], [15, 6]] as const) await mozel.chrome.mouse.wheel(dx, dy);
  await expect(inboxTab()).toHaveAttribute('aria-selected', 'true');
  // Straight back the other way in the same breath: it turns again, without waiting for stillness.
  for (const dx of [-25, -25]) await mozel.chrome.mouse.wheel(dx, 0);
  await expect(projectsTab()).toHaveAttribute('aria-selected', 'true');
});

test('the signs (3 : 1) and the number beside the tray (4.5 : 1) keep their contrast on the glass in both looks, every colour, every share, at the narrowest and widest', async () => {
  test.setTimeout(400_000);
  if ((await inboxTab().getAttribute('aria-label')) === 'Inbox') {
    void fake.approvalWaits(fake.threadIds.a, 'Wait for the contrast');
    await expect(inboxTab()).toHaveAttribute('aria-label', /waiting$/, { timeout: 15_000 });
  }
  await expect(projectsTab()).toHaveAttribute('aria-selected', 'true');
  // Nothing hovered: the pointer rests on a bare spot of the left sidebar.
  await mozel.chrome.mouse.move(2, 400);
  const scope = '.sidebar-right [role="tablist"]';
  const signs = await rightSidebarOnGlass(mozel.chrome, scope, '.sidebar-right [role="tab"][aria-selected="false"]', signsOnGlass);
  const words = await rightSidebarOnGlass(mozel.chrome, scope, '.sidebar-right [role="tab"][aria-selected="false"]');
  const short: string[] = [];
  for (const [name, read] of Object.entries(signs)) {
    expect(read.lines, name).toBe(2);
    if (read.low < 3) short.push(`signs ${name}: ${read.low.toFixed(2)} ${read.which}`);
  }
  for (const [name, read] of Object.entries(words)) {
    expect(read.lines, name).toBe(1);
    if (read.low < 4.5) short.push(`number ${name}: ${read.low.toFixed(2)} ${read.which}`);
  }
  console.log(`lowest sign ${Math.min(...Object.values(signs).map((one) => one.low)).toFixed(2)}, lowest number ${Math.min(...Object.values(words).map((one) => one.low)).toFixed(2)}`);
  expect(short, short.join('\n')).toEqual([]);
});
