// Settings read as one page, at the widest and the narrowest width it is shown at: every label on one line, a group's
// line short, one size for every hint; a switch or a stepper keeps its words beside it; a choice of a few words is as
// wide as its words; no page but Shortcuts names a key; in a narrow window a host's scope keeps its grant on its line
// and a saved password's words never run under its buttons; forgetting a host stands on its link's row, apart from opening it; a select
// shows the keyboard's ring; and every word reads at 4.5 : 1 or more, by night and by day, on the glass as the user may
// set it. Both hosts are paired with their stand-ins, so that Agents shows every row it can.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MAX, THROUGH_MIN } from '../src/shared/material.ts';
import { launchMozel, menuCommand, pairT3, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
const SECTIONS = ['General', 'Appearance', 'Agents', 'Notifications', 'Terminal', 'Privacy', 'Passwords', 'Extensions', 'Shortcuts', 'About'];
/** The window at 1440 pt, and at its narrowest (1000 pt: the page 440 pt between both sidebars). */
const WIDTHS = [
  ['wide', 1440],
  ['narrow', 1000],
] as const;

test.describe.configure({ mode: 'serial' });

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const setWindow = async (width: number): Promise<void> => {
  await mozel.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setSize(w, 900), width);
  await expect.poll(() => mozel.chrome.evaluate(() => Math.round(window.innerWidth))).toBe(width);
};
/** Settings at a page, its top in view. */
const open = async (section: string): Promise<void> => {
  const { chrome } = mozel;
  if (!(await chrome.locator('.settings-nav').isVisible())) await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item').filter({ hasText: new RegExp(`^${section}$`) }).click();
  await expect(chrome.locator('.settings-body .stp-title')).toHaveText(section);
  await chrome.locator('.panel.settings').evaluate((el) => (el.scrollTop = 0));
};
const close = async (): Promise<void> => {
  await mozel.chrome.keyboard.press('Escape');
  await expect(mozel.chrome.locator('.settings-nav')).toBeHidden();
};

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-settings-readable-')));
  const repo = path.join(base, 'atlas');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  t3.addProjectElsewhere({ title: 'atlas', root: repo });
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
  await pairT3(mozel, t3, [repo]);
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((one) => one.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  // The rows that lists draw: the door and Mozel's tools for agents, a saved password whose name is long enough to need
  // its room.
  await bridge('settings:set', { door: true, t3Browser: true });
  await expect.poll(async () => ((await bridge('door:state')) as { open: boolean }).open).toBe(true);
  await bridge('pw:save', { host: 'accounts.example.com', username: 'octocat.with.a.long.name@example.com', password: 'correct horse battery' });
  // The pointer out of the way: a row under it would be drawn in its hover state.
  await mozel.chrome.mouse.move(2, 450);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('every label stands on one line, a group’s line is at most two lines wide open, and every hint has one size', async () => {
  test.setTimeout(180_000);
  const { chrome } = mozel;
  const found: string[] = [];
  for (const [name, width] of WIDTHS) {
    await setWindow(width);
    for (const section of SECTIONS) {
      await open(section);
      const page = await chrome.evaluate(() => {
        const body = document.querySelector('.settings-body')!;
        const lines = (el: Element): number => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
        const shown = (el: Element): boolean => (el as HTMLElement).checkVisibility();
        return {
          labels: [...body.querySelectorAll('.setting-row > .label')].filter((label) => shown(label) && (label.textContent ?? '') !== '').map((label) => ({ text: label.textContent ?? '', lines: lines(label) })),
          subs: [...body.querySelectorAll('.section-head > .sub')].filter(shown).map((sub) => ({ text: (sub.textContent ?? '').slice(0, 40), lines: lines(sub) })),
          hints: [...body.querySelectorAll('.hint')].filter((hint) => shown(hint) && !hint.closest('.option')).map((hint) => ({ text: (hint.textContent ?? '').slice(0, 40), size: getComputedStyle(hint).fontSize, lines: lines(hint) })),
        };
      });
      for (const label of page.labels) if (label.lines !== 1) found.push(`${name} ${section}: the label “${label.text}” takes ${label.lines} lines`);
      for (const hint of page.hints) if (hint.size !== '12px') found.push(`${name} ${section}: “${hint.text}” is ${hint.size}`);
      if (name === 'wide') {
        for (const sub of page.subs) if (sub.lines > 2) found.push(`${section}: the group line “${sub.text}…” takes ${sub.lines} lines`);
        for (const hint of page.hints) if (hint.lines > 3) found.push(`${section}: the hint “${hint.text}…” takes ${hint.lines} lines`);
      }
    }
  }
  await close();
  await setWindow(1440);
  expect(found).toEqual([]);
});

test('a switch or a stepper keeps its words beside it, at 1440 and at the narrowest width', async () => {
  test.setTimeout(120_000);
  const { chrome } = mozel;
  const found: string[] = [];
  let seen = 0;
  for (const [name, width] of WIDTHS) {
    await setWindow(width);
    for (const section of SECTIONS) {
      await open(section);
      const pairs = await chrome.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.settings-body .row-inline > :is(.toggle, .toggle-row, .stepper) + .hint')]
          .filter((hint) => hint.checkVisibility())
          .map((hint) => {
            const control = hint.previousElementSibling!.getBoundingClientRect();
            const words = hint.getBoundingClientRect();
            return { text: (hint.textContent ?? '').slice(0, 40), beside: words.left >= control.right - 1 && words.top < control.bottom };
          }),
      );
      seen += pairs.length;
      for (const pair of pairs) if (!pair.beside) found.push(`${name} ${section}: “${pair.text}” stands under its control`);
    }
  }
  await close();
  await setWindow(1440);
  // Picture in picture, the hosts' links, the light model, the browser tools, the reply strip, tmux, the trackers,
  // daily updates, updates by themselves (a switch with its own words), the glass and the scale: in both widths.
  expect(seen).toBeGreaterThan(20);
  expect(found).toEqual([]);
});

