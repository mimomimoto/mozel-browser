// The settings store (src/main/settings.ts): defaults, what a file from before means, what is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SETTINGS_VERSION, SettingsStore } from '../src/main/settings.ts';
import { DEFAULT_MATERIAL } from '../src/shared/material.ts';

const fileIn = async (): Promise<string> => path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-settings-')), 'settings.json');

test('suggestions while typing are not a setting (always asked for): a file\'s value is not read or kept', async () => {
  const file = await fileIn();
  // As older Mozels wrote it, with the switch off, and with no version.
  await writeFile(file, JSON.stringify({ theme: 'dark', searchSuggestions: false, blockTrackers: false, autoPip: false }));
  const store = new SettingsStore(file);
  await store.load();
  assert.equal('searchSuggestions' in store.get(), false);
  // Everything else in the file is still the user's.
  assert.deepEqual([store.get().theme, store.get().blockTrackers, store.get().autoPip], ['dark', false, false]);
  // The file is rewritten in the new form by the next change, without the old switch.
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as { version: number; theme: string };
  assert.deepEqual([saved.version, saved.theme, 'searchSuggestions' in saved], [SETTINGS_VERSION, 'light', false]);
});

test('a file from when Mozel linked with Paseo loads: its switch is not read or kept, the hosts that are stay', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, theme: 'dark', t3: true, paseo: true, orca: true, shell: { projectFolds: ['host:paseo', 'host:orca', 'bookmarks'] } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.equal('paseo' in store.get(), false);
  assert.deepEqual([store.get().theme, store.get().t3, store.get().orca], ['dark', true, true]);
  // A folded section of Paseo's is no section any more: the rest are kept.
  assert.deepEqual(store.get().shell.projectFolds, ['host:orca', 'bookmarks']);
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual([saved['theme'], saved['t3'], saved['orca'], 'paseo' in saved], ['light', true, true, false]);
});

test('a file from before the one glass: its kind, light and Window blur are dropped, and its share, on another scale then, becomes the default', async () => {
  const file = await fileIn();
  // As older Mozels wrote it: version 2, with the default of then (18 %) whether or not anyone chose it.
  await writeFile(file, JSON.stringify({ version: 2, searchSuggestions: true, windowBlur: true, material: { kind: 'frost', through: 18, light: true } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().material, DEFAULT_MATERIAL);
  assert.equal('windowBlur' in store.get(), false);
  // A value chosen with a material of then was on that material's scale: it becomes the default too.
  await writeFile(file, JSON.stringify({ version: 5, material: { kind: 'liquid', through: 30, light: false } }));
  const before = new SettingsStore(file);
  await before.load();
  assert.deepEqual(before.get().material, DEFAULT_MATERIAL);
  // One chosen on the glass's own scale (a file without a kind) is kept.
  await writeFile(file, JSON.stringify({ version: 5, material: { through: 30 } }));
  const chosen = new SettingsStore(file);
  await chosen.load();
  assert.deepEqual(chosen.get().material, { through: 30 });
  // Written in the new form, 18 is a choice like any other, and the whole of it can be chosen now (80 was the most).
  await chosen.update({ material: { through: 18 } });
  const saved = JSON.parse(await readFile(file, 'utf8')) as { version: number; material: unknown };
  assert.equal(saved.version, SETTINGS_VERSION);
  assert.deepEqual(saved.material, { through: 18 });
  const again = new SettingsStore(file);
  await again.load();
  assert.equal(again.get().material.through, 18);
  await again.update({ material: { through: 100 } });
  assert.equal(again.get().material.through, 100);
});

test('a file from before the zoom steps (form 5): its default zoom and every site zoom off the steps are dropped; a step stays', async () => {
  const file = await fileIn();
  // An older file: a default of 50 % and sites zoomed by the old half-level presses from there.
  await writeFile(file, JSON.stringify({ version: 5, defaultZoom: 50, siteZoom: { 'a.example': 104, 'b.example': 95, 'c.example': 66, 'd.example': 110, 'e.example': 67, 'f.example': 50, 'g.example': 100, 'h.example': '110' } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().siteZoom, { 'd.example': 110, 'e.example': 67, 'f.example': 50 });
  assert.equal('defaultZoom' in store.get(), false);
  // A site without a zoom of its own is at 100 %, whatever the file's default said.
  assert.equal(store.zoomFor('a.example'), 100);
  assert.equal(store.zoomFor('nowhere.example'), 100);
  assert.equal(store.zoomFor('d.example'), 110);
  // Written in the new form, without the default and the dropped sites; 100 % forgets a site.
  await store.setSiteZoom('e.example', 100);
  const saved = JSON.parse(await readFile(file, 'utf8')) as { version: number; siteZoom: Record<string, number> } & Record<string, unknown>;
  assert.equal(saved.version, SETTINGS_VERSION);
  assert.equal('defaultZoom' in saved, false);
  assert.deepEqual(saved.siteZoom, { 'd.example': 110, 'f.example': 50 });
  // In the new form the steps are what is stored, and a file is read as it is.
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, siteZoom: { 'd.example': 110, 'x.example': 125 } }));
  const again = new SettingsStore(file);
  await again.load();
  assert.deepEqual(again.get().siteZoom, { 'd.example': 110, 'x.example': 125 });
});

test('passkeys and the browser\'s own sign-in are no settings: a file that said yes is not read, and they are not written back', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: 5, securityKeys: true, browserSignIn: true, theme: 'dark' }));
  const store = new SettingsStore(file);
  await store.load();
  assert.equal('securityKeys' in store.get(), false);
  assert.equal('browserSignIn' in store.get(), false);
  assert.equal(store.get().theme, 'dark');
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.equal('securityKeys' in saved, false);
  assert.equal('browserSignIn' in saved, false);
});

