// A project's skills and MCP servers on its Agent setup page: one of yours copied into the project's own files, shown
// as the exact change first, written on Apply, undone from the line that says so; a server's secret stays in your
// settings, the project's file reads it from the environment; a server taken out of every provider that has it. Against
// the stand-in for T3's server (e2e/fixtures/t3-fake.mjs), with a home of the test's own (MOZEL_KIT_HOME): the user's
// settings are never read. Pictures go into MOZEL_SHOTS when it is set.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, pairT3, settled, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let base = '';
let atlas = '';
let home = '';
const SECRET = 'fixture-7f3a';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = { spaces: Array<{ groups: Array<{ id: string; root: string | null }> }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const setup = () => mozel.chrome.locator('.pane.active .pj-settings');
const section = (name: 'Skills' | 'MCP servers' | 'Scripts' | 'Variables') => setup().locator(`.skm-section[aria-label="${name}"]`);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await settled(mozel.chrome, '.pane.active .pj-settings');
  await setup().locator('.skm').screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-skills-mcp-')));
  atlas = path.join(base, 'atlas');
  home = path.join(base, 'home');
  mkdirSync(atlas);
  mkdirSync(path.join(home, '.claude', 'skills', 'review', 'ref'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Reviews a diff before it is pushed\n---\nRead the diff.\n');
  writeFileSync(path.join(home, '.claude', 'skills', 'review', 'ref', 'checklist.md'), '- tests\n');
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.invalid' }, mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: SECRET } } } }));
  mkdirSync(path.join(home, '.codex'));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_KIT_HOME: home } });
  await pairT3(mozel, fake, [atlas]);
  const groupId = ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).find((group) => group.root === atlas)!.id;
  // The page the project row's ⚙ opens (its Settings).
  await bridge('project:page', { groupId, page: 'settings' });
  await expect(setup().locator('.pj-title')).toHaveText('Settings', { timeout: 20_000 });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a skill of yours is copied in only on Apply, into the folders its agents read, and Undo takes it back', async () => {
  const skills = section('Skills');
  await expect(skills.locator('.skm-quiet')).toHaveText('None in this project yet.');
  await skills.locator('.skm-add').click();
  await skills.locator('.skm-pick button.skm-row', { hasText: /^review/ }).click();
  const card = skills.locator('.skm-card');
  await expect(card.locator('.skm-card-title')).toHaveText('Add review');
  // Claude Code and Codex have settings in this home: both folders are chosen, nothing is written yet.
  await expect(card.locator('.skm-folder')).toHaveText(['.claude/skills/review · 2 files copied in', '.agents/skills/review · 2 files copied in']);
  expect(existsSync(path.join(atlas, '.claude', 'skills'))).toBe(false);
  await shoot('skill-card');
  // One folder only: the plan follows the choice.
  await card.locator('.skm-to', { hasText: /^Codex, Gemini, OpenCode$/ }).locator('input').uncheck();
  await expect(card.locator('.skm-folder')).toHaveText(['.claude/skills/review · 2 files copied in']);
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(setup().locator('.skm-done')).toBeFocused();
  await expect(setup().locator('.skm-done')).toContainText('Add the skill review: written.');
  expect(readFileSync(path.join(atlas, '.claude', 'skills', 'review', 'ref', 'checklist.md'), 'utf8')).toBe('- tests\n');
  expect(existsSync(path.join(atlas, '.agents'))).toBe(false);
  await expect(skills.locator('.skm-rows .pj-row-title')).toHaveText(['review']);
  await expect(skills.locator('.skm-rows .skm-sub')).toHaveText(['.claude/skills · Claude Code, OpenCode']);
  await setup().locator('.skm-done').getByRole('button', { name: 'Undo' }).click();
  await expect(skills.locator('.skm-quiet')).toHaveText('None in this project yet.');
  expect(existsSync(path.join(atlas, '.claude', 'skills', 'review'))).toBe(false);
});

