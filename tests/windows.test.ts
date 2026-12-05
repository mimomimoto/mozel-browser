// Another app's window for a conversation's field (shared/windows.ts; decision 0010): which windows are offered,
// in which order and by which app, and which one is in front for the system-wide key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frontWindowId, parseSystemWindows, SCREEN_REFUSED, SHARE_ROWS_MAX, shareRows, TEXT_REFUSED, textNote, WINDOW_TEXT_MAX, windowChoices, windowsAfterAsking, windowTextBlock, windowTextFrom } from '../src/shared/windows.ts';

test('the windows offered are the other apps’ by their titles: not Mozel’s own, not the untitled, not a screen', () => {
  const sources = [
    { id: 'window:101:0', name: 'Mozel' },
    { id: 'window:202:0', name: '  Pull request #7 —   Safari ' },
    { id: 'window:303:0', name: '' },
    { id: 'screen:1:0', name: 'Entire Screen' },
    { id: 'window:404:0', name: 'x'.repeat(100) },
  ];
  assert.deepEqual(windowChoices(sources, new Set(['window:101:0'])), [
    { id: 'window:202:0', name: 'Pull request #7 — Safari', app: '' },
    { id: 'window:404:0', name: `${'x'.repeat(79)}…`, app: '' },
  ]);
  assert.equal(windowChoices(Array.from({ length: 40 }, (_, i) => ({ id: `window:${i}:0`, name: `W${i}` })), new Set()).length, 30);
});

// The system's answer as osascript printed it on a Mac, numbers and owners changed.
const SYSTEM = JSON.stringify([
  { n: 4, o: 'Window Server', pid: 427, l: 2147483630, w: 23, h: 22 },
  { n: 90, o: 'SomeApp', pid: 917, l: 35, w: 540, h: 700 },
  { n: 238, o: 'iTerm2', pid: 610, l: 0, w: 1445, h: 950 },
  { n: 12, o: 'Electron', pid: 5000, l: 0, w: 2511, h: 1374 },
  { n: 77, o: 'Safari', pid: 700, l: 0, w: 40, h: 30 },
  { n: 202, o: 'Safari', pid: 700, l: 0, w: 1200, h: 800 },
  { n: 'x', o: 'Broken', pid: 1, l: 0 },
]);

test('the system’s list is read with care, and the window in front is an app’s ordinary window that is not Mozel’s', () => {
  const system = parseSystemWindows(SYSTEM);
  assert.deepEqual(system.map((one) => one.number), [4, 90, 238, 12, 77, 202]);
  assert.deepEqual(parseSystemWindows('not json'), []);
  assert.deepEqual(parseSystemWindows('{"n":1}'), []);
  // Above the apps (the system's own layers), Mozel's own (pid 5000) and a sliver are passed over.
  assert.equal(frontWindowId(system, 5000), 'window:238:0');
  assert.equal(frontWindowId(system.filter((one) => one.owner !== 'iTerm2'), 5000), 'window:202:0');
  assert.equal(frontWindowId([], 5000), null);
});

test('the menu lists the windows front to back with their apps, Mozel’s own left out by its process too', () => {
  const sources = [
    { id: 'window:202:0', name: 'Pull request #7', icon: 'data:image/png;base64,AA==' },
    { id: 'window:999:0', name: 'Not in the system’s list' },
    { id: 'window:12:0', name: 'Mozel' },
    { id: 'window:238:0', name: 'zsh' },
  ];
  assert.deepEqual(windowChoices(sources, new Set(), parseSystemWindows(SYSTEM), 5000), [
    { id: 'window:238:0', name: 'zsh', app: 'iTerm2' },
    { id: 'window:202:0', name: 'Pull request #7', app: 'Safari', icon: 'data:image/png;base64,AA==' },
    { id: 'window:999:0', name: 'Not in the system’s list', app: '' },
  ]);
});

// What the accessibility script of main/window-text.ts printed for a plain Electron window of known words.
const PRINTED = '{"lines":["AX probe","AX probe","AX probe","Hello from the window","Hello from the window","Second line of text.","Press me","typed words"]}';

