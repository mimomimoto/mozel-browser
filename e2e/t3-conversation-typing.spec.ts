// Typing into the field of a conversation T3 Code holds. The field's own letters are clear and a layer behind it draws
// them; while a word is composed the field draws its own. What the field holds is what it shows, after a composition
// and after any change that leaves the words as long as they were; and nothing lights up while it is typed into: its
// focus is a plain ring, and a composition gives the words no glow. On a glass where 90 % of what lies behind shows
// through (so the glass lays a shade under words), by night. Text is typed as an input method types it, through the
// DevTools protocol (keys with the input method's code, 229, a composition, its commit), as e2e/ime.spec.ts does: no
// real input method is driven. The conversation is a thread of the stand-in for T3's server (e2e/fixtures/t3-fake.mjs).
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type CDPSession } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let cdp: CDPSession;
/** The layer behind the field ends with a zero-width space, so that an empty last line keeps its height there. */
const ZWSP = String.fromCharCode(0x200b);

test.describe.configure({ mode: 'serial' });

interface Snapshot {
  items: Record<string, { id: string; kind: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
/** What the field holds, and the words the layer behind it draws (which are what is seen). */
const shown = async (): Promise<{ holds: string; drawn: string }> => {
  const drawn = await conv()
    .locator('.cv-grounds')
    .evaluate((el) => el.textContent ?? '');
  return { holds: await field().inputValue(), drawn: drawn.endsWith(ZWSP) ? drawn.slice(0, -1) : drawn };
};

/** A key as the page sees it: 229 while the input method has it going down, its own code coming up. */
const key = (type: 'rawKeyDown' | 'keyUp', code: number, name: string): Promise<unknown> => cdp.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key: name });
const compose = (text: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (text: string): Promise<unknown> => cdp.send('Input.insertText', { text });
/**
 * A word as macOS's Japanese input method types it (in the order a real Mac sends): each key goes down as the
 * method's, the composition so far, the key comes up; Return commits the word.
 */
const typed = (keys: ReadonlyArray<readonly [name: string, code: number, composition: string]>, word: string): Array<() => Promise<unknown>> => [
  ...keys.flatMap(([name, code, composition]) => [() => key('rawKeyDown', 229, name), () => compose(composition), () => key('keyUp', code, name)]),
  () => key('rawKeyDown', 229, 'Enter'),
  () => commit(word),
  () => key('keyUp', 13, 'Enter'),
];

/** The mean lightness (0 to 255) of a part of the window, laid on a dark ground as the clear window shows a desktop. */
async function brightness(rect: { x: number; y: number; width: number; height: number }): Promise<number> {
  const png = (await mozel.chrome.screenshot({ clip: rect })).toString('base64');
  return mozel.chrome.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = '#11181c';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0);
    const px = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!;
    return sum / (px.length / 4);
  }, png);
}

/** The shadows of a computed `box-shadow` that lie around the box as a halo: not inset, not offset, blurred or spread. */
const halos = (shadow: string): string[] =>
  shadow === 'none'
    ? []
    : shadow
        .split(/,(?![^(]*\))/)
        .map((one) => one.trim())
        .filter((one) => {
          if (/\binset\b/.test(one)) return false;
          const [x = 0, y = 0, blur = 0, spread = 0] = [...one.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1]));
          return x === 0 && y === 0 && (blur > 0 || spread > 0);
        });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-typing-')));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 10 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  // A glass where 90 % of what lies behind shows through, Night.
  await bridge('settings:set', { theme: 'dark', material: { through: 90 } });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  // Paired (the call Settings makes; e2e/t3-link.spec.ts proves the page), T3's thread A opened: its history stands.
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind).toBe('connected');
  const a = `t3-${fake.threadIds.a}`;
  await expect.poll(() => itemOf(a)).not.toBeNull();
  await mozel.chrome.locator(`.list .item[data-id="${(await itemOf(a))!}"]`).click();
  await expect(conv().locator('.cv-turn').first().locator('.cv-foot')).toHaveClass(/completed/, { timeout: 30_000 });
  // At this glass the window is clear and the glass lays its shade under words.
  await expect.poll(() => mozel.chrome.evaluate(() => (document.documentElement.classList.contains('blur') ? document.documentElement.style.getPropertyValue('--mat-see') : 'no blur'))).toBe('0.9');
  cdp = await mozel.chrome.context().newCDPSession(mozel.chrome);
});

