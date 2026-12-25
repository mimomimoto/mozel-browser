// Secure defaults for every webContents and the process-wide safety net. Rules and rationale: docs/SECURITY.md.

import { app, type Session, type WebContents, type WebPreferences } from 'electron';
import type { CertificateChooser } from './client-certificate.ts';
import { decideNavigation } from './policy.ts';
import { devToolsFor } from './devtools-rule.ts';
import { chromeSession } from './sessions.ts';

/** Development mode applies only to a build run from source: a packaged app ignores it in its environment. */
export const isDev = process.env['MOZEL_DEV'] === '1' && !app.isPackaged;

/** Chromium switches that open a remote debugging port into the running app. */
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins'];

/**
 * A packaged build cannot be driven from outside: anyone who can start it with a debugging port could read what only
 * it may read (cookies and passwords are encrypted with a key the system gives to this app only). Returns false when
 * such a switch was given, and the caller quits. `--inspect` and similar are already disabled by Electron's fuses
 * (scripts/package.mjs). Call before `ready`.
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
 * The scripted self-check (MOZEL_SMOKE_DIR, see app.ts) can open pages, type and take screenshots. From source it runs
 * as asked. A packaged build only inspects itself: with its own profile folder that was empty at start, and with no
 * step but waiting and taking a screenshot.
 */
type SmokeMode = 'off' | 'full' | 'look';
let smokeMode: SmokeMode = 'off';
export function setSmokeMode(mode: SmokeMode): void {
  smokeMode = mode;
}
export function getSmokeMode(): SmokeMode {
  return smokeMode;
}

interface SecurePrefsOptions {
  session: Session;
  preload?: string;
  /** Extra process arguments for the page's preload (chrome pages only: what main knows when they are created). */
  arguments?: string[];
  /** A Mozel page on a session of its own (the diagram window): no DevTools when packaged, as on the chrome session. */
  ownPage?: boolean;
  /**
   * A web tab: its full screen is Mozel's to put the window into (tabs.ts `enterFullscreen`); Electron would also put the
   * window into full screen and out again on its own.
   */
  tab?: boolean;
  /** The page leaves the keyboard where it is as it loads. (Electron gives it to every page that loads in a window.) */
  quiet?: boolean;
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
    // macOS checks spelling itself. Elsewhere Chromium would download its dictionaries from a Google server on first use,
    // which Mozel does not do on its own (see sessions.ts).
    spellcheck: process.platform === 'darwin',
    // Off for Mozel's own pages in a packaged build (devtools-rule.ts); web pages keep DevTools.
    devTools: devToolsFor(app.isPackaged, options.ownPage === true || options.session === chromeSession()),
    session: options.session,
  };
  if (options.preload) prefs.preload = options.preload;
  if (options.arguments) prefs.additionalArguments = options.arguments;
  if (options.tab) prefs.disableHtmlFullscreenWindowResize = true;
  if (options.quiet) prefs.focusOnNavigation = false;
  return prefs;
}

/** Who chooses a certificate a site asks for (main/client-certificate.ts); until it is set, none is given. */
let chooseCertificate: CertificateChooser | null = null;
export const chooseCertificatesWith = (chooser: CertificateChooser): void => void (chooseCertificate = chooser);

/**
 * Attached to every webContents Electron creates, whoever created it. Explicit wiring in tabs.ts and window.ts tightens
 * these further; this layer guarantees nothing is left open.
 */
export function installSafetyNet(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (details) => {
      if (decideNavigation(details.url, contents.getURL(), details.initiator ? [details.initiator.origin] : []).action !== 'allow') details.preventDefault();
    });
    contents.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault();
      callback('');
    });
  });
  // A site that asks for a client certificate gets the one the user picks, or none. By default Electron answers with the
  // first certificate in the user's store, handing an identity to whoever asks.
  app.on('select-client-certificate', (event, contents, host, list, callback) => {
    event.preventDefault();
    // (No contents: a request of Mozel's own, which shows nobody a certificate.)
    if (chooseCertificate && contents) chooseCertificate(contents, host, list, callback);
    else callback();
  });
}

/** True when the URL is the chrome UI's page (and nothing else). */
export function isChromeFrameUrl(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith('mozel://app/');
}

export function describeContents(contents: WebContents): string {
  return `webContents#${contents.id} (${contents.getURL() || 'no url'})`;
}
