// The reply strip's sheet: the strip quotes one paragraph on one line; a click on it, or ⇧⌘J, opens it upward into a
// card with the whole turn, and the stage gives way for as long as the card is open. The AI is the stand-in of the
// reply suite (e2e/fixtures/fake-agent.mjs): no model, no network. `long` makes it answer at length, the way Claude Code
// lays a long answer out. The last test is the colour of what waits.
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildScheme } from '../src/shared/scheme.ts';
import { launchMozel, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

type Session = { id: string; ai: string | null; status: string };
const fixture = path.resolve(import.meta.dirname, 'fixtures', 'fake-agent.mjs');
const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const sessions = () => bridge('term:list') as Promise<Session[]>;
/** Fires an application-menu item by label (menu accelerators are not deliverable through Playwright). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const notifications = (patch: Record<string, unknown>) =>
  bridge('settings:set', { notifications: { agentDone: false, replyBar: true, ...patch } });
const strip = () => mozel.chrome.locator('.replybar');
const sheet = () => strip().locator('.sheet');
/** What a person does in the AI's own terminal: the words, then Enter. */
const ask = (words: string) => bridge('term:reply', { sessionId: agent, text: words, ai: true });
/** The strip is up for the answer to `words`, as one row. */
const answered = async (words: string, line: string): Promise<void> => {
  await ask(words);
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.line')).toHaveText(line);
  await expect(strip()).not.toHaveClass(/expanded/);
};
/** Where the strip, its parts and the stage stand, and where the keyboard is: read in one go. */
const places = () =>
  mozel.chrome.evaluate(() => {
    const box = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) };
    };
    const bar = document.querySelector('.replybar')!;
    const body = bar.querySelector<HTMLElement>('.sheet')!;
    const field = bar.querySelector<HTMLElement>('.reply')!;
    // What shows of the field: its box without what its clip takes off at the two ends.
    const cut = /^inset\(0px (\S+)px 0px (\S+)px/.exec(getComputedStyle(field).clipPath);
    const fieldBox = field.getBoundingClientRect();
    const active = document.activeElement;
    const keys = !active || active === document.body ? 'nowhere' : !bar.contains(active) ? 'elsewhere' : active.matches('.reply') ? 'field' : active.matches('.sheet') ? 'sheet' : active.matches('.choice') ? 'choice' : active.matches('.unfold') ? 'arrow' : 'strip';
    return {
      card: box(bar)!,
      stage: box(document.querySelector('.stage'))!,
      pane: box(document.querySelector('.stage .pane'))!,
      head: box(bar.querySelector('.who'))!,
      arrow: box(bar.querySelector('.unfold'))!,
      key: box(bar.querySelector('.foot .key'))!,
      field: field.hidden ? null : box(field),
      shown: { left: Math.round(fieldBox.left + (cut ? Number(cut[2]) : 0)), right: Math.round(fieldBox.right - (cut ? Number(cut[1]) : 0)) },
      sheet: getComputedStyle(body).display === 'none' ? null : { height: body.clientHeight, content: body.scrollHeight, at: Math.round(body.scrollTop), more: [...body.classList].filter((c) => c.startsWith('more')).sort() },
      clip: getComputedStyle(bar).clipPath,
      content: document.querySelector('.content')!.clientHeight,
      keys,
      // The chrome itself never scrolls for it.
      scrolls: [document.documentElement, document.body, document.querySelector('.app')!].map((el) => el.scrollHeight - el.clientHeight),
    };
  });
/** The turn as the sheet shows it: each part's kind and text. */
const turn = (): Promise<Array<[string, string]>> =>
  sheet()
    .locator('.turn')
    .evaluateAll((parts: Element[]) => parts.map((part): [string, string] => [[...part.classList].find((name) => name !== 'turn') ?? '', part.querySelector('.text')?.textContent ?? '']));
