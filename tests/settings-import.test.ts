// What an imported export may change in the settings (src/main/settings-import.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importableSettings, IMPORTABLE_SETTINGS } from '../src/main/settings-import.ts';
import { DEFAULT_NOTIFICATIONS, DEFAULT_TERMINAL_SETTINGS } from '../src/shared/ipc.ts';

test('how the app looks and behaves is taken; commands, the update feed and folders are not', () => {
  const exported = {
    theme: 'dark',
    accent: 'rose',
    attention: 'blue',
    colour: '#3a7a52',
    searchTemplate: 'https://duckduckgo.com/?q=%s',
    searchEngines: [{ key: 'w', name: 'Wikipedia', template: 'https://en.wikipedia.org/w/index.php?search=%s' }],
    darkSites: ['example.com'],
    notifications: { ...DEFAULT_NOTIFICATIONS, agentDone: false },
    terminal: { ...DEFAULT_TERMINAL_SETTINGS, fontSize: 14 },
    // The editor is gone: its record is left where it is.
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
  assert.deepEqual(Object.keys(patch).sort(), ['accent', 'colour', 'darkSites', 'notifications', 'terminal', 'theme']);
  // The search engine is Google, not a setting, and site search keywords and the colour of what waits are gone: an
  // export's are left where they are.
  assert.deepEqual(left.sort(), ['agentPresets', 'askWhereToSave', 'attention', 'blockTrackers', 'downloadsDir', 'editor', 'notesDir', 'searchEngines', 'searchSuggestions', 'searchTemplate', 'shell', 'shortcuts', 'siteZoom', 'summonShortcut', 'updates']);
  assert.equal((patch['terminal'] as { fontSize: number }).fontSize, 14);
  for (const key of ['agentPresets', 'updates', 'downloadsDir', 'askWhereToSave', 'notesDir', 'summonShortcut', 'shortcuts', 'searchSuggestions', 'blockTrackers']) assert.equal((IMPORTABLE_SETTINGS as readonly string[]).includes(key), false, key);
});

test('every value is checked like a change from the Settings page; what does not pass is left where it is', () => {
  const { patch, left } = importableSettings({
    theme: 'neon',
    accent: 7,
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
  assert.deepEqual(left.sort(), ['accent', 'darkSites', 'defaultZoom', 'searchEngines', 'searchTemplate', 'terminal', 'theme', 'uiScale', 'unknownKey']);
  // A file is parsed as JSON: a key named like the prototype is a key like any other, and is not taken.
  const parsed: unknown = JSON.parse('{"__proto__": {"polluted": true}, "theme": "light"}');
  assert.deepEqual(importableSettings(parsed), { patch: { theme: 'light' }, left: ['__proto__'] });
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  for (const junk of [null, undefined, 'settings', 42, ['theme', 'dark']]) assert.deepEqual(importableSettings(junk), { patch: {}, left: [] });
});

test('an export from an older version: what went is left where it is, and an old record is not taken half', () => {
  const { patch, left } = importableSettings({
    theme: 'light',
    settleAfterDays: 3,
    clearByProject: [{ root: '/work/atlas', days: -1 }],
    sleepAfterMinutes: 0,
    agentsGentle: false,
    themes: [{ name: 'Dusk', colour: '#2e4a6b', accent: 'violet', attention: 'amber', destroy: null, through: 70 }],
    lightModel: false,
    // Records of the old form: each has a part that is no setting any more, so the whole record stays out.
    notifications: { agentDone: false, bell: false, dockBadge: false, replyBar: true, replySeconds: 20 },
    terminal: { fontFamily: 'Menlo', fontSize: 14, lineHeight: 1.5, cursorStyle: 'block', cursorBlink: false, scrollback: 100, palette: 'mono', copyOnSelect: true, persistSessions: false },
    editor: { fontSize: 14, wordWrap: true, tabSize: 4, lineNumbers: false, autosave: true, palette: 'mono' },
  });
  assert.deepEqual(patch, { theme: 'light' });
  // lightModel sends small requests to the agent's provider: like suggestions, it is not an export's to turn on or off.
  assert.deepEqual(left.sort(), ['agentsGentle', 'clearByProject', 'editor', 'lightModel', 'notifications', 'settleAfterDays', 'sleepAfterMinutes', 'terminal', 'themes']);
  for (const key of ['attention', 'settleAfterDays', 'clearByProject', 'sleepAfterMinutes', 'agentsGentle', 'defaultZoom', 'searchEngines', 'themes', 'lightModel']) assert.equal((IMPORTABLE_SETTINGS as readonly string[]).includes(key), false, key);
});