test('a choice of a few words is as wide as its words, never a bar across the column', async () => {
  const { chrome } = mozel;
  const found: string[] = [];
  let seen = 0;
  for (const section of SECTIONS) {
    await open(section);
    const choices = await chrome.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.settings-body .segmented')]
        .filter((choice) => choice.checkVisibility())
        .map((choice) => {
          const parts = [...choice.children].map((one) => one.getBoundingClientRect());
          const words = Math.max(...parts.map((one) => one.right)) - Math.min(...parts.map((one) => one.left));
          return { text: (choice.textContent ?? '').slice(0, 30), spare: Math.round(choice.getBoundingClientRect().width - words) };
        }),
    );
    seen += choices.length;
    // Its own padding and border (2 + 1 on each side) are all the room it has beside its words.
    for (const choice of choices) if (choice.spare > 8) found.push(`${section}: “${choice.text}” is ${choice.spare} px wider than its words`);
  }
  await close();
  // Eight since Updates lost its channel.
  expect(seen).toBeGreaterThan(7);
  expect(found).toEqual([]);
});

test('no page but Shortcuts names a key: keys live in Shortcuts, and To send’s two choices are the keys themselves', async () => {
  const { chrome } = mozel;
  const found: string[] = [];
  for (const section of SECTIONS.filter((one) => one !== 'Shortcuts')) {
    await open(section);
    const named = await chrome.evaluate(() => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.querySelector('.settings-body')!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        if (/[⌘⌃⌥]/.test(text) && !node.parentElement?.closest('.seg')) out.push(text.trim().slice(0, 60));
      }
      return out;
    });
    for (const text of named) found.push(`${section}: ${text}`);
  }
  await close();
  expect(found).toEqual([]);
});

test('in the narrowest window a host’s scope keeps its grant on its own line, and a saved password’s words never run under its buttons', async () => {
  const { chrome } = mozel;
  await setWindow(1000);
  await open('Agents');
  const scopes = await chrome.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.settings-body .st-host-scope')].map((scope) => {
      const name = scope.querySelector('.st-host-scope-name')!.getBoundingClientRect();
      const grant = scope.querySelector('.st-host-grant')!.getBoundingClientRect();
      return { scope: scope.dataset['scope'], level: Math.abs(grant.top - name.top) <= 4, right: grant.left > name.right };
    }),
  );
  expect(scopes.length).toBeGreaterThan(3);
  expect(scopes.filter((one) => !one.level || !one.right)).toEqual([]);
  await open('Passwords');
  await expect(chrome.locator('.pw-row')).toHaveCount(1);
  // The words as they are drawn (a line that runs out of its box is drawn past it), against each button.
  const overlap = await chrome.evaluate(() => {
    const row = document.querySelector('.pw-row')!;
    const range = document.createRange();
    range.selectNodeContents(row.querySelector('.decisions')!);
    const lines = [...range.getClientRects()].filter((one) => one.width > 1);
    const buttons = [...row.lastElementChild!.querySelectorAll('button')].map((one) => one.getBoundingClientRect());
    return lines.flatMap((line) => buttons.filter((button) => !(line.right <= button.left || line.left >= button.right || line.bottom <= button.top || line.top >= button.bottom)).map((button) => `${Math.round(line.left)}–${Math.round(line.right)} over ${Math.round(button.left)}–${Math.round(button.right)}`));
  });
  expect(overlap).toEqual([]);
  await close();
  await setWindow(1440);
});

