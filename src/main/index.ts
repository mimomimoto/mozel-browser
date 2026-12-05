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
// The links the system hands this start (main/second-start.ts): opened here when this start is Mozel, handed to the
// start that is when it is not. macOS sends them as open-url, from just before `ready` on: heard from the first line.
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
// On macOS the lock is asked for at `ready` (decided at the end of this file), before anything else that waits for it:
// later, the rest of a launch's links would be on their way (main/second-start.ts).
let lockAtReady = false;
app.once('ready', () => {
  if (lockAtReady) launchLinks.launched();
});
// Run from source, the Dock would show Electron's icon: it shows Mozel's (a packaged app has its own in its bundle).
if (process.platform === 'darwin' && !app.isPackaged) {
  void app.whenReady().then(() => {
    try {
      app.dock?.setIcon(path.join(app.getAppPath(), 'assets/icon-1024.png'));
    } catch {
      /* no picture, no icon: nothing depends on it */
    }
  });
}
// macOS window restoration: after a kill or crash, AppKit shows a modal "reopen windows?" alert
// before the app runs, which blocks every launch until someone clicks. Mozel restores its own
// state, so opt out (takes effect from the next launch; dev/test runs also set it beforehand).
if (process.platform === 'darwin') {
  try {
    systemPreferences.setUserDefault('ApplePersistenceIgnoreState', 'boolean', true);
    systemPreferences.setUserDefault('NSQuitAlwaysKeepsWindows', 'boolean', false);
  } catch {
    /* defaults unavailable: nothing to do */
  }
}
// A profile folder of one's own, for smoke runs, tests, and trying a build beside the real one.
const profile = process.env['MOZEL_USER_DATA'] || null;
// The scripted self-check. A packaged build runs it only on a profile that holds nothing yet,
// and then only looks (security.ts): it cannot be pointed at somebody's data and told to act.
if (process.env['MOZEL_SMOKE_DIR']) {
  const empty = profile !== null && (!existsSync(profile) || readdirSync(profile).length === 0);
  setSmokeMode(!app.isPackaged ? 'full' : empty ? 'look' : 'off');
}
// A build that does not seal its cookies (one run from source) keeps out of a profile whose
// cookies a packaged build has sealed: it could not read them (profile.ts).
const ownPackage = ((): string | null => {
  try {
    return readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8');
  } catch {
    return null;
  }
})();
const sealsCookies = buildSealsCookies(ownPackage);
// The app had earlier names (Muv, MIMO): a profile left under one of them moves to this one, once.
// A profile that was named (tests, trials) is never touched.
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
      // The empty folder Electron made for the new name gives way (Windows does not move a folder onto one).
      if (existsSync(move.to)) rmdirSync(move.to);
      renameSync(move.from, move.to);
      // What the app keeps of its own files by their whole path moves with them.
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
      // In use where the system refuses a move (Windows): this run uses it where it is, the next one tries again.
      console.error(`[main] the profile of the former name stays where it is for now: ${(error as Error).message}`);
      if (move.to === standard) standard = move.from;
    }
  }
  if (plan.waiting) standard = plan.waiting;
}
const choice = chooseProfile({ explicit: profile, standard, sealsCookies, exists: existsSync });
setProfile(choice, sealsCookies);
if (choice.dir !== app.getPath('userData')) app.setPath('userData', choice.dir);
// Pages are not offered the browser's own sign-in, for which Mozel has no chooser (shared/web-features.ts); WebAuthn is,
// with Mozel's own card (main/webauthn.ts). Named to Chromium before it starts; not a setting.
app.commandLine.appendSwitch('disable-blink-features', addToSwitch(app.commandLine.getSwitchValue('disable-blink-features'), FEATURES_WITHOUT_DIALOG));
// Every part of a page, a frame of another site and a worker among them, is told the plain user agent: the app's
// default is it before the first session is made (shared/browser-identity.ts).
presentPlainBrowser();
app.enableSandbox();
registerChromeScheme();
installSafetyNet();
const debuggable = refuseDebugSwitches();

// Dev/test profiles (MOZEL_USER_DATA) run side by side with the real app and with each other, so
// they skip the single-instance lock; the lock protects only the user's own profile. A test that runs two starts
// against each other asks for it on its own profile (MOZEL_TEST_SINGLE_INSTANCE=1; never in a packaged build).
const isolatedProfile = profile !== null;
const lockApplies = !isolatedProfile || (!app.isPackaged && process.env['MOZEL_TEST_SINGLE_INSTANCE'] === '1');

/** This start is Mozel (it holds the lock, or needs none): it goes on starting. */
function startMozel(): void {
  // Another start of Mozel: a chrome window comes forward (one is opened when none is), then the links it handed over
  // (main/second-start.ts; an older build's come on its command line). A start says its list again before it ends:
  // a message that brings nothing new does nothing.
  const handed = new HandedLinks();
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    const links = handed.take(argv, additionalData);
    if (!links) return;
    windowHooks.secondInstance();
    for (const url of links) pushExternalUrl(url);
  });

  // The Dock's icon: a chrome window comes forward, or one opens when none is. Never one of the app's other windows
  // (the hidden one that draws diagrams is a window too).
  app.on('activate', () => windowHooks.activate());

  // On macOS the app stays when its last window closes, as browsers do there; elsewhere it quits (main/app.ts closes
  // the last chrome window by quitting already).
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
  // The launch's links come as open-url, the first just before `ready`: the lock is asked for then, carrying them.
  lockAtReady = true;
} else {
  launchLinks.launched();
}