test('the engine’s own settings that left Settings › Agents and › Automation are not read, and not written back; what stays is kept', async () => {
  // After a quit, If Mozel closes and Agents may ask for tasks served Mozel's own engine only. The worktrees' two rows
  // went from the page, but old tasks still read their values: those are kept as they were.
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: 5, theme: 'dark', agentsGoOn: true, agentsKeep: true, agentTasks: true, door: true, worktreeDir: '/tmp/wt', clearSettledAfterDays: 7, agentsAwake: false, lightModel: false, savedPrompts: [{ name: 'review', text: 'Review it.' }] }));
  const store = new SettingsStore(file);
  await store.load();
  const got = store.get() as unknown as Record<string, unknown>;
  for (const key of ['agentsGoOn', 'agentsKeep', 'agentTasks']) assert.equal(key in got, false, key);
  assert.equal(store.get().door, true);
  assert.equal(store.get().worktreeDir, '/tmp/wt');
  assert.equal(store.get().clearSettledAfterDays, 7);
  assert.equal(store.get().agentsAwake, false);
  assert.equal(store.get().lightModel, false);
  assert.equal('savedPrompts' in got, false, 'saved prompts left Settings: the file’s are not read');
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  for (const key of ['agentsGoOn', 'agentsKeep', 'agentTasks', 'savedPrompts']) assert.equal(key in saved, false, key);
  assert.equal(saved['theme'], 'light');
});

test('the keys the user gave to commands are kept, and read from the file as data', async () => {
  const file = await fileIn();
  const store = new SettingsStore(file, 'darwin');
  await store.load();
  assert.deepEqual(store.get().shortcuts, {}, 'nothing chosen: every command has the keys it came with');
  const next = await store.update({
    shortcuts: [
      { id: 'history', keys: ['Command+E'] },
      { id: 'next-tab', keys: [] },
      { id: 'new-tab', keys: ['CommandOrControl+T'] }, // the key it came with: no choice at all
      { id: 'reload', keys: ['Command+Q', 'R'] }, // the system's own, and a letter alone
      { id: 'no-such-command', keys: ['Command+U'] },
    ],
  });
  assert.deepEqual(next.shortcuts, { history: ['Command+E'], 'next-tab': [], reload: [] });
  const again = new SettingsStore(file, 'darwin');
  await again.load();
  assert.deepEqual(again.get().shortcuts, { history: ['Command+E'], 'next-tab': [], reload: [] });
  // What get() hands out is a copy.
  again.get().shortcuts['history']!.push('Command+U');
  assert.deepEqual(again.get().shortcuts['history'], ['Command+E']);
  // A file written by hand, or damaged: what holds is kept, the rest is dropped.
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, shortcuts: { history: ['Command+E', 7, 'Hyper+E'], bookmarks: 'Command+B', '__proto__': ['Command+U'] } }));
  const read = new SettingsStore(file, 'darwin');
  await read.load();
  assert.deepEqual(read.get().shortcuts, { history: ['Command+E'] });
  for (const junk of ['[]', '"x"', '{"shortcuts": null}', '{"shortcuts": [1, 2]}']) {
    await writeFile(file, junk);
    const other = new SettingsStore(file, 'darwin');
    await other.load();
    assert.deepEqual(other.get().shortcuts, {});
  }
});

