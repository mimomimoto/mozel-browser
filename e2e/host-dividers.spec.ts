// The right sidebar's two levels of dividers: each host begins a new paragraph (a line across the sidebar above it, its
// mark and its name), and under it each kind of thing it holds has a thin rule with a small sign, its word and a + at
// the right end: Orca's Bot teams, Bots and Agents, T3 Code's Agents. The + makes a new one (New Bot Team, New Bot, the
// desk for that host's agents); a kind folds by its sign or its word, a host folds whole, and the folds come back after
// a restart; folded, a kind says how many it holds and whether one waits, a host how many wait. Against the stand-ins
// for T3's server (e2e/fixtures/t3-fake.mjs) and Orca's runtime and bots (e2e/fixtures/orca-fake.mjs). Each test makes
// what it needs, so that each can be run alone (`-g`). Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, pressInMenu, rightSidebarOnGlass, settled, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let base = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const head = (host: string) => right().locator(`.side-rule.host-rule[data-host="${host}"]`);
const kind = (host: string, which: string) => right().locator(`.side-rule.kind-rule[data-host="${host}"][data-kind="${which}"]`);
const plus = (host: string, which: string) => kind(host, which).locator('> .kind-plus');
const sign = (host: string, which: string) => kind(host, which).locator('> .rule-sign');
const sheet = () => mozel.chrome.locator('.obt');
const desk = () => mozel.chrome.locator('.task-new');
const folds = async () => ((await bridge('settings:get')) as { shell: { projectFolds: string[] } }).shell.projectFolds;
const pointerAway = () => mozel.chrome.mouse.move(700, 400);
const launch = () => launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
const connected = () => expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((card) => card.kind === 'connected').map((card) => card.hostId).sort(), { timeout: 20_000 }).toEqual(['orca', 't3']);

/**
 * The right list top to bottom as words: a host's head (`head:<host>`), a kind's rule (`kind:<host>:<kind>`), a bot's row,
 * a team's row, a project's folder; only what is laid out.
 */
const order = () =>
  mozel.chrome.evaluate(() => {
    const out: string[] = [];
    const walk = (parent: Element): void => {
      for (const child of parent.children) {
        const el = child as HTMLElement;
        if (el.getClientRects().length === 0 && !el.classList.contains('obt-shelf-side')) continue;
        if (el.classList.contains('obt-shelf-side')) walk(el);
        else if (el.classList.contains('host-rule')) out.push(`head:${el.dataset['host']}`);
        else if (el.classList.contains('proj-rule')) out.push('head:mozel');
        else if (el.classList.contains('kind-rule')) out.push(`kind:${el.dataset['host']}:${el.dataset['kind']}`);
        else if (el.classList.contains('obt-group-row')) out.push(`team:${el.querySelector('.label')?.textContent ?? ''}`);
        else if (el.classList.contains('obt-bot')) out.push(`bot:${el.querySelector('.label')?.textContent ?? ''}`);
        else if (el.classList.contains('tab-group')) out.push(`folder:${el.dataset['host'] ?? ''}`);
        else if (el.classList.contains('item')) out.push(`row:${el.querySelector('.label')?.textContent ?? ''}`);
      }
    };
    walk(document.querySelector('.sidebar-right .list')!);
    return out;
  });

/** A bot of Orca's ("made in Orca's own window"), once. */
let botId = '';
const ensureBot = async (): Promise<void> => {
  if (!botId) botId = orca.bots.bot('Scout')?.id ?? orca.bots.make('Scout', { model: 'claude-haiku-5-5' });
  await expect(right().locator(`.item.obt-bot[data-bot="${botId}"]`)).toHaveCount(1, { timeout: 15_000 });
};
/** A team of that bot, once. */
const ensureTeam = async (): Promise<void> => {
  await ensureBot();
  if (orca.bots.groups().length === 0) await bridge('orca-bots:group-create', { name: 'Crew', botIds: [botId] });
  await expect(right().locator('.item.obt-group-row')).toHaveCount(1, { timeout: 15_000 });
};
/**
 * The folds set by presses on the signs, as a person sets them (the chrome page reads the window's folds when it is
 * made): the hosts opened first, the kinds set, then the hosts folded.
 */