type Animate = (keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => Animation;
/** Holds every animation the page starts at its first frame; `letGo` lets them run to their end. */
const hold = () =>
  mozel.chrome.evaluate(() => {
    const elements = Element.prototype as unknown as { animate: Animate };
    const w = window as unknown as { __animate?: Animate };
    w.__animate ??= elements.animate;
    const animate = w.__animate;
    elements.animate = function (this: Element, ...args: Parameters<Animate>) {
      const animation = animate.apply(this, args);
      animation.pause();
      return animation;
    };
  });
const letGo = () =>
  mozel.chrome.evaluate(() => {
    const elements = Element.prototype as unknown as { animate: Animate };
    const w = window as unknown as { __animate?: Animate };
    if (w.__animate) elements.animate = w.__animate;
    for (const animation of document.getAnimations()) if (animation.playState === 'paused') animation.finish();
  });
/** Sets what is held to `ms` after its start, or (null) to its last frame. */
const seek = (ms: number | null) =>
  mozel.chrome.evaluate((time) => {
    for (const animation of document.getAnimations()) {
      if (animation.playState === 'paused') animation.currentTime = time ?? Number(animation.effect?.getComputedTiming().endTime ?? 0);
    }
  }, ms);
/** What the sheet has set going and holds (not the stylesheet's own transitions). */
const held = () => mozel.chrome.evaluate(() => document.getAnimations().filter((a) => a.playState === 'paused' && (a.effect as KeyframeEffect | null)?.target?.closest('.replybar')).length);

let agent = '';
const LAST = 'That is all of it. LAST-WORDS-OF-THE-ANSWER.';

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Reading</title><h1>A page</h1><p style="height:2000px">long</p>' });
  mozel = await launchMozel();
  await bridge('settings:set', { theme: 'light' });
  await notifications({});
  const created = (await bridge('agent:create', { presetId: 'custom', command: `node ${fixture}`, title: 'Helper' })) as { sessionId: string };
  agent = created.sessionId;
  await expect.poll(async () => (await sessions()).find((s) => s.id === agent)?.ai, { timeout: 20_000 }).toBe('fake-agent');
  await expect.poll(async () => (await sessions()).find((s) => s.id === agent)?.status, { timeout: 10_000 }).toBe('idle');
  // A page takes the stage: the AI's terminal is out of view from here on.
  await bridge('item:open-url', { input: `${server.url}/`, background: false });
  await expect(mozel.chrome.locator('.list .item.active', { hasText: 'Reading' })).toBeVisible();
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a long answer raises the strip, though its mark has scrolled off the screen; the strip quotes its last words', async () => {
  // Sixty rows under one mark: by the time it ends, the mark and the user's line are above the screen.
  await answered('long', LAST);
  await expect(strip().locator('.status')).toHaveText('replied');
  // Its words have room at the default window, between both sidebars: the field beside them gives way first (never a
  // line of 0 px beside a field of 300).
  await expect.poll(() => strip().locator('.line').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBeGreaterThanOrEqual(120);
  expect(await strip().locator('.reply').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBeGreaterThanOrEqual(170);
  // There is more to read than the row shows: an arrow says so, and where it will come from.
  const arrow = strip().locator('.unfold');
  await expect(arrow).toBeVisible();
  await expect(arrow).toHaveAttribute('aria-expanded', 'false');
  await expect(arrow).toHaveAttribute('aria-controls', 'reply-sheet');
  await expect(arrow).toHaveAttribute('title', 'Read the whole answer');
  await expect(sheet()).toBeHidden();
  // The stage follows the strip for a moment after it came: read once both have come to rest.
  await expect
    .poll(async () => {
      const row = await places();
      return [row.card.height, row.card.top - row.stage.bottom];
    })
    .toEqual([44, 6]);
});

test('a click on the words opens the sheet with the whole turn; the stage gives way, the field stays and takes the keyboard', async () => {
  const { chrome } = mozel;
  const row = await places();
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  await expect(sheet()).toBeVisible();
  await expect(strip().locator('.unfold')).toHaveAttribute('aria-expanded', 'true');
  await expect(sheet()).toHaveAttribute('role', 'region');
  await expect(sheet()).toHaveAttribute('aria-label', 'The whole answer');
  // Reading goes on with the keyboard (Escape folds, up and down read on), and a reply can be typed at once.
  await expect(strip().locator('.reply')).toBeFocused();

  // What was asked, what was done, and all that was said, in that order.
  const parts = await turn();
  expect(parts.map(([kind]) => kind)).toEqual(['you', 'did', 'said']);
  expect(parts[0]![1]).toBe('long');
  expect(parts[1]![1]).toBe('Read(notes/plan.md)\n⎿  Read 212 lines');
  const said = parts[2]![1];
  expect(said.startsWith('Here is the whole plan, in three parts.')).toBe(true);
  expect(said.endsWith(LAST)).toBe(true);
  // A paragraph the program wrapped at the edge of its terminal is one line again; a wrapped item of a list too.
  expect(said).toContain('so that it stands on several rows there and has to read as one line again.\n\n1. Read the screen from the line the user wrote down to the input area, and keep what was done apart from what was said.\n2. Join only rows that were wrapped.\n3. Keep code as it is:');
  // Code keeps its lines and its indentation; so do rows that were never wrapped.
  expect(said).toContain('function fold(rows) {\n  return rows.filter(Boolean).join(" ");\n}');
  for (const step of ['01', '24', '48']) expect(said).toContain(`\nStep ${step} of the long answer stands on a row of its own.\n`);

  // The card stands under the stage, 6 px apart, as high as the stage can spare; its field is where the row's was.
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).card.top - 6);
  const card = await places();
  expect(card.card.bottom).toBe(row.card.bottom);
  expect(card.card.height).toBeGreaterThan(300);
  expect(card.card.height).toBeLessThanOrEqual(Math.round(card.content * 0.62) + 1);
  expect(card.stage.bottom).toBe(card.card.top - 6);
  expect(card.head.top).toBeLessThan(card.card.top + 30);
  expect(card.field!.bottom).toBe(row.field!.bottom);
  expect(card.field!.left).toBeLessThan(row.field!.left - 200); // it has widened to the card's width
  expect(card.scrolls).toEqual([0, 0, 0]);
  // More than fits: it scrolls in itself, opened at the answer (what was asked and done is above, a scroll away).
  expect(card.sheet!.content).toBeGreaterThan(card.sheet!.height);
  expect(card.sheet!.at).toBeGreaterThan(0);
  expect(card.sheet!.more).toEqual(['more-above', 'more-below']);
  const answerTop = await sheet().evaluate((el) => Math.round(el.querySelector('.turn.said')!.getBoundingClientRect().top - el.getBoundingClientRect().top));
  expect(answerTop).toBeGreaterThanOrEqual(0);
  expect(answerTop).toBeLessThanOrEqual(14);
  // The text can be selected and copied.
  expect(await sheet().evaluate((el) => getComputedStyle(el).userSelect)).toBe('text');

  // Open, it is being read: the clock that sends the strip away does not run (it stays ten seconds, not a setting: more
  // than that is waited out).
  await chrome.mouse.move(600, 120);
  await chrome.waitForTimeout(11_000);
  await expect(strip()).toHaveClass(/open/);
  await expect(strip()).toHaveClass(/expanded/);
  await notifications({});
});

