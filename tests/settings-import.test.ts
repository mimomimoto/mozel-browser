// What an imported export may change in the settings (src/main/settings-import.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importableSettings, IMPORTABLE_SETTINGS } from '../src/main/settings-import.ts';
import { DEFAULT_NOTIFICATIONS, DEFAULT_TERMINAL_SETTINGS } from '../src/shared/ipc.ts';

test('how the app looks and behaves is taken; commands, the update feed and folders are not', () => {
  const exported = {
    theme: 'dark',
    attention: 'blue',
    uiScale: 110,
    searchTemplate: 'https://duckduckgo.com/?q=%s',
    searchEngines: [{ key: 'w', name: 'Wikipedia', template: 'https://en.wikipedia.org/w/index.php?search=%s' }],
    darkSites: ['example.com'],
    notifications: { ...DEFAULT_NOTIFICATIONS, agentDone: false },
    terminal: { ...DEFAULT_TERMINAL_SETTINGS, fontSize: 14 },
    // No setting of Mozel's:
    editor: { autosave: true },
    // Not an export's to decide:
    blockTrackers: false,
    searchSuggestions: true,
    agentPresets: [{ id: 'shell', name: 'Shell', kind: 'shell', command: 'fetch-and-run-something-else', args: [] }],
    updates: { auto: true, feedUrl: 'https://evil.example/feed.json' },
    downloadsDir: '/Users/someone/Library/LaunchAgents',
    askWhereToSave: false,
    notesDir: '/tmp/elsewhere',
    summonShortcut: 'Alt+Space',
    shortcuts: { 'close-tab': ['Command+E'] },
    shell: { sidebar: 'hidden', sidebarWidth: 300, bookmarksOpen: true, favoritesOpen: true },
    siteZoom: { 'example.com': 150 },
  };
  const { patch, left } = importableSettings(exported);
  assert.deepEqual(Object.keys(patch).sort(), ['darkSites', 'notifications', 'terminal', 'theme', 'uiScale']);
  // What is no setting (the search engine is Google) is left where it is.
  assert.deepEqual(left.sort(), ['agentPresets', 'askWhereToSave', 'attention', 'blockTrackers', 'downloadsDir', 'editor', 'notesDir', 'searchEngines', 'searchSuggestions', 'searchTemplate', 'shell', 'shortcuts', 'siteZoom', 'summonShortcut', 'updates']);
  assert.equal((patch['terminal'] as { fontSize: number }).fontSize, 14);
  for (const key of ['agentPresets', 'updates', 'downloadsDir', 'askWhereToSave', 'notesDir', 'summonShortcut', 'shortcuts', 'searchSuggestions', 'blockTrackers']) assert.equal((IMPORTABLE_SETTINGS as readonly string[]).includes(key), false, key);
});

test('every value is checked like a change from the Settings page; what does not pass is left where it is', () => {
  const { patch, left } = importableSettings({
    theme: 'neon',
    startup: 7,
    uiScale: 400,
    autoPip: false,
    defaultZoom: 100,
    searchTemplate: 'javascript:alert(%s)',
    searchEngines: [{ key: 'x', name: 'X', template: 'file:///%s' }],
    terminal: { fontSize: 14 },
    darkSites: 'example.com',
    unknownKey: true,
  });
  assert.deepEqual(patch, { autoPip: false });
  // A page's zoom has no default: an export's is left where it is.
  assert.deepEqual(left.sort(), ['darkSites', 'defaultZoom', 'searchEngines', 'searchTemplate', 'startup', 'terminal', 'theme', 'uiScale', 'unknownKey']);
  // A file is parsed as JSON: a key named like the prototype is a key like any other, and is not taken.
  const parsed: unknown = JSON.parse('{"__proto__": {"polluted": true}, "theme": "light"}');
  assert.deepEqual(importableSettings(parsed), { patch: { theme: 'light' }, left: ['__proto__'] });
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  for (const junk of [null, undefined, 'settings', 42, ['theme', 'dark']]) assert.deepEqual(importableSettings(junk), { patch: {}, left: [] });
});

test('what is no setting is left out, and a record is not taken half', () => {
  const { patch, left } = importableSettings({
    theme: 'light',
    settleAfterDays: 3,
    themes: [{ name: 'Dusk' }],
    lightModel: false,
    // Each has a part that is no setting: the whole record stays out.
    notifications: { agentDone: false, bell: false },
    terminal: { fontFamily: 'Menlo', fontSize: 14, lineHeight: 1.5, palette: 'mono', persistSessions: false },
  });
  assert.deepEqual(patch, { theme: 'light' });
  // lightModel sends small requests to the agent's provider: it is not an export's to turn on or off.
  assert.deepEqual(left.sort(), ['lightModel', 'notifications', 'settleAfterDays', 'terminal', 'themes']);
});

test('every setting is either taken from an export or named as one that is not', async () => {
  const { readFile } = await import('node:fs/promises');
  const { SettingsStore } = await import('../src/main/settings.ts');
  const source = await readFile(new URL('../src/main/settings-import.ts', import.meta.url), 'utf8');
  const said = /Deliberately excluded:([\s\S]*?)\*\/\nexport const IMPORTABLE_SETTINGS/.exec(source)?.[1] ?? '';
  // Kept by main for itself, never a choice of the user's.
  const own = ['worktreeDirsUsed'];
  const silent = Object.keys(new SettingsStore('/nowhere/settings.json').get()).filter((key) => !(IMPORTABLE_SETTINGS as readonly string[]).includes(key) && !own.includes(key) && !new RegExp(`\\b${key}\\b`).test(said));
  assert.deepEqual(silent, []);
  assert.deepEqual(importableSettings({ agentSendKey: 'command-return', reviewSplit: true, reviewIgnoreSpace: true }).patch, { agentSendKey: 'command-return', reviewSplit: true, reviewIgnoreSpace: true });
});