test('forgetting a host stands apart from opening it, and a select shows the keyboard’s ring', async () => {
  const { chrome } = mozel;
  await open('Agents');
  // Forget stands on the link's own row, Open on the row of the host's own settings.
  const rows = await chrome.evaluate(() => [document.querySelector('.st-t3-forget'), document.querySelector('.st-t3-open')].map((el) => el?.closest('.setting-row')?.querySelector(':scope > .label')?.textContent ?? null));
  expect(rows).toEqual(['Through T3 Code', 'Their settings']);
  await open('Notifications');
  // The keyboard comes to the sound's select from the switch before it.
  await chrome.locator('.notify-events .toggle').last().focus();
  await chrome.keyboard.press('Tab');
  const select = chrome.locator('.notify-sound-pick');
  await expect(select).toBeFocused();
  const ring = await select.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement('i');
    probe.style.color = 'var(--accent-ring)';
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { style: style.outlineStyle, width: style.outlineWidth, accent: style.outlineColor === accent };
  });
  expect(ring).toEqual({ style: 'solid', width: '2px', accent: true });
  await close();
});

test('every word of every page reads at 4.5 : 1 or more, by night and by day, on the glass as it may be set', async () => {
  test.setTimeout(600_000);
  const { chrome } = mozel;
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  // The share Mozel starts with in its own colours; the whole share in the strongest dye; the least over a bare white
  // and black desktop in a pale one.
  const looks = [
    ['own', null, DEFAULT_MATERIAL.through, null],
    ['teal', '#237a7a', THROUGH_MAX, null],
    ['blossom', '#f6dbe1', THROUGH_MIN, ['#ffffff', '#000000']],
  ] as const;
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const [look, colour, through, grounds] of looks) {
      await bridge('space:colours', { spaceId, colour });
      await bridge('settings:set', { material: { through } });
      await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
      for (const section of SECTIONS) {
        await open(section);
        const scroller = chrome.locator('.panel.settings');
        const total = await scroller.evaluate((el) => el.scrollHeight);
        const view = await scroller.evaluate((el) => el.clientHeight);
        const key = `${scheme} ${look} ${section}`;
        for (let top = 0; ; top += view - 40) {
          await scroller.evaluate((el, at) => (el.scrollTop = at), top);
          // The glass and the words settle (a colour eases for a moment after a change).
          let before = '';
          await expect
            .poll(
              async () => {
                const now = await chrome.evaluate(() => `${getComputedStyle(document.querySelector('.panel-layer')!).backgroundColor} ${getComputedStyle(document.querySelector('.settings-body .stp-says')!).color}`);
                const same = now === before;
                before = now;
                return same;
              },
              { intervals: [300] },
            )
            .toBe(true);
          const read = await wordsOnGlass(chrome, '.panel.settings', grounds ?? BEHIND_GROUNDS[scheme]);
          const had = lowest[key];
          lowest[key] = had && had.low <= read.low ? { ...had, lines: had.lines + read.lines } : { ...read, lines: (had?.lines ?? 0) + read.lines };
          if (top + view >= total) break;
        }
      }
    }
  }
  await close();
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system', material: { through: DEFAULT_MATERIAL.through } });
  await bridge('space:colours', { spaceId, colour: null });
  console.log(`lowest ${Math.min(...Object.values(lowest).map((one) => one.low)).toFixed(2)}; weakest: ${Object.values(lowest).reduce((a, b) => (b.low < a.low ? b : a)).which}`);
  const under = Object.entries(lowest).filter(([, one]) => one.low < 4.5).map(([name, one]) => `${name}: ${one.low.toFixed(2)} (${one.which})`);
  expect(under).toEqual([]);
  // Words were read on every page in every case.
  expect(Object.keys(lowest)).toHaveLength(SECTIONS.length * looks.length * 2);
  for (const [name, one] of Object.entries(lowest)) expect(one.lines, name).toBeGreaterThan(10);
});
