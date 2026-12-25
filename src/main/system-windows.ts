// The windows on screen, front to back, with each owning app. On macOS this reads CoreGraphics' window list through
// JavaScript for Automation (osascript). It needs no permission because window titles come from Electron's own
// list. Other platforms return none, and Electron's own order stands.

import { execFile } from 'node:child_process';
import { parseSystemWindows, type SystemWindow } from '../shared/windows.ts';

const SCRIPT = [
  "ObjC.import('CoreGraphics');",
  'function run() {',
  '  const ref = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
  '  const list = ObjC.deepUnwrap(ObjC.castRefToObject(ref)) || [];',
  "  return JSON.stringify(list.slice(0, 200).map((w) => ({ n: w.kCGWindowNumber, o: w.kCGWindowOwnerName || '', pid: w.kCGWindowOwnerPID, l: w.kCGWindowLayer, w: (w.kCGWindowBounds || {}).Width || 0, h: (w.kCGWindowBounds || {}).Height || 0 })));",
  '}',
].join('\n');

export function systemWindows(): Promise<SystemWindow[]> {
  if (process.platform !== 'darwin') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: 3000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve(error ? [] : parseSystemWindows(stdout));
    });
  });
}
