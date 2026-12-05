// The text of another app's window, read through macOS's accessibility API (decision 0010): the words beside the
// picture, as T3 Code's SnapShots and Zeron's Appshots add them.
//
// Read by a fixed script of JavaScript for Automation (`/usr/bin/osascript`, part of macOS), which walks the window's
// accessibility tree (AXValue, AXTitle, AXDescription of each element) and prints it as JSON; it asks for nothing but
// the Accessibility permission, which macOS grants to Mozel (the script's responsible app). The first time the
// permission is missing, macOS's own question is brought up once; until it is given, the picture goes alone.
// The bridge wants an attribute as an NSString and an element passed back through castRefToObject.

import { execFile } from 'node:child_process';
import { systemPreferences } from 'electron';
import { windowTextFrom } from '../shared/windows.ts';

const SCRIPT = [
  "ObjC.import('ApplicationServices');",
  "ObjC.import('Foundation');",
  'function run(argv) {',
  '  const pid = Number(argv[0]);',
  "  const title = argv[1] || '';",
  '  const app = $.AXUIElementCreateApplication(pid);',
  '  const get = (el, name) => { const ref = Ref(); const err = $.AXUIElementCopyAttributeValue(el, $(name), ref); return err === 0 && ref[0] ? ObjC.castRefToObject(ref[0]) : null; };',
  "  const text = (value) => { if (!value) return ''; try { const s = ObjC.unwrap(value); return typeof s === 'string' ? s : ''; } catch (e) { return ''; } };",
  "  let win = null;",
  "  const windows = get(app, 'AXWindows');",
  '  if (windows && title) for (let i = 0; i < windows.count && !win; i++) if (text(get(windows.objectAtIndex(i), \'AXTitle\')) === title) win = windows.objectAtIndex(i);',
  "  win = win || get(app, 'AXFocusedWindow') || get(app, 'AXMainWindow');",
  "  if (!win) return JSON.stringify({ lines: [] });",
  '  const lines = [];',
  '  let seen = 0;',
  '  let size = 0;',
  '  const walk = (el, depth) => {',
  '    if (seen++ > 4000 || depth > 40 || size > 40000) return;',
  "    for (const name of ['AXValue', 'AXTitle', 'AXDescription']) { const said = text(get(el, name)).trim(); if (said) { lines.push(said); size += said.length; } }",
  "    const kids = get(el, 'AXChildren');",
  '    if (kids) for (let i = 0; i < kids.count; i++) walk(kids.objectAtIndex(i), depth + 1);',
  '  };',
  '  walk(win, 0);',
  '  return JSON.stringify({ lines });',
  '}',
].join('\n');

let asked = false;

/** Whether Mozel may read other apps' windows; the first time it may not, macOS's question is brought up (once a run). */
export function mayReadWindows(): boolean {
  if (process.platform !== 'darwin') return false;
  if (systemPreferences.isTrustedAccessibilityClient(false)) return true;
  if (!asked) {
    asked = true;
    systemPreferences.isTrustedAccessibilityClient(true);
  }
  return false;
}

/** The text of a window of the app `pid` (the one titled `title`, else its focused one), or null when it cannot be read. */
export function windowText(pid: number, title: string): Promise<string | null> {
  if (!mayReadWindows() || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, String(pid), title], { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve(null);
      const text = windowTextFrom(stdout, title);
      resolve(text === '' ? null : text);
    });
  });
}
