// The table of commands and their keys (src/shared/commands.ts): what a key is, what may be
// one, and which command answers to it once the user has chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMANDS,
  MAX_KEYS,
  acceleratorOf,
  chordId,
  chordLabel,
  chordOfPress,
  commandById,
  defaultKeys,
  holderOf,
  keyLabel,
  parseAccelerator,
  refusal,
  resolveKeymap,
  sanitizeOverrides,
  withDefaults,
  withKey,
  withoutKey,
  type KeyPress,
} from '../src/shared/commands.ts';

const press = (key: string, code: string, mods: Partial<Pick<KeyPress, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>> = {}): KeyPress => ({
  key,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});
const chord = (accelerator: string, platform: 'darwin' | 'win32' | 'linux' = 'darwin') => parseAccelerator(accelerator, platform)!;

test('an accelerator is read as it acts on the platform', () => {
  assert.deepEqual(parseAccelerator('Shift+CommandOrControl+T', 'darwin'), { ctrl: false, alt: false, shift: true, meta: true, key: 'T' });
  assert.deepEqual(parseAccelerator('Shift+CommandOrControl+T', 'win32'), { ctrl: true, alt: false, shift: true, meta: false, key: 'T' });
  assert.equal(chordId(chord('Control+Command+S')), chordId(chord('cmd+ctrl+s')), 'the order and the case of the names do not matter');
  assert.equal(chordId(chord('CommandOrControl+Enter')), chordId(chord('Command+Return')));
  assert.equal(parseAccelerator('CommandOrControl+-', 'darwin')?.key, '-');
  assert.equal(parseAccelerator('CommandOrControl+Plus', 'darwin')?.key, 'Plus');
  assert.equal(parseAccelerator('Control+`', 'darwin')?.key, '`');
  assert.equal(parseAccelerator('f6', 'darwin')?.key, 'F6');
  for (const bad of ['', 'Command+', 'Hyper+T', 'Command+Volume', 'Command+TT', 'AltGr+T', 'Command++'])
    assert.equal(parseAccelerator(bad, 'darwin'), null, `“${bad}” is not a key`);
});

test('a key reads in glyphs on macOS and in words elsewhere', () => {
  assert.equal(keyLabel('Shift+CommandOrControl+T', 'darwin'), '⇧⌘T');
  assert.equal(keyLabel('Shift+CommandOrControl+T', 'win32'), 'Ctrl+Shift+T');
  assert.equal(keyLabel('Control+Shift+Alt+Command+Return', 'darwin'), '⌃⌥⇧⌘↩', 'modifiers in the order macOS writes them');
  assert.equal(keyLabel('Alt+CommandOrControl+Right', 'darwin'), '⌥⌘→');
  assert.equal(keyLabel('Alt+CommandOrControl+Right', 'linux'), 'Ctrl+Alt+→');
  assert.equal(keyLabel('CommandOrControl+Plus', 'darwin'), '⌘+');
  assert.equal(keyLabel('Control+Tab', 'darwin'), '⌃⇥');
  assert.equal(keyLabel('F6', 'linux'), 'F6');
  assert.equal(keyLabel('not a key', 'darwin'), 'not a key');
});

test('a key press becomes a chord; modifiers alone are not one yet', () => {
  assert.equal(chordOfPress(press('Meta', 'MetaLeft', { metaKey: true })), null);
  assert.equal(chordOfPress(press('Shift', 'ShiftLeft', { metaKey: true, shiftKey: true })), null);
  assert.deepEqual(chordOfPress(press('t', 'KeyT', { metaKey: true })), { ctrl: false, alt: false, shift: false, meta: true, key: 'T' });
  // ⇧ and ⌥ change the character: the key itself is kept.
  assert.equal(chordOfPress(press('{', 'BracketLeft', { metaKey: true, shiftKey: true }))?.key, '[');
  assert.equal(chordOfPress(press('˜', 'KeyN', { metaKey: true, altKey: true }))?.key, 'N');
  assert.equal(chordOfPress(press('Dead', 'KeyN', { metaKey: true, altKey: true }))?.key, 'N');
  assert.equal(chordOfPress(press('ArrowRight', 'ArrowRight', { metaKey: true, altKey: true }))?.key, 'Right');
  assert.equal(chordOfPress(press('Enter', 'NumpadEnter', { metaKey: true }))?.key, 'Return');
  assert.equal(chordOfPress(press('F6', 'F6'))?.key, 'F6');
  assert.equal(chordOfPress(press('+', 'Equal', { metaKey: true }))?.key, 'Plus', 'a keyboard that types + there without ⇧');
  // A JIS keyboard types [ on the key a US keyboard calls BracketRight: the menu answers to the character.
  assert.equal(chordOfPress(press('[', 'BracketRight', { metaKey: true }))?.key, '[');
  // A character that is no key name here: the key's place is kept.
  assert.equal(chordOfPress(press('¥', 'Backslash', { metaKey: true }))?.key, '\\');
  assert.equal(chordOfPress(press('AudioVolumeUp', 'AudioVolumeUp')), null);
});

