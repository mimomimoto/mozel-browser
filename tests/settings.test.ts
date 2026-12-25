// The settings store (src/main/settings.ts): defaults, what is read from a file, what is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SETTINGS_VERSION, SettingsStore } from '../src/main/settings.ts';
import { DEFAULT_NOTIFICATIONS, DEFAULT_TERMINAL_SETTINGS, invokeSchemas } from '../src/shared/ipc.ts';
import { DEFAULT_MATERIAL } from '../src/shared/material.ts';

const fileIn = async (): Promise<string> => path.join(await mkdtemp(path.join(os.tmpdir(), 'mozel-settings-')), 'settings.json');

test('a key that is no setting is not read from a file, and stays there as it was; the rest of the file is the user’s', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ theme: 'dark', searchSuggestions: false, securityKeys: true, agentPresets: [{ id: 'shell', name: 'Shell', kind: 'shell', command: '/bin/not-the-shell', args: [] }], blockTrackers: false, autoPip: false }));
  const store = new SettingsStore(file);
  await store.load();
  for (const key of ['searchSuggestions', 'securityKeys', 'agentPresets']) assert.equal(key in store.get(), false, key);
  assert.deepEqual([store.get().theme, store.get().blockTrackers, store.get().autoPip], ['dark', false, false]);
  await store.update({ theme: 'light' });
  const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual([saved['version'], saved['theme']], [SETTINGS_VERSION, 'light']);
  assert.deepEqual([saved['searchSuggestions'], saved['securityKeys'], (saved['agentPresets'] as unknown[]).length], [false, true, 1]);
});

test('a folded section of a host Mozel does not link to is dropped; the others stay, and so do the hosts’ switches', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, t3: true, orca: true, shell: { projectFolds: ['host:another', 'host:orca', 'bookmarks'] } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual([store.get().t3, store.get().orca], [true, true]);
  assert.deepEqual(store.get().shell.projectFolds, ['host:orca', 'bookmarks']);
});

test('the glass: a share is kept as chosen, one out of its range is brought into it', async () => {
  const file = await fileIn();
  const read = async (material: unknown) => {
    await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, material }));
    const store = new SettingsStore(file);
    await store.load();
    return store;
  };
  assert.deepEqual((await read({ through: 30 })).get().material, { through: 30 });
  assert.deepEqual((await read({ through: 400 })).get().material, { through: 100 });
  const odd = await read('clear');
  assert.deepEqual(odd.get().material, DEFAULT_MATERIAL);
  await odd.update({ material: { through: 100 } });
  assert.deepEqual((JSON.parse(await readFile(file, 'utf8')) as { material: unknown }).material, { through: 100 });
});

test('a site’s zoom is kept by its host: 100 % forgets it, and what is no zoom in a file is dropped', async () => {
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, siteZoom: { 'd.example': 110, 'e.example': 67, 'g.example': 100, 'h.example': '110', 'i.example': 9000 } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().siteZoom, { 'd.example': 110, 'e.example': 67 });
  assert.deepEqual([store.zoomFor('nowhere.example'), store.zoomFor('d.example')], [100, 110]);
  await store.setSiteZoom('e.example', 100);
  const saved = JSON.parse(await readFile(file, 'utf8')) as { siteZoom: Record<string, number> };
  assert.deepEqual(saved.siteZoom, { 'd.example': 110 });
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

test('the three presets are Mozel’s own, a copy each time', async () => {
  const store = new SettingsStore(await fileIn());
  await store.load();
  assert.deepEqual(store.presets().map(({ id, kind, command }) => [id, kind, command]), [['shell', 'shell', ''], ['claude', 'agent', 'claude'], ['codex', 'agent', 'codex']]);
  store.presets()[0]!.command = 'x';
  assert.equal(store.presets()[0]!.command, '');
});

test('agents may use Mozel only where the file says so: off as it comes, on where both of its former switches were on', async () => {
  const read = async (raw: Record<string, unknown>): Promise<SettingsStore> => {
    const file = await fileIn();
    await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, ...raw }));
    const store = new SettingsStore(file);
    await store.load();
    return store;
  };
  assert.equal((await read({})).get().agentTools, false);
  assert.equal((await read({ agentTools: 'yes' })).get().agentTools, false);
  for (const [door, t3Browser] of [[true, false], [false, true], [false, false]]) assert.equal((await read({ door, t3Browser })).get().agentTools, false);
  const store = await read({ door: true, t3Browser: true, dictation: 'whisper', agentsAwake: false, ownKey: 1 });
  assert.equal(store.get().agentTools, true);
  // Off again, it stays off: what the file said before is not written back.
  await store.update({ agentTools: false });
  const written = JSON.parse(await readFile((store as unknown as { file: string }).file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(['agentTools', 'door', 't3Browser', 'dictation', 'agentsAwake', 'ownKey'].map((key) => written[key]), [false, undefined, undefined, undefined, undefined, 1]);
});

