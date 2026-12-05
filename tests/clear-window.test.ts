// shared/clear-window.ts: the chrome window is made so that Chromium clears its picture before every frame.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { clearWindowOptions } from '../src/shared/clear-window.ts';

const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');

test('on macOS, where the window may be clear, it is made transparent; elsewhere nothing changes', () => {
  assert.deepEqual(clearWindowOptions('darwin'), { transparent: true });
  assert.deepEqual(clearWindowOptions('win32'), {});
  assert.deepEqual(clearWindowOptions('linux'), {});
});

test('the chrome window is made with those options (it cannot be given them later)', () => {
  const window = source('src/main/window.ts');
  const made = window.slice(window.indexOf('this.win = new BrowserWindow({'), window.indexOf('const contents = this.win.webContents;'));
  assert.match(made, /\.\.\.clearWindowOptions\(process\.platform\),/);
  // The window is still made with its colour, and turned clear afterwards by the vibrancy and a clear background.
  assert.match(made, /backgroundColor: options\.colours\.background,/);
  assert.match(window, /setVibrancy\(on \? BEHIND_WINDOW : null\)/);
  assert.match(window, /setBackgroundColor\(this\.blur \? '#00000000' : this\.colours\.background\)/);
});

test('pages are not restyled for the clear window', () => {
  for (const file of ['src/main/tabs.ts', 'src/main/extpopup.ts', 'src/main/app.ts']) {
    const text = source(file);
    assert.doesNotMatch(text, /backdrop-filter: none|filter: opacity\(1\)|CLEAR_WINDOW_CSS|NO_BACKDROP_FILTER/, file);
  }
});