test('a recorded chord is written with every modifier by its own name', () => {
  assert.equal(acceleratorOf(chord('Shift+CommandOrControl+T'), 'darwin'), 'Shift+Command+T');
  assert.equal(acceleratorOf(chord('Shift+CommandOrControl+T', 'win32'), 'win32'), 'Control+Shift+T');
  const all = acceleratorOf({ ctrl: true, alt: true, shift: true, meta: true, key: 'Return' }, 'darwin');
  assert.equal(all, 'Control+Alt+Shift+Command+Return');
  assert.equal(chordLabel(chord(all), 'darwin'), '⌃⌥⇧⌘↩');
});

test('what cannot be a shortcut, and why', () => {
  assert.equal(refusal(chord('Command+E'), 'darwin'), null);
  assert.equal(refusal(chord('F6'), 'darwin'), null, 'a function key needs no modifier');
  assert.equal(refusal(chord('Control+Tab'), 'darwin'), null);
  assert.match(refusal(chord('E'), 'darwin') ?? '', /typing/);
  assert.match(refusal(chord('Shift+E'), 'darwin') ?? '', /typing/);
  assert.match(refusal(chord('Alt+E'), 'darwin') ?? '', /typing/, '⌥ types characters on macOS');
  assert.match(refusal(chord('Command+Q'), 'darwin') ?? '', /Quit Mozel/);
  assert.match(refusal(chord('CommandOrControl+C', 'win32'), 'win32') ?? '', /Copy/);
  assert.match(refusal(chord('Command+3'), 'darwin') ?? '', /Tab 3/);
  assert.equal(refusal(chord('Control+3', 'win32'), 'win32'), null, 'tabs by position are a macOS key');
  assert.match(refusal(chord('Escape'), 'darwin') ?? '', /way out/);
  assert.match(refusal(chord('Super+E', 'linux'), 'linux') ?? '', /system/);
});

test('the keys the commands come with: readable, allowed, and no key twice, on every platform', () => {
  assert.equal(new Set(COMMANDS.map((c) => c.id)).size, COMMANDS.length, 'ids are unique');
  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    const seen = new Map<string, string>();
    for (const command of COMMANDS) {
      assert.ok(defaultKeys(command, platform).length <= MAX_KEYS);
      for (const accelerator of defaultKeys(command, platform)) {
        const parsed = parseAccelerator(accelerator, platform);
        assert.ok(parsed, `${command.id}: “${accelerator}” on ${platform}`);
        assert.equal(refusal(parsed, platform), null, `${command.id}: “${accelerator}” on ${platform}`);
        assert.equal(seen.get(chordId(parsed)), undefined, `${accelerator} on ${platform}: ${command.id} and ${seen.get(chordId(parsed))}`);
        seen.set(chordId(parsed), command.id);
      }
    }
    // With nothing chosen, every command has exactly the keys it came with.
    const keymap = resolveKeymap({}, platform);
    for (const command of COMMANDS) assert.deepEqual(keymap.get(command.id), [...defaultKeys(command, platform)]);
  }
});