const setFolds = async (wanted: readonly string[]): Promise<void> => {
  const press = async (rule: ReturnType<typeof head>, section: string, fold: boolean): Promise<void> => {
    if ((await rule.getAttribute('class'))!.split(' ').includes('folded') === fold) return;
    await rule.locator('> .rule-sign').click();
    await expect.poll(async () => (await folds()).includes(section)).toBe(fold);
  };
  for (const host of ['t3', 'orca']) await press(head(host), `host:${host}`, false);
  for (const [host, which] of [['orca', 'teams'], ['orca', 'bots'], ['orca', 'agents'], ['t3', 'agents']] as const) await press(kind(host, which), `host:${host}:${which}`, wanted.includes(`host:${host}:${which}`));
  for (const host of ['t3', 'orca']) await press(head(host), `host:${host}`, wanted.includes(`host:${host}`));
  await pointerAway();
};
/** Every fold open again, as `beforeAll` left it. */
const unfoldAll = (): Promise<void> => setFolds([]);
const shoot = async (name: string, clip = true): Promise<void> => {
  if (!SHOTS) return;
  await pointerAway();
  await settled(mozel.chrome, '.sidebar-right', 400);
  const box = (await mozel.chrome.locator('.sidebar-right').boundingBox())!;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`), ...(clip ? { clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 760) } } : {}) });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-host-dividers-')));
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 10 });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launch();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await pairT3(mozel, t3, [], { keepOwn: true });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await connected();
  await expect(right().locator('.tab-group[data-host="orca"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(right().locator('.tab-group[data-host="t3"]').first()).toBeVisible({ timeout: 15_000 });
  await settled(mozel.chrome, '.sidebar-right', 1_000);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('two levels: each host a head with its mark alone (its name for the ear and the tooltip), under it a rule per kind in the user’s order; the New bot row is gone', async () => {
  // With no bot and no team yet, their kinds keep their rules and their + only.
  await expect.poll(order).toEqual(expect.arrayContaining(['head:t3', 'kind:t3:agents', 'head:orca', 'kind:orca:teams', 'kind:orca:bots', 'kind:orca:agents']));
  const list = await order();
  const at = (one: string) => list.indexOf(one);
  expect(at('head:t3')).toBe(0);
  expect(at('kind:t3:agents')).toBe(1);
  expect(list[2]).toBe('folder:t3');
  expect(at('head:orca')).toBeGreaterThan(at('kind:t3:agents'));
  expect(list.slice(at('head:orca'), at('head:orca') + 4)).toEqual(['head:orca', 'kind:orca:teams', 'kind:orca:bots', 'kind:orca:agents']);
  expect(list[at('kind:orca:agents') + 1]).toBe('folder:orca');
  await expect(right().locator('.item.obt-new')).toHaveCount(0);
  await expect(right().getByText(/^New bot$/)).toHaveCount(0);
  // The heads carry no words, only icons: each host's name is its sign's accessible name and the head's tooltip. The
  // kinds keep their words; the + of each is there at rest, the pointer away.
  await pointerAway();
  for (const [host, name] of [['t3', 'T3 Code'], ['orca', 'Orca']] as const) {
    // (Its badge, a number, is all the text a head may hold.)
    expect(await head(host).evaluate((el) => (el as HTMLElement).innerText.replace(/\d+\+?/g, '').trim())).toBe('');
    await expect(head(host)).toHaveAttribute('title', new RegExp(`^${name}( · \\d+ waiting)?$`));
    await expect(head(host).locator('.rule-sign')).toHaveAttribute('aria-label', new RegExp(`^Fold ${name}’s projects`));
    await expect(head(host).locator('img.host-mark')).toBeVisible();
  }
  await expect(kind('orca', 'teams').locator('.kind-word')).toHaveText('Bot teams');
  await expect(kind('orca', 'bots').locator('.kind-word')).toHaveText('Bots');
  await expect(kind('orca', 'agents').locator('.kind-word')).toHaveText('Agents');
  await expect(kind('t3', 'agents').locator('.kind-word')).toHaveText('Agents');
  for (const [host, which, says] of [['orca', 'teams', 'New bot team'], ['orca', 'bots', 'New bot'], ['orca', 'agents', 'New agent or project'], ['t3', 'agents', 'New agent or project']] as const) {
    await expect(plus(host, which)).toBeVisible();
    await expect(plus(host, which)).toHaveAttribute('title', says);
    expect(await plus(host, which).evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  }
  // Two levels told apart: the head is a line across the sidebar broken by the host's mark in its middle (14 pt on its
  // plate, room above it), the kind a thin rule from the left (its 12 pt sign, its word 11.5 pt in the muted ink).
  const look = await mozel.chrome.evaluate(() => {
    const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
    const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const ink = (sel: string, value: string) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      document.querySelector(sel)!.append(probe);
      const got = getComputedStyle(probe).color;
      probe.remove();
      return got;
    };
    const head = '.sidebar-right .host-rule[data-host="orca"]';
    const kind = '.sidebar-right .kind-rule[data-kind="bots"]';
    const mark = box(`${head} img.host-mark`);
    const whole = box(head);
    const left = box(`${head} > .chapter-left`);
    const right = box(`${head} .chapter-right > .rule-line`);
    return {
      mark: [mark.width, css(`${head} img.host-mark`).boxShadow !== 'none'],
      centred: Math.abs(mark.left + mark.width / 2 - (whole.left + whole.width / 2)) <= 1.5,
      lines: [left.width > 40, right.width > 40, Math.abs(left.width - right.width) <= 1.5, css(`${head} > .chapter-left`).backgroundColor === ink(head, 'var(--border-strong)')],
      sign: box(`${kind} > .rule-sign svg`).width,
      kindFromLeft: box(`${kind} > .rule-sign`).left < mark.left - 60,
      word: [css(`${kind} .kind-word`).fontSize, css(`${kind} .kind-word`).color === ink(kind, 'var(--fg-muted)')],
      kindLine: css(`${kind} > .rule-line`).backgroundColor === ink(kind, 'var(--border)'),
      room: Math.round(whole.top - document.querySelector(head)!.previousElementSibling!.getBoundingClientRect().bottom) >= 14,
    };
  });
  expect(look).toEqual({ mark: [14, true], centred: true, lines: [true, true, true, true], sign: 12, kindFromLeft: true, word: ['11.5px', true], kindLine: true, room: true });
  await shoot('dividers-open-empty');
});

test('each + opens what it makes: Bot teams the New Bot Team sheet (with no bot, the way to New Bot), Bots the New Bot sheet', async () => {
  if (orca.bots.groups().length === 0 && !orca.bots.bot('Scout')) {
    await plus('orca', 'teams').click();
    await expect(sheet().locator('.obt-new-group .obt-where')).toHaveText(/^New Bot Team/);
    await expect(sheet().locator('.obt-to-bot')).toBeVisible();
    await shoot('dividers-new-team-no-bots', false);
    await sheet().locator('.obt-to-bot').click();
    await expect(sheet().locator('.obt-new-bot')).toBeVisible();
    await sheet().locator('.obt-new-name').fill('Scout');
    await sheet().locator('.obt-create').click();
    // (Made, its Settings page: the back link names it.)
    await expect(sheet().locator('.obt-open-chat .obt-back-name')).toHaveText('Scout', { timeout: 15_000 });
  }
  await ensureBot();
  await plus('orca', 'bots').click();
  await expect(sheet().locator('.obt-new-bot')).toBeVisible();
  await expect(sheet().locator('.obt-to-group')).toHaveText('New Bot Team instead');
  await plus('orca', 'teams').click();
  await expect(sheet().locator('.obt-new-group .obt-where')).toHaveText(/^New Bot Team/);
  await expect(sheet().locator('.obt-to-bot')).toHaveCount(0);
  if (orca.bots.groups().length === 0) {
    await sheet().locator('.obt-new-name').fill('Crew');
    await sheet().locator(`.obt-pick-face[data-bot="${orca.bots.bot('Scout')!.id}"]`).click();
    await sheet().locator('.obt-create-group').click();
    await expect(sheet().locator('.obt-title')).toHaveText('Crew', { timeout: 15_000 });
  }
  await ensureTeam();
  // The team under Bot teams, the bot under Bots, Orca's projects under Agents.
  const list = await order();
  const from = list.indexOf('head:orca');
  expect(list.slice(from, from + 6)).toEqual(['head:orca', 'kind:orca:teams', 'team:Crew', 'kind:orca:bots', 'bot:Scout', 'kind:orca:agents']);
  await mozel.chrome.keyboard.press('Escape');
  await shoot('dividers-open');
});

test('New Bot from the Bots +: the face follows the name typed, also when the sheet is drawn again after it (Orca’s choices answered late)', async () => {
  await plus('orca', 'bots').click();
  const sheet = mozel.chrome.locator('.obt-new-bot');
  await expect(sheet).toBeVisible();
  await sheet.locator('.obt-new-name').fill('Study Critic');
  // (Its letters are told apart from the bots there are: "St" beside a Scout.)
  const face = sheet.locator('.obt-new-face .obt-face');
  await expect(face).toHaveText(/^S/);
  const letters = (await face.textContent()) ?? '';
  // The sheet is drawn anew when Orca's choices are answered (on a loaded machine, after the name was typed); a press on
  // the + again while it is open does the same at once: drawn anew, the name put back into the new field.
  await sheet.locator('.obt-new-name').evaluate((el) => ((el as HTMLElement).dataset['probe'] = 'before'));
  await plus('orca', 'bots').click();
  await expect(sheet.locator('.obt-new-name[data-probe="before"]')).toHaveCount(0);
  await expect(sheet.locator('.obt-new-name')).toHaveValue('Study Critic');
  await expect(face).toHaveText(letters);
  await mozel.chrome.keyboard.press('Escape');
});

test('the + of a host’s Agents: New Agent opens the new-task desk on that host (its project lit, its agents on the chip); New Project… is beside it', async () => {
  for (const [host, name] of [['t3', 'T3 Code'], ['orca', 'Orca']] as const) {
    expect(await pressInMenu(mozel, () => plus(host, 'agents').click(), 'New Agent')).toEqual(['New Agent', 'New Project…']);
    await expect(desk()).toBeVisible();
    await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-host', host, { timeout: 10_000 });
    await expect(desk().locator('.agc-chip')).toContainText(name);
    await mozel.chrome.keyboard.press('Escape');
    await expect(desk()).toBeHidden();
  }
});

test('a kind folds by its sign and by its word, a host whole; folded, a kind says how many it holds and a dot when one waits, a host how many wait; kept across a restart', async () => {
  await ensureTeam();
  await pointerAway();
  // Folded by its sign: the bots' rows go, its count and (Scout needs the user) its dot stay on the rule.
  if (orca.bots.list().every((bot) => bot.id !== botId) || !(await right().locator(`.item.obt-bot[data-bot="${botId}"] .obt-needs`).count())) orca.bots.asks(botId, { title: 'Pick a colour', question: 'Which colour?', replies: ['Red', 'Blue'] });
  await expect(right().locator(`.item.obt-bot[data-bot="${botId}"] .obt-needs`)).toHaveText('1', { timeout: 15_000 });
  // What waits under Orca is the badge on its mark, open as well as folded.
  await expect(head('orca').locator('.host-badge')).toHaveText('1');
  await sign('orca', 'bots').click();
  await expect(right().locator('.item.obt-bot[data-bot]')).toHaveCount(0);
  await expect(kind('orca', 'bots')).toHaveClass(/\bfolded\b/);
  await expect(sign('orca', 'bots')).toHaveAttribute('aria-label', 'Unfold Orca’s bots');
  await expect(kind('orca', 'bots').locator('.kind-count')).toHaveText('1');
  await expect(kind('orca', 'bots').locator('.kind-wait')).toBeVisible();
  await expect(kind('orca', 'bots').locator('.kind-wait')).toHaveAttribute('aria-label', '1 waits for you');
  // Folded by its word: the team's row goes, its count stays, no dot (nothing of a team waits).
  await kind('orca', 'teams').locator('.kind-word').click();
  await expect(right().locator('.item.obt-group-row')).toHaveCount(0);
  await expect(kind('orca', 'teams').locator('.kind-count')).toHaveText('1');
  await expect(kind('orca', 'teams').locator('.kind-wait')).toBeHidden();
  // Orca's Agents stay open; its other kinds' rules stay.
  await expect(right().locator('.tab-group[data-host="orca"]').first()).toBeVisible();
  // T3 Code folded whole: its kind's rule and its rows go; a conversation that waits is counted on its mark's badge.
  void t3.approvalWaits(t3.threadIds.a, 'Write the file, please');
  // (The stand-in's recorded conversations ended unread: the Inbox counts them too.)
  await expect.poll(() => mozel.chrome.evaluate(() => document.querySelector('.sidebar-right .host-rule[data-host="t3"] .host-badge')?.textContent ?? ''), { timeout: 20_000 }).toMatch(/^[1-9]/);
  await head('t3').locator('.rule-sign').click();
  await expect(head('t3')).toHaveClass(/\bfolded\b/);
  await expect(kind('t3', 'agents')).toBeHidden();
  await expect(right().locator('.tab-group[data-host="t3"]')).toHaveCount(0);
  const t3Waiting = (await head('t3').locator('.host-badge').textContent()) ?? '';
  await expect(head('t3').locator('.host-badge')).toBeVisible();
  await expect(head('t3').locator('.rule-sign')).toHaveAttribute('aria-label', `Unfold T3 Code’s projects · ${t3Waiting} waiting`);
  await expect.poll(folds).toEqual(['host:t3', 'host:orca:teams', 'host:orca:bots']);
  await shoot('dividers-folded');
  // Orca folded whole keeps its badge (Scout's one item).
  await head('orca').locator('.rule-sign').click();
  await expect(head('orca').locator('.host-badge')).toHaveText('1');
  await expect(kind('orca', 'agents')).toBeHidden();
  await head('orca').locator('.rule-sign').click();
  // The kinds' folds were kept through the host's.
  await expect(kind('orca', 'bots')).toHaveClass(/\bfolded\b/);
  await expect(head('orca').locator('.host-badge')).toHaveText('1');
  // After a quit, the same.
  await mozel.close();
  mozel = await launch();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await connected();
  await expect(head('t3')).toHaveClass(/\bfolded\b/, { timeout: 15_000 });
  await expect(kind('orca', 'bots')).toHaveClass(/\bfolded\b/);
  await expect(kind('orca', 'teams')).toHaveClass(/\bfolded\b/);
  await expect(kind('orca', 'agents')).not.toHaveClass(/\bfolded\b/);
  await expect(right().locator('.item.obt-bot[data-bot]')).toHaveCount(0);
  await expect(right().locator('.tab-group[data-host="orca"]').first()).toBeVisible({ timeout: 15_000 });
  await unfoldAll();
});

test('the keyboard reaches each sign and +: Tab from a kind’s sign to its +, Enter and Space fold and unfold at once (no motion), Enter on the + opens its sheet', async () => {
  await ensureBot();
  await pointerAway();
  await sign('orca', 'bots').focus();
  await mozel.chrome.keyboard.press('Tab');
  await expect(plus('orca', 'bots')).toBeFocused();
  await mozel.chrome.keyboard.press('Shift+Tab');
  await expect(sign('orca', 'bots')).toBeFocused();
  const moving = () => mozel.chrome.evaluate(() => document.querySelector('.sidebar-right .kind-rule[data-kind="bots"]')!.getAnimations({ subtree: true }).filter((one) => one.playState === 'running').length);
  await mozel.chrome.keyboard.press('Enter');
  expect(await moving()).toBe(0);
  await expect(kind('orca', 'bots')).toHaveClass(/\bfolded\b/);
  await expect(sign('orca', 'bots')).toBeFocused();
  await mozel.chrome.keyboard.press('Space');
  expect(await moving()).toBe(0);
  await expect(kind('orca', 'bots')).not.toHaveClass(/\bfolded\b/);
  await expect(sign('orca', 'bots')).toBeFocused();
  // A host's mark the same.
  await head('orca').locator('.rule-sign').focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(head('orca')).toHaveClass(/\bfolded\b/);
  await mozel.chrome.keyboard.press('Enter');
  await expect(head('orca')).not.toHaveClass(/\bfolded\b/);
  await plus('orca', 'bots').focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(sheet().locator('.obt-new-bot')).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
  await expect.poll(folds).toEqual([]);
});

test('a host’s count at its mark’s top right: the number alone, in softly from none, still on a change, 12 and 99+, beside the mark and not over it, no motion under Reduce Motion; the Inbox tab’s count the same; pictures', async () => {
  await ensureBot();
  await unfoldAll();
  const badge = head('orca').locator('.host-badge');
  // Every Needs you of the bot answered in Orca: none waits under Orca.
  const settle = async (): Promise<void> => {
    for (const item of orca.bots.itemsOf(botId).filter((one) => one.status === 'needs_you')) orca.bots.doneInOrca(item.uid);
    await expect(badge).toBeHidden({ timeout: 15_000 });
  };
  // Each time the badge is shown or its number changes, whether it moved.
  const watch = () =>
    mozel.chrome.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.sidebar-right .host-rule[data-host="orca"] .host-badge')!;
      const seen: string[] = [];
      (window as unknown as { badgeSeen: string[] }).badgeSeen = seen;
      // Each change, with how many animations began on it: one still playing from an earlier change is not counted again
      // (a number that changes a few milliseconds after the count came in finds that entry still playing).
      const known = new Set<Animation>();
      new MutationObserver(() =>
        queueMicrotask(() => {
          const now = el.getAnimations();
          seen.push(`${el.hidden ? '-' : el.textContent} ${now.filter((one) => !known.has(one)).length}`);
          for (const one of now) known.add(one);
        }),
      ).observe(el, { attributes: true, attributeFilter: ['hidden'], childList: true, characterData: true, subtree: true });
    });
  const seen = () => mozel.chrome.evaluate(() => (window as unknown as { badgeSeen: string[] }).badgeSeen);
  await settle();
  await pointerAway();
  // A change within a second of a key press counts as the keyboard's (no motion): the test before ended on a key.
  await mozel.chrome.waitForTimeout(1_100);
  await watch();
  const ask = (n: number) => {
    for (let i = 0; i < n; i += 1) orca.bots.asks(botId, { title: `Ask ${i}`, question: 'Which?', replies: ['Yes'] });
  };
  ask(1);
  await expect(badge).toHaveText('1', { timeout: 15_000 });
  await shoot('badge-1');
  ask(11);
  await expect(badge).toHaveText('12', { timeout: 15_000 });
  await shoot('badge-12');
  // It came in with a move; a change of its number does not move it.
  expect((await seen()).find((one) => one.startsWith('1 ')), JSON.stringify(await seen())).toBe('1 1');
  expect((await seen()).filter((one) => one.startsWith('12 ')), JSON.stringify(await seen())).not.toContain('12 1');
  // The number alone: no ground, no ring, the shared count's ink.
  expect(await badge.evaluate((el) => { const css = getComputedStyle(el); return [css.backgroundColor, css.boxShadow, el.classList.contains('count-n')]; })).toEqual(['rgba(0, 0, 0, 0)', 'none', true]);
  // It stands at the mark's top right and leaves most of the mark in sight.
  const cover = await mozel.chrome.evaluate(() => {
    const mark = document.querySelector('.sidebar-right .host-rule[data-host="orca"] img.host-mark')!.getBoundingClientRect();
    const b = document.querySelector('.sidebar-right .host-rule[data-host="orca"] .host-badge')!.getBoundingClientRect();
    const w = Math.max(0, Math.min(mark.right, b.right) - Math.max(mark.left, b.left));
    const h = Math.max(0, Math.min(mark.bottom, b.bottom) - Math.max(mark.top, b.top));
    return { share: (w * h) / (mark.width * mark.height), topRight: b.left > mark.left + mark.width / 2 && b.top < mark.top };
  });
  expect(cover.topRight).toBe(true);
  expect(cover.share).toBeLessThan(0.2);
  ask(88);
  await expect(badge).toHaveText('99+', { timeout: 20_000 });
  await shoot('badge-99');
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'dark' });
  await shoot('badge-99-dark');
  // Folded, the badge stays on the mark.
  await head('orca').locator('.rule-sign').click();
  await expect(badge).toHaveText('99+');
  await shoot('badge-99-folded-dark');
  // The Inbox tab's count: the number alone too, chosen and not.
  const inboxCount = mozel.chrome.locator('.sidebar-right .rsw-count');
  await expect(inboxCount).toBeVisible();
  expect(await inboxCount.evaluate((el) => [getComputedStyle(el).backgroundColor, el.classList.contains('count-n')])).toEqual(['rgba(0, 0, 0, 0)', true]);
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: /^Inbox/ }).click();
  await shoot('inbox-chosen-dark');
  await mozel.chrome.locator('.sidebar-right').getByRole('tab', { name: 'Projects', exact: true }).click();
  await head('orca').locator('.rule-sign').click();
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  // Under Reduce Motion it comes and goes without a move.
  await settle();
  await shoot('badge-0');
  await mozel.chrome.emulateMedia({ reducedMotion: 'reduce' });
  await watch();
  ask(1);
  await expect(badge).toHaveText('1', { timeout: 15_000 });
  expect((await seen()).find((one) => one.startsWith('1 '))).toBe('1 0');
  await settle();
  await mozel.chrome.emulateMedia({ reducedMotion: 'no-preference' });
});

test('on the left, the trays stand under their hosts’ lines: the host’s mark in the middle, as on the right; a host not linked has none; folds by its mark; narrow; pictures', async () => {
  const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right) .list');
  const line = (host: string) => left().locator(`.side-rule.left-host[data-host="${host}"]`);
  // Every tray shown, the empty ones too (the "more" at the first line's end), so that each host's project has a row.
  await expect(line('t3')).toBeVisible({ timeout: 15_000 });
  await expect(line('orca')).toBeVisible();
  await expect(left().locator('.side-rule.tray-rule')).toBeHidden();
  const more = left().locator('.side-rule.left-host .ptray-more');
  if ((await more.getAttribute('aria-pressed')) !== 'true') await more.click();
  // Top to bottom: T3 Code's line, its trays, Orca's line, its trays; each mark in the middle of its line, the size of the
  // right sidebar's.
  const look = await mozel.chrome.evaluate(() => {
    const list = document.querySelector('.sidebar:not(.sidebar-right) .list')!;
    const order: string[] = [];
    for (const el of list.children) {
      if ((el as HTMLElement).getClientRects().length === 0) continue;
      if (el.classList.contains('left-host')) order.push(`line:${(el as HTMLElement).dataset['host']}`);
      else if (el.classList.contains('ptray')) order.push('tray');
    }
    const centred = [...list.querySelectorAll<HTMLElement>('.side-rule.left-host:not([hidden])')].map((rule) => {
      const mark = rule.querySelector(':scope > .rule-sign')!.getBoundingClientRect();
      const whole = rule.getBoundingClientRect();
      return Math.abs(mark.left + mark.width / 2 - (whole.left + whole.width / 2)) <= 1.5;
    });
    const mark = list.querySelector('.side-rule.left-host[data-host="orca"] img.host-mark')!.getBoundingClientRect().width;
    const right = document.querySelector('.sidebar-right .host-rule[data-host="orca"] img.host-mark')!.getBoundingClientRect().width;
    return { order: order.join(' '), centred, sizes: [mark, right] };
  });
  expect(look.order).toMatch(/^line:t3( tray)+ line:orca( tray)+/);
  expect(look.centred.every(Boolean)).toBe(true);
  expect(look.sizes).toEqual([14, 14]);
  await expect(line('t3')).toHaveAttribute('title', 'T3 Code');
  await expect(line('orca').locator('.rule-sign')).toHaveAttribute('aria-label', /^Fold Orca’s trays/);
  // Folded by its mark, for the space: Orca's trays go, T3 Code's stay.
  await line('orca').locator('.rule-sign').click();
  await expect(line('orca')).toHaveClass(/\bfolded\b/);
  expect(await mozel.chrome.evaluate(() => [...document.querySelectorAll('.sidebar:not(.sidebar-right) .list > *')].map((el) => (el.classList.contains('left-host') ? `line:${(el as HTMLElement).dataset['host']}` : el.classList.contains('ptray') ? 'tray' : '')).filter(Boolean).join(' '))).toMatch(/^line:t3( tray)+ line:orca$/);
  await line('orca').locator('.rule-sign').click();
  await expect(line('orca')).not.toHaveClass(/\bfolded\b/);
  // The narrowest left sidebar: the lines on both sides of the mark keep some length.
  await mozel.chrome.evaluate(() => document.documentElement.style.setProperty('--sidebar-w', '220px'));
  await settled(mozel.chrome, '.sidebar:not(.sidebar-right)', 400);
  const ends = await mozel.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sidebar:not(.sidebar-right) .side-rule.left-host:not([hidden])')].map((rule) => [rule.querySelector(':scope > .chapter-left')!.getBoundingClientRect().width, rule.querySelector(':scope > .chapter-right')!.getBoundingClientRect().width]));
  for (const [l, r] of ends) expect(Math.min(l!, r!)).toBeGreaterThanOrEqual(10);
  if (SHOTS) {
    for (const scheme of ['light', 'dark'] as const) {
      await mozel.chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await pointerAway();
      await settled(mozel.chrome, '.sidebar', 400);
      const box = (await mozel.chrome.locator('.sidebar:not(.sidebar-right)').boundingBox())!;
      await mozel.chrome.screenshot({ path: path.join(SHOTS, `left-lines-narrow-${scheme}.png`), clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 700) } });
    }
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
    await bridge('settings:set', { theme: 'system' });
  }
  await mozel.chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-w'));
  // T3 Code turned off: its line goes with it (a host that is not linked shows nothing), and its folder is one no linked
  // host knows. No line stands for "no host" on either side: on the left its tray goes under the trays' own rule; on the
  // right it is not listed.
  const noHost = async (): Promise<void> => {
    await expect(mozel.chrome.locator('.sidebar .side-rule.chapter:not(.host-rule):not([data-host="t3"]):not([data-host="orca"]):not([hidden])')).toHaveCount(0);
    await expect(mozel.chrome.locator('.sidebar-right .side-rule.proj-rule')).toBeHidden();
  };
  // With only T3's conversations in it, its folder is shown nowhere while T3 is off, not even as an empty folder or a
  // tray; T3 back on, it is the right's again.
  await bridge('hosts:enable', { hostId: 't3', on: false });
  await expect(line('t3')).toBeHidden({ timeout: 15_000 });
  await expect(line('orca')).toBeVisible();
  await expect(mozel.chrome.locator('.sidebar .name', { hasText: /^proj$/ })).toHaveCount(0);
  await expect(mozel.chrome.locator('.sidebar:not(.sidebar-right) .tab-group .drop-slot, .sidebar:not(.sidebar-right) .tab-group.empty:not(.ptray)')).toHaveCount(0);
  await bridge('hosts:enable', { hostId: 't3', on: true });
  await connected();
  await expect(line('t3')).toBeVisible({ timeout: 15_000 });
  await expect(mozel.chrome.locator('.sidebar-right .tab-group-head .name', { hasText: /^proj$/ })).toBeVisible({ timeout: 15_000 });
  // A page kept in T3's project's tray (as Open in Mozel from its conversation keeps one): T3's tray holds it.
  const pageId = ((await bridge('item:create', { kind: 'web', url: 'about:blank' })) as { itemId: string }).itemId;
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await bridge('tray:add', { itemId: pageId, root: '/tmp/t3-fixture/proj', spaceId });
  await expect(left().locator(`.ptray .item[data-id="${pageId}"]`)).toHaveCount(1, { timeout: 10_000 });
  await bridge('hosts:enable', { hostId: 't3', on: false });
  await expect(line('t3')).toBeHidden({ timeout: 15_000 });
  await expect(line('orca')).toBeVisible();
  // Every tray shown: T3's project stands once on the left (one place per thing), as its folder in the tabs, which holds
  // what its tray held; no tray row for it, and with no other tray of no host's, no trays' rule either.
  await expect(left().locator('.side-rule.tray-rule')).toBeHidden();
  expect(await mozel.chrome.evaluate(() => [...document.querySelectorAll('.sidebar:not(.sidebar-right) .list > *')].filter((el) => (el as HTMLElement).getClientRects().length > 0).map((el) => (el.classList.contains('left-host') ? `line:${(el as HTMLElement).dataset['host']}` : el.classList.contains('tray-rule') ? 'trays' : el.classList.contains('ptray') ? `tray:${el.querySelector('.name')?.textContent ?? ''}` : '')).filter(Boolean).join(' '))).toBe('line:orca tray:orca-project');
  expect(await mozel.chrome.evaluate(() => [...document.querySelectorAll('.sidebar:not(.sidebar-right) .name')].filter((el) => (el as HTMLElement).getClientRects().length > 0 && el.textContent === 'proj').length)).toBe(1);
  // On the right, a folder no linked host knows is not listed at all; it is the left's, an ordinary folder: Dissolve and
  // Close on its head, no Archive (its conversations, T3's, are not drawn there).
  const projFolder = (side: string) => mozel.chrome.locator(`${side} .tab-group:not(.ptray)`, { has: mozel.chrome.locator('.tab-group-head .name', { hasText: /^proj$/ }) });
  await expect(projFolder('.sidebar-right')).toHaveCount(0);
  await expect(projFolder('.sidebar:not(.sidebar-right)')).toBeVisible();
  // What its tray held stands in that folder, one place: no tray row.
  await expect(projFolder('.sidebar:not(.sidebar-right)').locator(`.item[data-id="${pageId}"]`)).toBeVisible();
  await expect(left().locator('.ptray', { has: mozel.chrome.locator('.name', { hasText: /^proj$/ }) })).toHaveCount(0);
  await projFolder('.sidebar:not(.sidebar-right)').locator('.tab-group-head').hover();
  await expect(projFolder('.sidebar:not(.sidebar-right)').locator('.proj-archive')).toHaveCount(0);
  await expect(projFolder('.sidebar:not(.sidebar-right)').locator('.tab-group-head .actions button[title="Close the folder and its tabs"]')).toHaveCount(1);
  await pointerAway();
  await noHost();
  if (SHOTS) {
    // The window with T3 Code off: its folder on the left, the right holding Orca's alone.
    for (const scheme of ['light', 'dark'] as const) {
      await mozel.chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await settled(mozel.chrome, '.sidebar', 500);
      await mozel.chrome.screenshot({ path: path.join(SHOTS, `hostless-left-${scheme}.png`) });
    }
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
    await bridge('settings:set', { theme: 'system' });
  }
  // Only the trays that hold something: still no line for "no host", no trays' rule.
  await more.click();
  await expect(left().locator('.side-rule.tray-rule')).toBeHidden();
  await noHost();
  await bridge('hosts:enable', { hostId: 't3', on: true });
  await connected();
  await expect(line('t3')).toBeVisible({ timeout: 15_000 });
  // T3 back on: its folder goes back to the right, under T3 Code, and leaves the left; the page is in its tray again.
  await expect(projFolder('.sidebar-right')).toBeVisible({ timeout: 15_000 });
  await expect(projFolder('.sidebar:not(.sidebar-right)')).toHaveCount(0);
  await expect(left().locator(`.ptray .item[data-id="${pageId}"]`)).toHaveCount(1);
  await bridge('item:close', { itemId: pageId });
  await noHost();
});

test('at the narrowest sidebar no word or count of a head or a kind is cut, folded or not; pictures wide and narrow', async () => {
  await ensureTeam();
  for (const [width, name] of [[220, 'narrow'], [420, 'wide']] as const) {
    await mozel.chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', `${w}px`), width);
    for (const folded of [false, true]) {
      await setFolds(folded ? ['host:t3', 'host:orca:teams', 'host:orca:bots'] : []);
      await settled(mozel.chrome, '.sidebar-right', 500);
      const cut = await mozel.chrome.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.sidebar-right .side-rule:is(.chapter, .kind-rule) :is(.kind-word, .kind-count, .host-badge)')]
          .filter((el) => el.getClientRects().length > 0)
          .filter((el) => el.scrollWidth > el.clientWidth + 0.5 || el.getBoundingClientRect().right > el.closest('.sidebar-right')!.getBoundingClientRect().right - 2)
          .map((el) => el.textContent),
      );
      expect(cut, `${width} pt, ${folded ? 'folded' : 'open'}`).toEqual([]);
      await shoot(`dividers-${name}-${folded ? 'folded' : 'open'}-light`);
      await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
      await bridge('settings:set', { theme: 'dark' });
      await settled(mozel.chrome, '.sidebar-right', 500);
      await shoot(`dividers-${name}-${folded ? 'folded' : 'open'}-dark`);
      await mozel.chrome.emulateMedia({ colorScheme: 'light' });
      await bridge('settings:set', { theme: 'system' });
    }
  }
  await mozel.chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
  await unfoldAll();
});

test('the kinds’ words and the hosts’ badges hold the floor on the glass, in both appearances, every colour and share, narrow and wide, folded with their counts', async () => {
  test.setTimeout(240_000);
  await ensureTeam();
  if ((await head('orca').locator('.host-badge').count()) === 0 || (await head('orca').locator('.host-badge').isHidden())) orca.bots.asks(botId, { title: 'Read me', question: 'Which?', replies: ['Yes'] });
  await expect(head('orca').locator('.host-badge')).toBeVisible({ timeout: 15_000 });
  await setFolds(['host:orca:teams']);
  await expect(kind('orca', 'teams').locator('.kind-count')).toBeVisible({ timeout: 15_000 });
  await pointerAway();
  // With the Inbox tab's count: every count of the right sidebar's top and heads.
  const read = await rightSidebarOnGlass(mozel.chrome, '.sidebar-right :is(.side-rule.chapter, .side-rule.kind-rule, .rsw)', '.sidebar-right .kind-word');
  for (const [where, one] of Object.entries(read)) {
    expect(one.lines, `${where}: lines read`).toBeGreaterThanOrEqual(5);
    expect(one.low, `${where}: ${one.which}`).toBeGreaterThanOrEqual(4.5);
  }
  if (SHOTS) {
    // Two more materials in pictures: the whole glass and the least of it, teal, by night.
    const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
    await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
    await bridge('settings:set', { theme: 'dark' });
    await bridge('space:colours', { spaceId, colour: '#237a7a' });
    for (const through of [100, 10]) {
      await bridge('settings:set', { material: { through } });
      await shoot(`dividers-teal-${through}-dark`);
    }
    await bridge('settings:set', { theme: 'system', material: { through: 60 } });
    await bridge('space:colours', { spaceId, colour: null });
    await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  }
  await unfoldAll();
});