test('up and down read the sheet from the field and from a button; Escape folds it, and only then sends the strip away', async () => {
  const { chrome } = mozel;
  await expect(strip().locator('.reply')).toBeFocused();
  const before = (await places()).sheet!.at;
  await chrome.keyboard.press('ArrowDown');
  await chrome.keyboard.press('PageDown');
  await expect.poll(async () => (await places()).sheet!.at).toBeGreaterThan(before + 100);
  await chrome.keyboard.press('ArrowUp');
  await expect(strip().locator('.reply')).toBeFocused();
  // The same from a button of the card (Tab went there): a page back.
  const down = (await places()).sheet!.at;
  await strip().locator('.open-session').focus();
  await chrome.keyboard.press('PageUp');
  await expect.poll(async () => (await places()).sheet!.at).toBeLessThan(down - 100);
  await strip().locator('.reply').focus();
  // The first Escape folds the card: the row again, with the keyboard still in it.
  await chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect(strip()).toHaveClass(/open/);
  await expect(sheet()).toBeHidden();
  await expect(strip().locator('.reply')).toBeFocused();
  await expect.poll(async () => (await places()).card.height).toBe(44);
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).card.top - 6);
  // The second one sends the strip away; the stage has all its room back.
  await chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(chrome.locator('.content')).not.toHaveClass(/replying/);
});

