// Entry point of the main process. Everything that must happen before `ready` is here.

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, systemPreferences } from 'electron';
import { bootstrap, windowHooks } from './app.ts';
import { pushExternalUrl } from './external.ts';
import { HAND_ON_LONGEST_MS, HAND_ON_QUIET_MS, HAND_ON_SETTLE_MS, HandedLinks, LaunchLinks } from './second-start.ts';
import { registerChromeScheme } from './protocol.ts';
import { presentPlainBrowser } from './sessions.ts';
import { buildSealsCookies, carryOver, chooseProfile, lockIsLive, rebase, setProfile } from './profile.ts';
import { installSafetyNet, refuseDebugSwitches, setSmokeMode } from './security.ts';
import { mark } from './perf.ts';
import { addToSwitch, FEATURES_WITHOUT_DIALOG } from '../shared/web-features.ts';

app.setName('Mozel');
// The links the system hands this start (main/second-start.ts): opened here when this start becomes Mozel, handed to
// the running Mozel otherwise. macOS sends them as open-url from just before `ready`, so they are listened for at once.
const launchLinks = new LaunchLinks({
  id: randomUUID(),
  argv: process.argv.slice(1),
  lock: (handOver) => !lockApplies || app.requestSingleInstanceLock(handOver),
  primary: () => startMozel(),
  open: pushExternalUrl,
  quit: () => app.quit(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  now: () => Date.now(),
  settleMs: HAND_ON_SETTLE_MS,
  quietMs: process.platform === 'darwin' ? HAND_ON_QUIET_MS : 0,
  longestMs: HAND_ON_LONGEST_MS,
  dropped: (url) => console.error(`[main] more links than a start hands over; not handed: ${url}`),
});
app.on('open-url', (event, url) => {
  event.preventDefault();
  launchLinks.link(url);
});
// On macOS the lock is requested at `ready` (decided at the end of this file), before anything else that waits for it:
// any later, the rest of a launch's links would already be on their way (main/second-start.ts).
let lockAtReady = false;
app.once('ready', () => {
  if (lockAtReady) launchLinks.launched();
});
// Run from source, the Dock would show Electron's icon; set Mozel's (a packaged app has its own in its bundle).
if (process.platform === 'darwin' && !app.isPackaged) {
  void app.whenReady().then(() => {
    try {
      app.dock?.setIcon(path.join(app.getAppPath(), 'assets/icon-1024.png'));
    } catch {
      /* no icon: nothing depends on it */
    }
  });
}
// macOS window restoration: after a kill or crash, AppKit shows a modal "reopen windows?" alert before the app runs,
// which blocks every launch until someone clicks. Mozel restores its own state, so it opts out (effective from the next
// launch).
if (process.platform === 'darwin') {
  try {
    systemPreferences.setUserDefault('ApplePersistenceIgnoreState', 'boolean', true);
    systemPreferences.setUserDefault('NSQuitAlwaysKeepsWindows', 'boolean', false);
  } catch {
    /* defaults unavailable: nothing to do */
  }
}
// A separate profile folder, for smoke runs, tests, and trying a build beside the real one.
const profile = process.env['MOZEL_USER_DATA'] || null;
// The scripted self-check. A packaged build runs it only on an empty profile and then only reads (security.ts): it cannot
// be pointed at someone's data and told to act.
if (process.env['MOZEL_SMOKE_DIR']) {
  const empty = profile !== null && (!existsSync(profile) || readdirSync(profile).length === 0);
  setSmokeMode(!app.isPackaged ? 'full' : empty ? 'look' : 'off');
}
// A build that does not seal its cookies (one run from source) stays out of a profile whose cookies a packaged build
// has sealed: it could not read them (profile.ts).
const ownPackage = ((): string | null => {
  try {
    return readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8');
  } catch {
    return null;
  }
})();
const sealsCookies = buildSealsCookies(ownPackage);
// A profile left under one of the app's earlier names moves to this one, once. A named profile (tests, trials) is never
// touched.
let standard = app.getPath('userData');
if (!profile) {
  const held = (dir: string): boolean => {
    let target: string;
    try {
      target = readlinkSync(path.join(dir, 'SingletonLock'));
    } catch {
      return false;
    }
    return lockIsLive(target, (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    });
  };
  const holds = (dir: string): boolean => existsSync(dir) && readdirSync(dir).length > 0;
  const plan = carryOver({ standard, exists: existsSync, holds, held });
  for (const move of plan.moves) {
    try {
      // The empty folder Electron made for the new name is removed first (Windows cannot move a folder onto one).
      if (existsSync(move.to)) rmdirSync(move.to);
      renameSync(move.from, move.to);
      // Files that store their own absolute paths are updated after the move.
      for (const file of ['extensions.json', 'settings.json']) {
        const at = path.join(move.to, file);
        if (!existsSync(at)) continue;
        try {
          writeFileSync(at, JSON.stringify(rebase(JSON.parse(readFileSync(at, 'utf8')), move.from, move.to), null, 2));
        } catch (error) {
          console.error(`[main] ${file} kept as it was after the move:`, (error as Error).message);
        }
      }
      console.error(`[main] the profile of the former name moved: ${move.from} → ${move.to}`);
    } catch (error) {
      // The system refused the move (in use, on Windows): this run uses the old folder, the next one tries again.
      console.error(`[main] the profile of the former name stays where it is for now: ${(error as Error).message}`);
      if (move.to === standard) standard = move.from;
    }
  }
  if (plan.waiting) standard = plan.waiting;
}
const choice = chooseProfile({ explicit: profile, standard, sealsCookies, exists: existsSync });
setProfile(choice, sealsCookies);
if (choice.dir !== app.getPath('userData')) app.setPath('userData', choice.dir);
// Pages are not offered the browser's own sign-in API, for which Mozel has no chooser (shared/web-features.ts); WebAuthn
// is, with Mozel's own card (main/webauthn.ts). Must be set before Chromium starts; not a setting.
app.commandLine.appendSwitch('disable-blink-features', addToSwitch(app.commandLine.getSwitchValue('disable-blink-features'), FEATURES_WITHOUT_DIALOG));
// A security key's FIDO interface, for Mozel's own path when a key needs its PIN (main/key-link.ts): with this switch
// Electron lets an app's pages reach it through WebHID (hid_chooser_context.cc, IsFidoAllowedForOrigin). Which page gets
// which device is still the sessions' to say: web pages get no HID device at all, the chrome page a key's FIDO interface
// only (main/sessions.ts, main/chrome-permissions.ts). Must be set before Chromium starts.
app.commandLine.appendSwitch('disable-hid-blocklist');
// Every part of a page, cross-site frames and workers included, gets the plain user agent: it must be the app's default
// before the first session is made (shared/browser-identity.ts).
presentPlainBrowser();
app.enableSandbox();
registerChromeScheme();
installSafetyNet();
const debuggable = refuseDebugSwitches();

// A profile named by MOZEL_USER_DATA runs beside the real app and other named profiles, so it skips the single-instance
// lock; the lock protects only the user's own profile.
const lockApplies = profile === null;

/** This start is Mozel (it holds the lock, or needs none) and continues starting. */
function startMozel(): void {
  // Another start of Mozel: a chrome window comes forward (one opens when none is), then the links it handed over
  // (main/second-start.ts; older builds pass them on the command line). A start repeats its list before it ends; a
  // message with nothing new does nothing.
  const handed = new HandedLinks();
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    const links = handed.take(argv, additionalData);
    if (!links) return;
    windowHooks.secondInstance();
    for (const url of links) pushExternalUrl(url);
  });

  // The Dock icon: a chrome window comes forward, or one opens when none is open. Never another of the app's windows (the
  // hidden diagram window is a window too).
  app.on('activate', () => windowHooks.activate());

  // On macOS the app stays running when its last window closes, as browsers do there; elsewhere it quits.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app
    .whenReady()
    .then(() => mark('ready'))
    .then(bootstrap)
    .catch((err: unknown) => {
      console.error('[main] bootstrap failed:', err);
      app.exit(1);
    });
}

if (!debuggable) {
  console.error('[main] a packaged Mozel does not start with a remote debugging switch');
  app.exit(1);
} else if (process.platform === 'darwin' && lockApplies) {
  // The launch's links arrive as open-url, the first just before `ready`: the lock is requested then, carrying them.
  lockAtReady = true;
} else {
  launchLinks.launched();
}