test('presets are not a setting: a file’s own are not read, the three Mozel names stay, and none is written back', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, agentPresets: [
    { id: 'shell', name: 'Shell', kind: 'shell', command: '/bin/not-the-shell', args: [] },
    { id: 'opus', name: 'Claude Opus', kind: 'agent', command: 'claude', args: ['--model', 'opus'], use: 'Reads a change' },
  ] }));
  const store = new SettingsStore(file);
  await store.load();
  assert.equal('agentPresets' in store.get(), false);
  assert.deepEqual(store.presets().map(({ id, kind, command }) => [id, kind, command]), [['shell', 'shell', ''], ['claude', 'agent', 'claude'], ['codex', 'agent', 'codex']]);
  // A copy each time: changing one changes nothing of Mozel's.
  store.presets()[0]!.command = 'x';
  assert.equal(store.presets()[0]!.command, '');
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.equal('agentPresets' in saved, false);
});

test('the door: its own switch opens it; Mozel’s tools open it with them; a file from before with the tools on reads as open', async () => {
  // Before form 7 the tools opened the door whatever its own switch said: such a file reads as the door open.
  const before = await fileIn();
  await writeFile(before, JSON.stringify({ version: 6, door: false, t3Browser: true }));
  const old = new SettingsStore(before);
  await old.load();
  assert.deepEqual([old.get().door, old.get().t3Browser], [true, true]);
  // From form 7, the switch says it alone: the tools on with the door closed stay so.
  const now = await fileIn();
  await writeFile(now, JSON.stringify({ version: SETTINGS_VERSION, door: false, t3Browser: true }));
  const store = new SettingsStore(now);
  await store.load();
  assert.deepEqual([store.get().door, store.get().t3Browser], [false, true]);
  // Closed by default; turning the tools on opens it; closing it leaves the tools as they were set.
  const fresh = new SettingsStore(await fileIn());
  await fresh.load();
  assert.deepEqual([fresh.get().door, fresh.get().t3Browser], [false, false]);
  assert.deepEqual([(await fresh.update({ t3Browser: true })).door, fresh.get().t3Browser], [true, true]);
  assert.deepEqual([(await fresh.update({ door: false })).door, fresh.get().t3Browser], [false, true]);
  assert.deepEqual([(await fresh.update({ t3Browser: false })).door, fresh.get().t3Browser], [false, false]);
});

/** What a settings file of form 5 held of the settings since removed: none of it is the user's value now. */
const REMOVED = {
  attention: 'red',
  agentWork: 'hidden',
  agentFollowUp: 'steer',
  guideWords: 'Short tours',
  agentsGentle: false,
  conversationText: 'largest',
  conversationWidth: 'full',
  agentAnnounce: 'all',
  settleAfterDays: 3,
  branchPrefix: 'agent',
  worktreeSubmodules: false,
  clearByProject: [{ root: '/work/atlas', days: -1 }],
  sleepAfterMinutes: 0,
  autoStart: { perProject: 5, overall: 9 },
  notifications: { agentDone: false, bell: false, dockBadge: false, replyBar: false, replySeconds: 0, agentAsks: true, agentFailed: true, sound: 'Ping' },
  terminal: { fontFamily: 'Menlo, Monaco, monospace', fontSize: 14, lineHeight: 1.6, cursorStyle: 'block', cursorBlink: false, scrollback: 100, palette: 'mono', copyOnSelect: true, persistSessions: true },
  editor: { fontSize: 18, wordWrap: true, tabSize: 8, lineNumbers: false, autosave: true, palette: 'standard' },
} as const;

