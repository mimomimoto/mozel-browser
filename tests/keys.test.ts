import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatKeys } from '../src/shared/keys.ts';
import { chromiumProfiles } from '../src/main/browsers.ts';

test('shortcut labels stay as glyphs on macOS and become Ctrl/Alt/Shift words elsewhere', () => {
  assert.equal(formatKeys('Settings ⌘,', 'darwin'), 'Settings ⌘,');
  assert.equal(formatKeys('Settings ⌘,', 'win32'), 'Settings Ctrl+,');
  assert.equal(formatKeys('⇧⌘D · Sidebar › Bookmarks', 'linux'), 'Ctrl+Shift+D · Sidebar › Bookmarks');
  assert.equal(formatKeys('⌥⌘]', 'win32'), 'Ctrl+Alt+]');
  assert.equal(formatKeys('⌃⌘]', 'win32'), 'Ctrl+Alt+Shift+]', 'next split has no Ctrl+Ctrl form');
  assert.equal(formatKeys('⌃`', 'linux'), 'Ctrl+`');
  assert.equal(formatKeys('⌘↩ open in new tab', 'win32'), 'Ctrl+Enter open in new tab');
  assert.equal(formatKeys('no shortcut here', 'win32'), 'no shortcut here');
  assert.equal(formatKeys('Drop a tab here or press ⌘D', 'linux'), 'Drop a tab here or press Ctrl+D');
});

test('browser profile folders are listed per OS', () => {
  assert.ok(chromiumProfiles('darwin').some((p) => p.dir.includes('Library/Application Support/Google/Chrome/Default')));
  assert.ok(chromiumProfiles('win32').some((p) => p.dir.endsWith('Google\\Chrome\\User Data\\Default')), 'Windows paths use backslashes whatever the host');
  assert.ok(chromiumProfiles('linux').some((p) => p.dir.endsWith('google-chrome/Default')));
  assert.ok(!chromiumProfiles('linux').some((p) => p.browser === 'Arc'), 'Arc exists on macOS (and Windows) only');
});