test('⇧⌘J brings the strip with its sheet open and the keyboard in it, in place at once; again, and it folds', async () => {
  await hold();
  await menu('Read the Whole Answer');
  await expect(strip()).toHaveClass(/open/);
  await expect(strip()).toHaveClass(/expanded/);
  await expect(strip()).toHaveClass(/instant/);
  await expect(strip().locator('.reply')).toBeFocused();
  // From the keyboard nothing travels: no animation was started for it.
  expect(await held()).toBe(0);
  expect((await turn()).map(([kind]) => kind)).toEqual(['you', 'did', 'said']);
  await menu('Read the Whole Answer');
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect(strip()).toHaveClass(/open/);
  expect(await held()).toBe(0);
  await letGo();
});

test('from the pointer the card grows out of the row and folds back into it: every part starts and ends where the row has it', async () => {
  const { chrome } = mozel;
  const row = await places();
  expect(row.card.height).toBe(44);
  // Held at its first frame: the card has its place and its height, but shows only its last row; the words are still down there.
  await hold();
  await strip().locator('.unfold').click();
  await expect(strip()).toHaveClass(/expanded/);
  const first = await places();
  const rise = first.card.height - 44;
  expect(rise).toBeGreaterThan(250);
  expect(first.clip).toBe(`inset(${rise}px -2px -2px round 10px)`);
  expect(first.head.top).toBe(row.head.top);
  expect(first.arrow.left).toBe(row.arrow.left);
  expect(first.key.left).toBe(row.key.left);
  // The field has its place in the card already and shows what the row's field showed.
  expect(first.field!.bottom).toBe(row.field!.bottom);
  expect(first.shown).toEqual({ left: row.field!.left, right: row.field!.right });
  expect(await sheet().evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect(await held()).toBeGreaterThanOrEqual(6);
  expect(first.scrolls).toEqual([0, 0, 0]);
  // Let go: the card is whole, the words at its top, the quote of the row gone into the sheet.
  await letGo();
  await expect.poll(held).toBe(0);
  const open = await places();
  expect(open.clip).toBe('none');
  expect(open.head.top).toBe(row.head.top - rise);
  expect(open.shown).toEqual({ left: open.field!.left, right: open.field!.right });
  expect(await sheet().evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  expect(await strip().locator('.line').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await expect.poll(async () => (await places()).pane.bottom).toBe(open.card.top - 6);
  expect(open.keys).toBe('field');

  // Folding goes the same way back. Its last frame is the row: nothing jumps when the row takes over.
  await hold();
  await strip().locator('.unfold').click();
  expect(await held()).toBeGreaterThanOrEqual(6);
  await expect(strip()).toHaveClass(/expanded/); // the card's layout, until it has arrived
  await expect(strip().locator('.unfold')).toHaveAttribute('aria-expanded', 'false');
  await seek(null);
  const last = await places();
  expect(last.clip).toBe(`inset(${rise}px -2px -2px round 10px)`);
  expect([last.head.top, last.arrow.left, last.key.left]).toEqual([row.head.top, row.arrow.left, row.key.left]);
  expect(last.shown).toEqual({ left: row.field!.left, right: row.field!.right });
  expect(await sheet().evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await letGo();
  await expect(strip()).not.toHaveClass(/expanded/);
  const back = await places();
  expect([back.card.height, back.head.top, back.arrow.left, back.key.left, back.field!.left, back.field!.right, back.clip]).toEqual([44, row.head.top, row.arrow.left, row.key.left, row.field!.left, row.field!.right, 'none']);
  await expect.poll(async () => (await places()).pane.bottom).toBe(back.card.top - 6);
  // Folded with the pointer, the strip gives the keyboard back to the page.
  expect(back.keys).toBe('nowhere');

  // A reply that was begun keeps the keyboard, and its words, through the opening and the fold.
  await strip().locator('.reply').fill('half a thou');
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  await expect(strip().locator('.reply')).toBeFocused();
  await strip().locator('.unfold').click();
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect(strip().locator('.reply')).toBeFocused();
  await expect(strip().locator('.reply')).toHaveValue('half a thou');
  await strip().locator('.reply').fill('');

  // With motion turned down the click is in place at once.
  await chrome.emulateMedia({ reducedMotion: 'reduce' });
  await hold();
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  expect(await held()).toBe(0);
  expect((await places()).clip).toBe('none');
  await letGo();
  await chrome.emulateMedia({ reducedMotion: 'no-preference' });
  await chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/expanded/);
});

test('a click that comes while the card still travels turns it round where it is; a double click on the words opens it once', async () => {
  const row = await places();
  await hold();
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  // A third of the way into the opening…
  await seek(100);
  const mid = await places();
  const cut = Number(/^inset\((\S+)px/.exec(mid.clip)![1]);
  expect(cut).toBeGreaterThan(20);
  expect(mid.head.top).toBeLessThan(row.head.top - 100);
  // …the arrow is clicked again: the fold starts from this very frame, not from the open card.
  await strip().locator('.unfold').click();
  await expect(strip().locator('.unfold')).toHaveAttribute('aria-expanded', 'false');
  const turned = await places();
  expect(Number(/^inset\((\S+)px/.exec(turned.clip)![1])).toBeCloseTo(cut, 0);
  expect([turned.head.top, turned.arrow.left, turned.key.left, turned.shown.left]).toEqual([mid.head.top, mid.arrow.left, mid.key.left, mid.shown.left]);
  await letGo();
  await expect(strip()).not.toHaveClass(/expanded/);
  const back = await places();
  expect([back.card.height, back.head.top, back.arrow.left, back.clip]).toEqual([44, row.head.top, row.arrow.left, 'none']);
  await expect.poll(async () => (await places()).pane.bottom).toBe(back.card.top - 6);

  // The second click of a double click is not a change of mind: the sheet opens, and stays.
  await strip().locator('.line').dblclick();
  await expect(strip()).toHaveClass(/expanded/);
  await mozel.chrome.waitForTimeout(600);
  await expect(strip()).toHaveClass(/expanded/);
  await expect(strip().locator('.unfold')).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).card.top - 6);
});

test('a reply typed under the open sheet is sent; the strip leaves, and comes back as one row', async () => {
  const { chrome } = mozel;
  await expect(strip()).toHaveClass(/expanded/);
  await expect(strip().locator('.reply')).toBeFocused();
  await chrome.keyboard.type('thanks');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(chrome.locator('.content')).not.toHaveClass(/replying/);
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.line')).toHaveText('You said: thanks (pasted). Anything else?');
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect.poll(async () => (await places()).card.height).toBe(44);
  // A short answer opens into a short card: as high as its words, not as high as it may be.
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  expect(await turn()).toEqual([
    ['you', 'thanks'],
    ['said', 'You said: thanks (pasted). Anything else?'],
  ]);
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).card.top - 6);
  const short = await places();
  expect(short.card.height).toBeLessThan(200);
  expect(short.sheet!.more).toEqual([]);
});

test('a menu in the sheet: what it is about, its choices with all their words, and one of them taken', async () => {
  const { chrome } = mozel;
  await strip().locator('.reply').click();
  await chrome.keyboard.type('ask');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.status')).toHaveText('asks');
  await expect(strip()).not.toHaveClass(/expanded/);
  const second = strip().locator('.choices .choice').nth(1);
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  expect(await turn()).toEqual([
    ['you', 'ask'],
    ['did', 'Bash(npm test)'],
    ['asks', 'Do you want to proceed?'],
  ]);
  // The keyboard is on the sheet, not on a choice: Enter cannot take one that was not looked at.
  await expect(sheet()).toBeFocused();
  // In the card the choices stand in a column, each with all its words, the highlighted one first.
  await expect(strip().locator('.choices .choice')).toHaveText(['1. Yes', '2. No, and tell me what to do differently (esc)']);
  const boxes = await strip().locator('.choices .choice').evaluateAll((els: Element[]) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left), cut: el.scrollWidth > el.clientWidth };
    }),
  );
  expect(boxes[1]!.top).toBeGreaterThan(boxes[0]!.top);
  expect(boxes[1]!.left).toBe(boxes[0]!.left);
  expect(boxes.map((box) => box.cut)).toEqual([false, false]);
  await expect(strip().locator('.choices .choice').first()).toHaveClass(/selected/);
  // Escape folds from there, and leaves the keyboard on the highlighted choice of the row.
  await chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect(strip().locator('.choices .choice.selected')).toBeFocused();
  // Open again from the keyboard: down and up walk the column, as left and right walk the row.
  await menu('Read the Whole Answer');
  await expect(strip()).toHaveClass(/expanded/);
  await expect(strip().locator('.choices .choice.selected')).toBeFocused();
  await chrome.keyboard.press('ArrowDown');
  await expect(second).toBeFocused();
  // The second choice is taken as its number: the AI is told no, and asks what to do instead.
  await second.click();
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 15_000 });
  await expect(strip().locator('.line')).toHaveText('Declined. What should I do instead?');
  await expect(strip()).not.toHaveClass(/expanded/);
});