test('a server of yours goes into each provider’s own file with its secret left out, and is taken out of all of them', async () => {
  const mcp = section('MCP servers');
  await mcp.locator('.skm-add').click();
  await mcp.locator('.skm-pick button.skm-row', { hasText: /^docs/ }).click();
  const card = mcp.locator('.skm-card');
  await expect(card.locator('.skm-file figcaption')).toHaveText(['.mcp.jsonnew file', '.codex/config.tomlnew file']);
  await expect(card.locator('.skm-note')).toContainText('DOCS_TOKEN');
  await expect(card.locator('.skm-diff').first()).toContainText('"DOCS_TOKEN": "${DOCS_TOKEN}"');
  await expect(card).not.toContainText(SECRET);
  await shoot('mcp-card');
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(setup().locator('.skm-done')).toBeFocused();
  const claude = readFileSync(path.join(atlas, '.mcp.json'), 'utf8');
  const codex = readFileSync(path.join(atlas, '.codex', 'config.toml'), 'utf8');
  expect(claude).not.toContain(SECRET);
  expect(codex).not.toContain(SECRET);
  expect(codex).toContain('env_vars = ["DOCS_TOKEN"]');
  await expect(mcp.locator('.skm-rows .skm-sub')).toHaveText(['npx · Claude Code, Codex']);
  await shoot('mcp-listed');
  // Taken out: one press, from every provider that has it, shown first.
  await mcp.locator('.skm-rows .skm-link', { hasText: 'Take out' }).click();
  await expect(mcp.locator('.skm-card .skm-file figcaption')).toHaveText(['.mcp.json', '.codex/config.toml']);
  await mcp.locator('.skm-card').getByRole('button', { name: 'Apply' }).click();
  await expect(mcp.locator('.skm-quiet')).toHaveText('None in this project yet.');
  expect(JSON.parse(readFileSync(path.join(atlas, '.mcp.json'), 'utf8'))).toEqual({ mcpServers: {} });
  expect(readFileSync(path.join(atlas, '.codex', 'config.toml'), 'utf8')).not.toContain('docs');
});

test('its words hold the floor on the glass in both appearances, with a row listed and your skills open', async () => {
  const { chrome } = mozel;
  const mcp = section('MCP servers');
  await mcp.locator('.skm-add').click();
  await mcp.locator('.skm-pick button.skm-row', { hasText: /^docs/ }).click();
  await mcp.locator('.skm-card').getByRole('button', { name: 'Apply' }).click();
  await expect(mcp.locator('.skm-rows .pj-row-title')).toHaveText(['docs']);
  await section('Skills').locator('.skm-add').click();
  await expect(section('Skills').locator('.skm-pick button.skm-row')).toHaveCount(1);
  await chrome.mouse.move(2, 2);
  const lowest: Record<string, WordsOnGlass> = {};
  for (const scheme of ['light', 'dark'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    await expect.poll(() => chrome.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === 'running').length), { timeout: 15_000 }).toBe(0);
    await chrome.waitForTimeout(300);
    await shoot(`listed-${scheme}`);
    if (SHOTS) await setup().screenshot({ path: path.join(SHOTS, `page-${scheme}.png`) });
    lowest[scheme] = await wordsOnGlass(chrome, '.pane.active .pjs', BEHIND_GROUNDS[scheme]);
  }
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(5);
});

test('a server of yours the project holds is not offered again: known by its command or address under any name, and given only to the providers that lack it', async () => {
  // Yours: docs (a command) and lookup (an address). The project's: docs under another name for Claude Code only, and
  // another server that happens to be called lookup. Codex's file is there and holds nothing.
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: SECRET } }, lookup: { type: 'http', url: 'https://lookup.example.invalid/mcp' } } }));
  writeFileSync(path.join(atlas, '.mcp.json'), JSON.stringify({ mcpServers: { documents: { command: 'npx', args: ['-y', 'docs-mcp'] }, lookup: { type: 'http', url: 'https://other.example.invalid/mcp' } } }, null, 2));
  mkdirSync(path.join(atlas, '.codex'), { recursive: true });
  writeFileSync(path.join(atlas, '.codex', 'config.toml'), '');
  const groupId = ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).find((group) => group.root === atlas)!.id;
  const shown = async (): Promise<void> => {
    // Away to the overview and back, each page waited for: the files are read again when Settings is shown.
    await bridge('project:page', { groupId, page: 'home' });
    await expect(mozel.chrome.locator('.pane.active .pj-home')).toBeVisible();
    await bridge('project:page', { groupId, page: 'settings' });
    await expect(setup().locator('.pj-title')).toHaveText('Settings');
    await expect(section('MCP servers').locator('.skm-rows .pj-row-title')).toHaveText(['documents', 'lookup'], { timeout: 20_000 });
  };
  await shown();
  const mcp = section('MCP servers');
  await mcp.locator('.skm-add').click();
  const rows = mcp.locator('.skm-pick button.skm-row');
  // docs is in the project for Claude Code (as "documents"): offered for Codex only. lookup is another server than the
  // project's lookup: offered as it is.
  await expect(rows.locator('.pj-row-title')).toHaveText(['docs', 'lookup']);
  await expect(rows.locator('.skm-sub')).toHaveText(['In the project for Claude Code · not for Codex', 'https://lookup.example.invalid/mcp · ~/.claude.json']);
  await expect(rows.first()).toBeEnabled();
  await shoot('mcp-picker-part');
  await rows.first().click();
  const card = mcp.locator('.skm-card');
  await expect(card.locator('.skm-to', { hasText: /^Claude Code$/ }).locator('input')).not.toBeChecked();
  await expect(card.locator('.skm-to', { hasText: /^Codex$/ }).locator('input')).toBeChecked();
  await expect(card.locator('.skm-file figcaption')).toHaveText(['.codex/config.toml']);
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(setup().locator('.skm-done')).toBeFocused();
  expect(readFileSync(path.join(atlas, '.codex', 'config.toml'), 'utf8')).toContain('[mcp_servers.docs]');
  // Added again from the list: docs is said to be there, cannot be pressed, and stands after what can be added.
  await mcp.locator('.skm-add').click();
  await expect(rows.locator('.pj-row-title')).toHaveText(['lookup', 'docs']);
  await expect(rows.nth(1).locator('.skm-sub')).toHaveText('In the project');
  await expect(rows.nth(1)).toBeDisabled();
  await expect(rows.nth(1)).toHaveAttribute('title', 'docs is in the project already');
  await expect(rows.first()).toBeEnabled();
  await expect(rows.first()).toBeFocused();
  await shoot('mcp-picker-in');
  await mcp.locator('.skm-pick .skm-link', { hasText: 'Cancel' }).click();
});

