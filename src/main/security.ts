// Secure defaults for every webContents and the process-wide safety net.
// Rules and rationale: docs/SECURITY.md.

import { app, type Session, type WebContents, type WebPreferences } from 'electron';
import { decideNavigation } from './policy.ts';
import { devToolsFor } from './devtools-rule.ts';
import { chromeSession } from './sessions.ts';

/** Development mode is for a build run from source: a packaged app takes no such order from its environment. */
export const isDev = process.env['MOZEL_DEV'] === '1' && !app.isPackaged;

/** Chromium switches that open a debugging door into the running app. */
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins'];

/**
 * A packaged build cannot be driven from outside: whoever can start it with a debugging port
 * could read what it alone may read (cookies and passwords are sealed with a key that the
 * system hands to this app only). Returns false when such a switch was given: the caller quits.
 * `--inspect` and friends are already off through Electron's fuses (scripts/package.mjs).
 * Call before `ready`.
 */
export function refuseDebugSwitches(): boolean {
  if (!app.isPackaged) return true;
  let clean = true;
  for (const name of DEBUG_SWITCHES) {
    if (!app.commandLine.hasSwitch(name)) continue;
    app.commandLine.removeSwitch(name);
    clean = false;
  }
  return clean;
}

/**
 * The scripted self-check (MOZEL_SMOKE_DIR, see app.ts) can open pages, type and take pictures.
 * From source it runs as asked. A packaged build only looks at itself: with a profile folder
 * of its own that was empty when it started, and with no step but waiting and taking a picture.
 */
export type SmokeMode = 'off' | 'full' | 'look';
let smokeMode: SmokeMode = 'off';
export function setSmokeMode(mode: SmokeMode): void {
  smokeMode = mode;
}
export function getSmokeMode(): SmokeMode {
  return smokeMode;
}

export interface SecurePrefsOptions {
  session: Session;
  preload?: string;
  /** Extra process arguments for the page's preload (chrome pages only: what main knows at their creation). */
  arguments?: string[];
  /** A page of Mozel's own on a session of its own (the diagram window): no DevTools when packaged, as on the chrome session. */
  ownPage?: boolean;
}

/** The only way webPreferences are built in Mozel. Nothing constructs them by hand. */
export function secureWebPreferences(options: SecurePrefsOptions): WebPreferences {
  const prefs: WebPreferences = {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    enableWebSQL: false,
    safeDialogs: true,
    safeDialogsMessage: 'This page is showing too many dialogs. Stop them?',
    // macOS checks spelling itself. Elsewhere Chromium would fetch its dictionaries from a
    // Google server on first use, which Mozel does not do on its own (see sessions.ts).
    spellcheck: process.platform === 'darwin',
    // Off for Mozel's own pages in a packaged build (devtools-rule.ts); a web page keeps its DevTools.
    devTools: devToolsFor(app.isPackaged, options.ownPage === true || options.session === chromeSession()),
    session: options.session,
  };
  if (options.preload) prefs.preload = options.preload;
  if (options.arguments) prefs.additionalArguments = options.arguments;
  return prefs;
}

/**
 * Attached to every webContents Electron creates, whoever created it. Explicit wiring in
 * tabs.ts / window.ts tightens these further; this layer makes sure nothing is left open.
 */
export function installSafetyNet(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => {
      if (decideNavigation(details.url, contents.getURL()).action !== 'allow') details.preventDefault();
    });
    contents.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault();
      callback('');
    });
  });
  // A site that asks for a client certificate gets none. Left alone, Electron answers with the
  // first one in the user's store: an identity handed to whoever asks.
  app.on('select-client-certificate', (event, _contents, _url, _list, callback) => {
    event.preventDefault();
    callback();
  });
}

/** True when `contents` is the renderer of the chrome UI (and nothing else). */
export function isChromeFrameUrl(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith('mozel://app/');
}

export function describeContents(contents: WebContents): string {
  return `webContents#${contents.id} (${contents.getURL() || 'no url'})`;
}
