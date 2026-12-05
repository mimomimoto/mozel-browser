// Where Chromium-family browsers keep their default profile on each OS; the bookmark and history
// importers read from these folders (through copies, never writing).

import os from 'node:os';
import path from 'node:path';

export interface BrowserProfile {
  browser: string;
  dir: string;
  /** Arc's sidebar (its spaces, pinned tabs, folders and favorites), which Arc keeps beside its Chromium profiles. */
  sidebar?: string;
}

/** `home`: the user's home folder (the first-run suite gives a folder of its own, main/first-run.ts). */
export function chromiumProfiles(platform: NodeJS.Platform = process.platform, home = os.homedir()): BrowserProfile[] {
  // Join with the target platform's separators, so the list is right even when built elsewhere (tests).
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  if (platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support');
    return [
      ['Google Chrome', 'Google/Chrome/Default'],
      ['Arc', 'Arc/User Data/Default'],
      ['Brave', 'BraveSoftware/Brave-Browser/Default'],
      ['Microsoft Edge', 'Microsoft Edge/Default'],
      ['Vivaldi', 'Vivaldi/Default'],
      ['Chromium', 'Chromium/Default'],
    ].map(([browser, rel]) => ({ browser: browser!, dir: join(base, rel!), ...(browser === 'Arc' ? { sidebar: join(base, 'Arc', 'StorableSidebar.json') } : {}) }));
  }
  if (platform === 'win32') {
    const base = process.env['LOCALAPPDATA'] || join(home, 'AppData', 'Local');
    return [
      ['Google Chrome', 'Google/Chrome/User Data/Default'],
      ['Brave', 'BraveSoftware/Brave-Browser/User Data/Default'],
      ['Microsoft Edge', 'Microsoft/Edge/User Data/Default'],
      ['Vivaldi', 'Vivaldi/User Data/Default'],
      ['Chromium', 'Chromium/User Data/Default'],
    ].map(([browser, rel]) => ({ browser: browser!, dir: join(base, rel!) }));
  }
  const base = process.env['XDG_CONFIG_HOME'] || join(home, '.config');
  return [
    ['Google Chrome', 'google-chrome/Default'],
    ['Brave', 'BraveSoftware/Brave-Browser/Default'],
    ['Microsoft Edge', 'microsoft-edge/Default'],
    ['Vivaldi', 'vivaldi/Default'],
    ['Chromium', 'chromium/Default'],
  ].map(([browser, rel]) => ({ browser: browser!, dir: join(base, rel!) }));
}