test('the settings that were removed are not read from a file, and not written back', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: 5, theme: 'dark', ...REMOVED }));
  const store = new SettingsStore(file);
  await store.load();
  const got = store.get() as unknown as Record<string, unknown>;
  for (const key of ['attention', 'agentWork', 'agentFollowUp', 'guideWords', 'agentsGentle', 'conversationText', 'conversationWidth', 'agentAnnounce', 'settleAfterDays', 'branchPrefix', 'worktreeSubmodules', 'clearByProject', 'sleepAfterMinutes', 'searchEngines', 'defaultZoom', 'themes', 'securityKeys', 'browserSignIn']) assert.equal(key in got, false, key);
  // What stays of a record that kept some of its parts: the parts that are still settings.
  assert.deepEqual(store.get().notifications, { agentDone: false, replyBar: false, agentAsks: true, agentFailed: true, sound: 'Ping' });
  assert.deepEqual(store.get().terminal, { fontFamily: 'Menlo, Monaco, monospace', fontSize: 14, palette: 'mono', persistSessions: true, startIn: 'home' });
  // The editor is gone: nothing of its record is read.
  assert.equal('editor' in store.get(), false);
  assert.equal(store.get().theme, 'dark');
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  for (const key of ['attention', 'agentWork', 'settleAfterDays', 'branchPrefix', 'clearByProject', 'sleepAfterMinutes']) assert.equal(key in saved, false, key);
  assert.deepEqual(saved['terminal'], { fontFamily: 'Menlo, Monaco, monospace', fontSize: 14, palette: 'mono', persistSessions: true, startIn: 'home' });
});

test('a file written while Settings › Automation was a page loads; its auto budget is not read, and the rest stands', async () => {
  // As an older Mozel wrote it: the budget of the projects on auto beside the door, the browser tools, a project's
  // scripts and variables, which all stay.
  const file = await fileIn();
  const ownScripts = [{ id: 'own-1', root: '/work/atlas', name: 'Clean', command: 'npm run clean', also: null }, { id: 'own-2', root: '/work/atlas', name: 'Dev', command: 'npm run dev', also: 'preview' }];
  const projectEnv = [{ root: '/work/atlas', env: ['API_URL=http://127.0.0.1:4000', 'TOKEN=op://Work/Atlas/token'] }];
  await writeFile(file, JSON.stringify({ version: 5, theme: 'light', autoStart: { overall: 7 }, door: true, t3Browser: true, ownScripts, projectEnv }));
  const store = new SettingsStore(file);
  await store.load();
  const got = store.get();
  assert.equal('autoStart' in got, false);
  assert.deepEqual([got.theme, got.door, got.t3Browser], ['light', true, true]);
  assert.deepEqual(got.ownScripts, ownScripts);
  assert.deepEqual(got.projectEnv, projectEnv);
  // A save writes what is kept, and leaves the budget out.
  await store.update({ theme: 'dark' });
  const written = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.equal('autoStart' in written, false);
  assert.equal(written['theme'], 'dark');
  assert.deepEqual(written['ownScripts'], ownScripts);
});

test('the light model\'s helpers are one switch: on as it comes, off where a file of before had any of the three off', async () => {
  const file = await fileIn();
  const fresh = new SettingsStore(file);
  await fresh.load();
  assert.equal(fresh.get().lightModel, true);
  for (const [old, on] of [[{ agentSuggest: true, scoreNotes: true, nameTasks: true }, true], [{}, true], [{ scoreNotes: false }, false], [{ agentSuggest: false, scoreNotes: true, nameTasks: true }, false], [{ nameTasks: false }, false], [{ lightModel: false }, false], [{ lightModel: false, t3: true }, false]] as const) {
    await writeFile(file, JSON.stringify({ version: 5, ...old }));
    const store = new SettingsStore(file);
    await store.load();
    assert.equal(store.get().lightModel, on, JSON.stringify(old));
    assert.equal('nameTasks' in store.get(), false);
  }
  // Once written, the one switch is what is read; the three are gone from the file.
  await writeFile(file, JSON.stringify({ version: 5, nameTasks: false }));
  const store = new SettingsStore(file);
  await store.load();
  await store.update({ lightModel: true });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual([saved['lightModel'], 'nameTasks' in saved, 'scoreNotes' in saved, 'agentSuggest' in saved], [true, false, false, false]);
  const again = new SettingsStore(file);
  await again.load();
  assert.equal(again.get().lightModel, true);
});