test('a chosen key goes before the key a command came with', () => {
  // ⌘D for New Tab: New Split (⌘D's by default) is left without it, and gets it back when the choice is undone.
  let overrides = withKey({}, 'new-tab', 1, chord('Command+D'), 'darwin');
  assert.deepEqual(overrides, { 'new-tab': ['CommandOrControl+T', 'Command+D'] });
  let keymap = resolveKeymap(overrides, 'darwin');
  assert.deepEqual(keymap.get('new-tab'), ['CommandOrControl+T', 'Command+D']);
  assert.deepEqual(keymap.get('split-right'), []);
  assert.equal(holderOf(chord('Command+D'), keymap, 'darwin')?.id, 'new-tab');
  overrides = withDefaults(overrides, 'new-tab');
  assert.deepEqual(overrides, {});
  assert.deepEqual(resolveKeymap(overrides, 'darwin').get('split-right'), ['CommandOrControl+D']);
  // New Space with a Tab has no key.
  assert.deepEqual(resolveKeymap({}, 'darwin').get('new-space-tab'), []);
  // The favorite's key moved to ⌥⌘F.
  assert.deepEqual(resolveKeymap({}, 'darwin').get('favorite'), ['Alt+CommandOrControl+F']);

  // Replacing a key in place, and taking a key another command was given by the user.
  overrides = withKey({}, 'history', 0, chord('Command+E'), 'darwin');
  assert.deepEqual(overrides, { history: ['Command+E'] });
  overrides = withKey(overrides, 'bookmarks', 0, chord('Command+E'), 'darwin');
  assert.deepEqual(overrides, { history: [], bookmarks: ['Command+E'] });
  keymap = resolveKeymap(overrides, 'darwin');
  assert.deepEqual([keymap.get('history'), keymap.get('bookmarks')], [[], ['Command+E']]);

  // Giving a key up, and giving the last one up.
  overrides = withoutKey({}, 'next-tab', 1, 'darwin');
  assert.deepEqual(overrides, { 'next-tab': ['Control+Tab'] });
  overrides = withoutKey(overrides, 'next-tab', 0, 'darwin');
  assert.deepEqual(overrides, { 'next-tab': [] });
  assert.deepEqual(resolveKeymap(overrides, 'darwin').get('next-tab'), []);

  // Choosing the key a command came with is no choice at all.
  assert.deepEqual(withKey({}, 'new-tab', 0, chord('Command+T'), 'darwin'), {});
  // A key the command already has moves; it is not there twice.
  assert.deepEqual(withKey({}, 'next-tab', 0, chord('Shift+Command+]'), 'darwin'), { 'next-tab': ['Shift+Command+]'] });
});

test('overrides from a file or a message are read as data', () => {
  const raw = {
    'new-tab': ['Command+E', 'Command+E', 'E', 'Command+Q', 'nonsense', 42],
    'no-such-command': ['Command+U'],
    history: 'Command+U',
    reload: ['CommandOrControl+R'],
    back: ['Command+1', 'Control+B', 'Control+G', 'Control+H', 'Control+I', 'Control+J'],
  };
  assert.deepEqual(sanitizeOverrides(raw, 'darwin'), {
    'new-tab': ['Command+E'],
    back: ['Control+B', 'Control+G', 'Control+H', 'Control+I'],
  });
  for (const junk of [null, undefined, 3, 'x', [], [['new-tab', ['Command+E']]]]) assert.deepEqual(sanitizeOverrides(junk, 'darwin'), {});
  // Two commands that both claim a key in the file: the earlier one in the table has it.
  const keymap = resolveKeymap({ history: ['Command+U'], 'new-tab': ['Command+U'] }, 'darwin');
  assert.deepEqual([keymap.get('new-tab'), keymap.get('history')], [['Command+U'], []]);
});

test('the editor’s commands went with it; New Board took New Note’s key and ⌘S folds the sidebar everywhere', () => {
  for (const id of ['new-editor', 'new-note', 'open-folder', 'open-file', 'new-file', 'save', 'save-all', 'find-in-files', 'go-to-line', 'go-to-symbol', 'toggle-wrap', 'ask-agent', 'edit-with-agent', 'print-or-quick-open']) assert.equal(commandById(id), undefined, id);
  assert.deepEqual(defaultKeys(commandById('new-board')!, 'darwin'), ['Control+Command+N']);
  assert.deepEqual(defaultKeys(commandById('new-board')!, 'win32'), ['Control+Shift+Alt+N']);
  assert.deepEqual(defaultKeys(commandById('toggle-sidebar')!, 'darwin'), ['Shift+CommandOrControl+S', 'CommandOrControl+S', 'Control+Command+S']);
  assert.deepEqual(defaultKeys(commandById('print')!, 'darwin'), ['CommandOrControl+P']);
});