test('a project’s scripts and variables are kept as the file has them', async () => {
  const file = await fileIn();
  const ownScripts = [{ id: 'own-1', root: '/work/atlas', name: 'Clean', command: 'npm run clean' }, { id: 'own-2', root: '/work/atlas', name: 'Dev', command: 'npm run dev' }];
  const projectEnv = [{ root: '/work/atlas', env: ['API_URL=http://127.0.0.1:4000', 'TOKEN=op://Work/Atlas/token'] }];
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, theme: 'light', agentTools: true, ownScripts, projectEnv }));
  const store = new SettingsStore(file);
  await store.load();
  const got = store.get();
  assert.deepEqual([got.theme, got.agentTools], ['light', true]);
  assert.deepEqual(got.ownScripts, ownScripts);
  assert.deepEqual(got.projectEnv, projectEnv);
  await store.update({ theme: 'dark' });
  const written = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  assert.equal(written['theme'], 'dark');
  assert.deepEqual(written['ownScripts'], ownScripts);
});

test('the helpers’ switch is on as it comes, and off where the file says so', async () => {
  const file = await fileIn();
  const fresh = new SettingsStore(file);
  await fresh.load();
  assert.equal(fresh.get().lightModel, true);
  await fresh.update({ lightModel: false });
  const again = new SettingsStore(file);
  await again.load();
  assert.equal(again.get().lightModel, false);
});

test('Keep sessions is on by default, and off where the user turned it off', async () => {
  const file = await fileIn();
  const fresh = new SettingsStore(file);
  await fresh.load();
  assert.equal(fresh.get().terminal.persistSessions, true);
  await fresh.update({ terminal: { ...fresh.get().terminal, persistSessions: false } });
  const again = new SettingsStore(file);
  await again.load();
  assert.equal(again.get().terminal.persistSessions, false);
});

test('updates: on by default; a page sets the switch; a feed’s address in the file is not read', async () => {
  const fresh = new SettingsStore(await fileIn());
  await fresh.load();
  assert.deepEqual(fresh.get().updates, { auto: true });
  // A file with checks off, and another feed beside the switch.
  const file = await fileIn();
  await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, updates: { auto: false, channel: 'beta', feedUrl: 'https://updates.example/feed.json' } }));
  const store = new SettingsStore(file);
  await store.load();
  assert.deepEqual(store.get().updates, { auto: false });
  await store.update({ updates: { auto: true } });
  assert.deepEqual(store.get().updates, { auto: true });
  assert.deepEqual((JSON.parse(await readFile(file, 'utf8')) as { updates: unknown }).updates, { auto: true });
});

test('a value of the terminal or the notifications that Settings would refuse becomes the default, and the rest of the file stands', async () => {
  const file = await fileIn();
  const load = async (raw: object) => {
    await writeFile(file, JSON.stringify({ version: SETTINGS_VERSION, theme: 'dark', ...raw }));
    const store = new SettingsStore(file);
    await store.load();
    return store.get();
  };
  const wrong = await load({ terminal: { fontFamily: '', fontSize: 4000, palette: 'rainbow', persistSessions: false, startIn: '' }, notifications: { sound: 'Trumpet', agentDone: true } });
  assert.deepEqual(wrong.terminal, { ...DEFAULT_TERMINAL_SETTINGS, persistSessions: false });
  assert.deepEqual(wrong.notifications, { ...DEFAULT_NOTIFICATIONS, agentDone: true });
  assert.equal(wrong.theme, 'dark');
  // The page sends both blocks whole: what was read passes as a change from it.
  const { terminal, notifications } = wrong;
  assert.deepEqual(invokeSchemas['settings:set'].parse({ terminal, notifications }), { terminal, notifications });
  // Values at the ends of the ranges are the user's.
  const kept = { fontFamily: 'Menlo', fontSize: 8, palette: 'mono', persistSessions: true, startIn: '/work/atlas' };
  assert.deepEqual((await load({ terminal: kept })).terminal, kept);
  assert.equal((await load({ terminal: { ...kept, fontSize: 32 } })).terminal.fontSize, 32);
});