test('a window’s text: each line once, its title left out, cut at its limit; as a block that names the window', () => {
  assert.equal(windowTextFrom(PRINTED, 'AX probe'), 'Hello from the window\nSecond line of text.\nPress me\ntyped words');
  assert.equal(windowTextFrom('not json', 'x'), '');
  assert.equal(windowTextFrom('{"lines":[]}', 'x'), '');
  assert.equal(windowTextFrom(JSON.stringify({ lines: ['a'.repeat(WINDOW_TEXT_MAX + 50)] }), 'x').length, WINDOW_TEXT_MAX);
  assert.equal(windowTextBlock('Hello', 'Safari', 'Pull request #7'), '```\nHello\n```\n\nThe text of the window “Safari — Pull request #7”, read through the system\'s accessibility.\n');
  // A text with a fence of its own is fenced with a longer one.
  assert.match(windowTextBlock('a ``` b', '', 'T'), /^````\n/);
});

test('the windows are asked for before the leave is read: the request is what makes macOS ask, and a leave given meanwhile counts', async () => {
  // Electron says "denied" while macOS has never asked; the user allows it while the question the request brought up is there.
  const order: string[] = [];
  let granted = false;
  const ask = (): Promise<string[]> => {
    order.push('ask');
    granted = true;
    return Promise.resolve(['window:1:0']);
  };
  const allowed = (): boolean => {
    order.push('read');
    return granted;
  };
  assert.deepEqual(await windowsAfterAsking(ask, allowed), ['window:1:0']);
  assert.deepEqual(order, ['ask', 'read']);
  // Still refused after it: nothing, and the request was made all the same.
  const asked: string[] = [];
  const refused = await windowsAfterAsking(() => {
    asked.push('ask');
    return Promise.resolve(['window:1:0']);
  }, () => false);
  assert.equal(refused, null);
  assert.deepEqual(asked, ['ask']);
  // What is said then names where to allow it, and that it takes effect when Mozel is opened again.
  assert.match(SCREEN_REFUSED, /System Settings › Privacy & Security › Screen Recording, then open Mozel again$/);
});

test('a picture without its text says why, on the Mac only and only while the text may not be read', () => {
  assert.equal(textNote('darwin', false), TEXT_REFUSED);
  assert.match(TEXT_REFUSED, /System Settings › Privacy & Security › Accessibility, then open Mozel again$/);
  assert.equal(textNote('darwin', true), null);
  // Elsewhere nothing reads a window's text, so nothing is missing.
  assert.equal(textNote('win32', false), null);
  assert.equal(textNote('linux', false), null);
});

test('what a page may see: each screen, other apps’ windows by app, the page’s own tab last; each row back to its source', () => {
  const found = [
    { id: 'screen:1:0', name: 'Screen 1' },
    { id: 'window:10:0', name: 'Groceries' },
    { id: 'window:11:0', name: 'Mozel' },
    { id: 'window:12:0', name: '' },
  ];
  const system = [{ number: 10, owner: 'Notes', pid: 501, layer: 0, width: 800, height: 600 }];
  const { rows, sources } = shareRows(found, new Set(['window:11:0']), system, 99, 'Meet');
  assert.deepEqual(rows, [
    { id: 'screen-0', label: 'Entire Screen' },
    { id: 'window-0', label: 'Notes', detail: 'Groceries' },
    { id: 'tab', label: 'This Tab', detail: 'Meet' },
  ]);
  assert.deepEqual(sources.get('screen-0'), { id: 'screen:1:0', name: 'Screen 1' });
  assert.deepEqual(sources.get('window-0'), { id: 'window:10:0', name: 'Groceries' });
  assert.equal(sources.has('tab'), false, 'the tab is the page’s own frame, not a source');
  // Two screens by their names; a frame in the page is not offered the tab.
  const two = shareRows([{ id: 'screen:1:0', name: 'Screen 1' }, { id: 'screen:2:0', name: 'Screen 2' }], new Set(), [], 99, null);
  assert.deepEqual(two.rows.map((row) => row.label), ['Screen 1', 'Screen 2']);
  // Without macOS's leave: the tab alone.
  assert.deepEqual(shareRows(null, new Set(), [], 99, 'Meet').rows, [{ id: 'tab', label: 'This Tab', detail: 'Meet' }]);
  // At most twelve rows, the tab among them.
  const many = Array.from({ length: 40 }, (_, n) => ({ id: `window:${100 + n}:0`, name: `Window ${n}` }));
  const capped = shareRows([{ id: 'screen:1:0', name: 'Screen 1' }, ...many], new Set(), [], 99, 'Meet').rows;
  assert.equal(capped.length, SHARE_ROWS_MAX);
  assert.equal(capped.at(-1)!.id, 'tab');
});