test.afterAll(async () => {
  await cdp?.detach().catch(() => undefined);
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('what the field holds is what it shows: な typed through an input method, not the n it began as', async () => {
  await field().click();
  await expect(field()).toBeFocused();
  const na = typed(
    [
      ['n', 78, 'ｎ'],
      ['a', 65, 'な'],
    ],
    'な',
  );
  // Step by step, as macOS sends it: the composition of a fullwidth n, then a kana as long as the n it replaces.
  for (const step of na) await step();
  await expect(field()).toHaveValue('な');
  await expect.poll(shown).toEqual({ holds: 'な', drawn: 'な' });
  // The same, every event in one burst.
  await field().fill('');
  await Promise.all(na.map((step) => step()));
  await expect(field()).toHaveValue('な');
  await expect.poll(shown).toEqual({ holds: 'な', drawn: 'な' });
  // After words already there, a word converted to one as long as it: k, a kana, then a kanji by the space key.
  await field().fill('これは');
  await field().press('End');
  for (const step of typed(
    [
      ['k', 75, 'k'],
      ['i', 73, 'き'],
      [' ', 32, '木'],
    ],
    '木',
  ))
    await step();
  await expect.poll(shown).toEqual({ holds: 'これは木', drawn: 'これは木' });
  // Without an input method: a letter typed over a selected one.
  await field().fill('cat');
  await field().evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 1));
  await mozel.chrome.keyboard.type('b');
  await expect.poll(shown).toEqual({ holds: 'bat', drawn: 'bat' });
  await field().fill('');
});

test('with the keyboard in it the field shows a plain ring: no halo of light, nothing eased in; typing animates nothing', async () => {
  const composer = conv().locator('.cv-composer');
  const ring = () =>
    composer.evaluate((el) => {
      const style = getComputedStyle(el);
      const durations = style.transitionDuration.split(', ');
      const eased = style.transitionProperty.split(', ').filter((name, i) => /box-shadow|all/.test(name) && Number.parseFloat(durations[i % durations.length] ?? '0') > 0);
      return { shadow: style.boxShadow, eased };
    });
  await field().evaluate((el) => el.blur());
  const rest = await ring();
  await field().focus();
  await expect(field()).toBeFocused();
  // Read once whatever runs on the ring has ended (a halo would ease in over 120 ms).
  await expect.poll(() => composer.evaluate((el) => el.getAnimations().length)).toBe(0);
  const focused = await ring();
  // Focus is shown, by the field's ring a step stronger…
  expect(focused.shadow).not.toBe(rest.shadow);
  // …and by nothing around the field: no ring of the accent fades in around it.
  expect(halos(focused.shadow), `a halo around the field: ${focused.shadow}`).toEqual([]);
  expect(focused.eased, 'the ring eases in').toEqual([]);
  // Typing, plain and composed, starts no transition and no animation anywhere in the conversation.
  await mozel.chrome.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __moved: string[] }).__moved = seen;
    const cv = document.querySelector('.pane.active .cv')!;
    for (const type of ['transitionrun', 'animationstart']) cv.addEventListener(type, (event) => seen.push(`${type} ${(event.target as Element).className} ${(event as TransitionEvent).propertyName ?? (event as AnimationEvent).animationName}`), true);
  });
  await mozel.chrome.keyboard.type('Hello ');
  for (const step of typed(
    [
      ['n', 78, 'ｎ'],
      ['a', 65, 'な'],
    ],
    'な',
  ))
    await step();
  await expect(field()).toHaveValue('Hello な');
  await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await mozel.chrome.evaluate(() => (window as unknown as { __moved: string[] }).__moved)).toEqual([]);
  await field().fill('');
});

test('a word being composed lights nothing up: the words keep the shade the glass gives them, dark under light letters', async () => {
  await field().fill('日本語の言葉');
  await field().press('End');
  await expect.poll(shown).toEqual({ holds: '日本語の言葉', drawn: '日本語の言葉' });
  // Where the words stand (the layer's own line of them), to be read from the screen.
  const words = await conv()
    .locator('.cv-grounds')
    .evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild!);
      const r = range.getBoundingClientRect();
      return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) };
    });
  expect(words.width).toBeGreaterThan(40);
  const shades = () =>
    field().evaluate((el) => ({
      own: getComputedStyle(el).textShadow,
      behind: getComputedStyle(el.parentElement!.querySelector('.cv-grounds')!).textShadow,
      composing: el.parentElement!.classList.contains('composing'),
    }));
  const rest = await shades();
  // At this glass the words carry a shade, dark under light letters (styles/material.css, `.blur body`).
  expect(rest.behind).toMatch(/^oklch\(0 0 0 \//);
  const before = await brightness(words);
  await compose('にほんご');
  await expect(conv().locator('.cv-field.composing')).toHaveCount(1);
  const during = await shades();
  // While a word is composed the field draws every letter itself, and the shade goes with them. Nothing is light: a shade
  // worked out from the layer's clear colour would put a white glow under every word.
  const light = [during.own, during.behind].flatMap((shadow) => [...shadow.matchAll(/oklch\(([\d.]+) /g)].map((m) => Number(m[1]))).filter((l) => l > 0.5);
  expect(light, `a light shade under the words while one is composed: ${JSON.stringify(during)}`).toEqual([]);
  expect(during.own).toBe(rest.behind);
  // On the screen: the words that were there are as light as they were.
  const meanwhile = await brightness(words);
  expect(Math.abs(meanwhile - before), `the words were ${before.toFixed(1)} light, ${meanwhile.toFixed(1)} while a word was composed`).toBeLessThan(2);
  await commit('にほんご');
  await expect(conv().locator('.cv-field.composing')).toHaveCount(0);
  await expect.poll(shown).toEqual({ holds: '日本語の言葉にほんご', drawn: '日本語の言葉にほんご' });
  await field().fill('');
});