test('saved themes are no longer offered, and are written back as the file had them', async () => {
  const file = await fileIn();
  const themes = [{ name: 'Dusk', colour: '#2e4a6b', accent: 'violet', attention: 'amber', destroy: null, through: 70 }, 'not a theme'];
  await writeFile(file, JSON.stringify({ version: 5, themes }));
  const store = new SettingsStore(file);
  await store.load();
  assert.equal('themes' in store.get(), false);
  await store.update({ theme: 'dark' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(saved['themes'], themes);
});

test('Keep sessions is on by default, and on for a file of an older form; one turned off since stays off', async () => {
  // A new profile.
  const fresh = new SettingsStore(await fileIn());
  await fresh.load();
  assert.equal(fresh.get().terminal.persistSessions, true);
  // A file of form 7 holds the whole terminal record with the old default, touched or not: read as on.
  const old = await fileIn();
  const terminal = { fontFamily: 'Menlo', fontSize: 13, palette: 'muted', persistSessions: false, startIn: 'project' };
  await writeFile(old, JSON.stringify({ version: 7, theme: 'dark', terminal }));
  const store = new SettingsStore(old);
  await store.load();
  assert.deepEqual(store.get().terminal, { ...terminal, persistSessions: true });
  // A file with no form at all, and one without a terminal record.
  for (const raw of [{ terminal }, { version: 6, theme: 'light' }]) {
    const file = await fileIn();
    await writeFile(file, JSON.stringify(raw));
    const one = new SettingsStore(file);
    await one.load();
    assert.equal(one.get().terminal.persistSessions, true, JSON.stringify(raw));
  }
  // Turned off now: written in the new form, and read back off.
  await store.update({ terminal: { ...store.get().terminal, persistSessions: false } });
  const saved = JSON.parse(await readFile(old, 'utf8')) as { version: number; terminal: { persistSessions: boolean } };
  assert.deepEqual([saved.version, saved.terminal.persistSessions], [SETTINGS_VERSION, false]);
  const again = new SettingsStore(old);
  await again.load();
  assert.equal(again.get().terminal.persistSessions, false);
});

test('updates: on by default; a file on the alpha channel keeps its address until the updater forgets it; a page sets the switch alone', async () => {
  const alpha = 'https://downloads.mozel.dev/mac/alpha/0123456789abcdef0123456789abcdef/feed.json';
  const fresh = new SettingsStore(await fileIn());
  await fresh.load();
  assert.deepEqual(fresh.get().updates, { auto: true, alphaUntilStable: null });
  // A file from when there were channels, on alpha with checks off.
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, updates: { auto: false, channel: 'alpha', feedUrl: alpha } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().updates, { auto: false, alphaUntilStable: alpha });
  // The switch is changed without touching the kept address.
  await store.update({ updates: { auto: true } });
  assert.deepEqual(store.get().updates, { auto: true, alphaUntilStable: alpha });
  assert.deepEqual((JSON.parse(await readFile(file, 'utf8')) as { updates: unknown }).updates, { auto: true, alphaUntilStable: alpha });
  await store.forgetAlphaFeed();
  assert.deepEqual((JSON.parse(await readFile(file, 'utf8')) as { updates: unknown }).updates, { auto: true, alphaUntilStable: null });
  // A file of an older form held the switch off whether or not anyone touched it: read with it on, the address kept.
  const older = await fileIn();
  await writeFile(older, JSON.stringify({ version: 8, updates: { auto: false, channel: 'alpha', feedUrl: alpha } }));
  const fromOlder = new SettingsStore(older);
  await fromOlder.load();
  assert.deepEqual(fromOlder.get().updates, { auto: true, alphaUntilStable: alpha });
  // A file on the stable channel with an address left in it, or one with a plain-http alpha address, keeps none.
  for (const updates of [{ auto: true, channel: 'stable', feedUrl: alpha }, { auto: true, channel: 'alpha', feedUrl: 'http://downloads.mozel.dev/mac/alpha/x/feed.json' }]) {
    const other = await fileIn();
    await writeFile(other, JSON.stringify({ version: SETTINGS_VERSION, updates }));
    const loaded = new SettingsStore(other);
    await loaded.load();
    assert.deepEqual(loaded.get().updates, { auto: true, alphaUntilStable: null });
  }
});
