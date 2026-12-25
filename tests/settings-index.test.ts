// What Settings' find field answers (src/renderer/components/settings-index.ts): the words people type find the row that
// does it, near the top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryTitle, findSettings } from '../src/renderer/components/settings-index.ts';

const at = (query: string, title: string): number => findSettings(query).findIndex((entry) => entryTitle(entry) === title);

test('the words people type for a setting find it among the first', () => {
  const words: Record<string, string> = {
    'session restore': 'On start',
    'auto archive': 'Archive after',
    'mini player': 'Picture in picture',
    'download folder': 'Downloads',
    'dark mode': 'Theme',
    opacity: 'Shows through',
    'text size': 'UI scale',
    'font size': 'Size',
    accent: 'Colour',
    claude: 'Small jobs',
    pair: 'T3 Code',
    'enter key': 'Send with',
    mcp: 'Agents use Mozel',
    'mute notifications': 'Sound',
    'working directory': 'Start in',
    adblock: 'Block trackers',
    tracking: 'Block trackers',
    'clear history': 'Clear browsing data',
    popups: 'Site permissions',
    autofill: 'Saved passwords',
    'password generator': 'Add a password',
    'touch id': 'Cards',
    addons: 'Installed extensions',
    hotkey: 'Commands',
    'reset shortcuts': 'Commands',
    'check for updates': 'Status',
    license: 'Mozel',
  };
  const lost = Object.entries(words).filter(([query, title]) => at(query, title) === -1 || at(query, title) > 3);
  assert.deepEqual(lost, []);
});

test('every word must be found, in any order and case; nothing is found for nothing', () => {
  assert.equal(at('SAVE where', 'Ask where to save'), 0);
  assert.deepEqual(findSettings('download zebra'), []);
  assert.deepEqual(findSettings('   '), []);
  // The logins come first, not a field of a link that no host has.
  assert.equal(entryTitle(findSettings('password')[0]!), 'Saved passwords');
  // A row called so comes before one that only has the word.
  assert.equal(entryTitle(findSettings('sound')[0]!), 'Sound');
});