test('sent away while its sheet is open, the strip leaves as it is and comes back as one row', async () => {
  const { chrome } = mozel;
  await strip().locator('.line').click();
  await expect(strip()).toHaveClass(/expanded/);
  await strip().locator('.dismiss').click();
  await expect(strip()).not.toHaveClass(/open/);
  await expect(chrome.locator('.content')).not.toHaveClass(/replying/);
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).stage.bottom);
  // The session keeps its mark; ⌘J brings the strip back, folded.
  await expect(chrome.locator('.list .item', { hasText: 'Helper' }).locator('.dot.attention')).toBeVisible();
  await menu('Reply to Waiting AI');
  await expect(strip()).toHaveClass(/open/);
  await expect(strip()).not.toHaveClass(/expanded/);
  await expect(sheet()).toBeHidden();
  await expect.poll(async () => (await places()).card.height).toBe(44);
  await expect.poll(async () => (await places()).pane.bottom).toBe((await places()).card.top - 6);
});

test('the colour of what waits is Auto: the mark and the strip wear the one made from the space’s colours', async () => {
  const { chrome } = mozel;
  // The AI waits with news: its tab has the mark and the strip its dot.
  const worn = () =>
    chrome.evaluate(() => {
      const colour = (selector: string, property: 'backgroundColor' | 'color') => {
        const el = document.querySelector(selector);
        return el ? getComputedStyle(el)[property] : null;
      };
      // The tab's mark is a cross of cells: its heart wears the colour.
      return { tab: colour('.list .item .dot.attention i.core', 'backgroundColor'), strip: colour('.replybar .mark', 'backgroundColor') };
    });
  const rgb = (hex: string): string => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  await expect(chrome.locator('.list .item .dot.attention')).toHaveCount(1);
  // Amber, as the stylesheet has it. The sidebar is glass (docs/decisions/0008-one-glass.md): by
  // day it is pale and carries paper's ink, and paper's tone of amber (styles/material.css); the strip keeps the
  // chrome's (cinnamon on sand).
  expect(await worn()).toEqual({ tab: rgb('#8f5400'), strip: rgb('#b45735') });
  // The colour of what waits is Auto, made from the space's colours (not a choice): a space refuses one of its own, and
  // a scheme made from a main colour wears the one worked out from it.
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await expect(bridge('space:colours', { spaceId, attention: 'blue' })).rejects.toThrow();
  await bridge('space:colours', { spaceId, colour: '#3a7a52' });
  const forest = buildScheme('#3a7a52', 'light')!;
  await expect.poll(async () => (await worn()).tab).toBe(rgb(forest.paper!['--attention']!));
  expect((await worn()).strip).toBe(rgb(forest.chrome['--attention']!));
  // Settings › Appearance has no chips for it, nor for what cannot be undone.
  await chrome.locator('.dock button[title^="Settings"]').click();
  await chrome.locator('.settings-nav .nav-item', { hasText: 'Appearance' }).click();
  await expect(chrome.locator('.settings .accent-swatch[data-accent]').first()).toBeVisible();
  await expect(chrome.locator('.settings .accent-swatch[data-attention], .settings .accent-swatch[data-destroy]')).toHaveCount(0);
  for (const gone of [/^Notification Colour$/, /^Cannot Be Undone$/]) await expect(chrome.locator('.settings .section-head h3', { hasText: gone })).toHaveCount(0);
  // The built-in palettes again: amber, as the stylesheet has it, written nowhere.
  await bridge('space:colours', { spaceId, colour: null });
  await expect.poll(async () => await chrome.evaluate(() => document.documentElement.style.getPropertyValue('--attention'))).toBe('');
  await chrome.keyboard.press('Escape');
});