test('the project’s row offers New, Settings and Archive only; Settings opens the page with skills, MCP servers, scripts and variables', async () => {
  const { chrome } = mozel;
  // Somewhere else first, so that the press is what brings the page.
  await bridge('item:open-url', { input: 'about:blank', background: false });
  const head = chrome.locator('.sidebar-right .tab-group-head', { hasText: 'atlas' }).first();
  await head.hover();
  const signs = await head.locator('button:visible').evaluateAll((els) => els.map((el) => (el as HTMLElement).className.split(' ').find((one: string) => /^(new-task|proj-settings|proj-archive|shelf|proj-home|auto-toggle|auto-mark)$/.test(one)) ?? '').filter(Boolean));
  expect(signs).toEqual(['new-task', 'proj-settings', 'proj-archive']);
  await head.locator('.proj-settings').click();
  await expect(setup().locator('.pj-title')).toHaveText('Settings');
  // (A project's scripts and variables live on this page.)
  await expect(setup().locator('.toggle[aria-label="Auto"]')).toHaveCount(0);
  await expect(section('Skills')).toBeVisible();
  await expect(section('MCP servers')).toBeVisible();
  await expect(section('Scripts')).toBeVisible();
  await expect(section('Variables')).toBeVisible();
  if (SHOTS) await setup().screenshot({ path: path.join(SHOTS, 'settings-page.png') });
});

test('a project’s Settings is a page of its own in Settings’ rows: this project, who runs its agents (T3 Code a project here; Orca, not linked, not named), what they are given, its scripts and variables; the overview has a door to it and no settings at its foot', async () => {
  const { chrome } = mozel;
  const groupId = ((await bridge('state:get')) as Snap).spaces.flatMap((space) => space.groups).find((group) => group.root === atlas)!.id;
  await bridge('project:page', { groupId, page: 'settings' });
  await expect(setup().locator('.pj-title')).toHaveText('Settings');
  await expect(setup().locator('.pjs-section-head > h2')).toHaveText(['This project', 'Agents here', 'What its agents are given', 'Scripts and variables']);
  // Each row as Settings draws one: a label of 130 pt, the control beside it.
  const rows = setup().locator('.pjs-row');
  // Who runs its agents: the host whose project it is, alone (Orca, not linked, has no row on a page of T3 Code's).
  await expect(rows.locator('.pjs-label')).toHaveText(['Icon', 'Folder', 'T3 Code', 'Agent and model']);
  expect(await rows.first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ')[0])).toBe('130px');
  await expect(setup().locator('.pjs-state[data-host="t3"]')).toHaveText('A project here');
  await expect(setup().locator('.pjs-state[data-host="orca"]')).toHaveCount(0);
  // The overview: a door to Settings, and no settings at its foot.
  await bridge('project:page', { groupId, page: 'home' });
  const home = chrome.locator('.pane.active .pj-home');
  await expect(home.locator('.pj-door', { hasText: /^Settings$/ })).toBeVisible();
  await expect(home.locator('.skm, .pjo, .pjs')).toHaveCount(0);
  await home.locator('.pj-door', { hasText: /^Settings$/ }).click();
  await expect(setup().locator('.pjs')).toBeVisible();
});
