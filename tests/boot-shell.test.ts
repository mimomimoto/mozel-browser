// The saved layout goes to the chrome page as a start-up argument, read again part by part in the preload
// (src/preload/chrome.ts, `bootShell`). A part left out there is forgotten at every start without a word: focus mode was.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const src = path.join(import.meta.dirname, '..', 'src');
const read = (...at: string[]): string => readFileSync(path.join(src, ...at), 'utf8');

test('every part of the saved layout the page reads at its start is passed on by the preload', () => {
  const files = [['renderer', 'app.ts'], ...readdirSync(path.join(src, 'renderer', 'components')).map((name) => ['renderer', 'components', name])];
  const asked = new Set(files.flatMap((at) => [...read(...at).matchAll(/boot\?\.shell\?\.(\w+)/g)].map((one) => one[1]!)));
  assert.ok(asked.has('sidebar') && asked.has('focusMode'), [...asked].join(', '));
  const passed = /return \{ (sidebar,[^}]*) \};/.exec(read('preload', 'chrome.ts'))?.[1] ?? '';
  const names = new Set(passed.split(',').map((part) => part.split(':')[0]!.trim()));
  assert.deepEqual([...asked].filter((name) => !names.has(name)), []);
});
