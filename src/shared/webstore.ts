// The Chrome Web Store, as far as Mozel deals with it: which address is the page of an
// extension there, where its file and its newer versions are asked for, and what the
// permissions in a manifest mean in words. Pure. Why Mozel uses the store, and what is sent to
// Google: docs/decisions/0002-chrome-web-store.md.

export const STORE_HOME = 'https://chromewebstore.google.com/';
/** Where an extension's file and its versions are asked for (Google's update service). */
export const STORE_UPDATE_BASE = 'https://clients2.google.com';

const ID = /^[a-p]{32}$/;

/** The store's page of a search for `words`; its front page for none. `devBase`: a test's own store. */
export function storeSearchUrl(words: string, devBase?: string | null): string {
  const home = devBase ? `${devBase}/` : STORE_HOME;
  return words.trim() === '' ? home : `${home}search/${encodeURIComponent(words.trim())}`;
}

/**
 * The id of the extension whose page `url` is, or null when it is no such page.
 * `devBase`: another origin that counts as the store (a test's own server); never set in a build that ships.
 */
/** The tabs of an extension's page in the store. */
const STORE_TABS = new Set(['reviews', 'support', 'privacy', 'related']);

export function storeDetailId(url: string, devBase?: string | null): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  let rest: string[] | null = null;
  if (parsed.protocol === 'https:' && parsed.hostname === 'chromewebstore.google.com' && parts[0] === 'detail') rest = parts.slice(1);
  else if (parsed.protocol === 'https:' && parsed.hostname === 'chrome.google.com' && parts[0] === 'webstore' && parts[1] === 'detail') rest = parts.slice(2);
  else if (devBase && parsed.origin === new URL(devBase).origin && parts[0] === 'detail') rest = parts.slice(1);
  if (!rest) return null;
  // "/detail/<name>/<id>" or "/detail/<id>", and the tabs of that page ("/detail/<name>/<id>/reviews", support,
  // privacy, related): the same extension, offered there too. Anything else after it is not.
  const tab = rest.length === 3 && STORE_TABS.has(rest[2]!);
  const id = rest.length === 1 ? rest[0] : rest.length === 2 || tab ? rest[1] : undefined;
  return id && ID.test(id) ? id : null;
}

const version = (text: string): string => (/^[0-9]{1,5}(\.[0-9]{1,5}){0,3}$/.test(text) ? text : '0.0.0.0');

/** Where the file of an extension is fetched. `chrome`: the version of Chromium that asks ("140.0.7339.41"). */
export function crxUrl(id: string, chrome: string, base: string = STORE_UPDATE_BASE): string {
  if (!ID.test(id)) throw new Error('Not the id of an extension');
  const x = encodeURIComponent(`id=${id}&installsource=ondemand&uc`);
  return `${base}/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(version(chrome))}&acceptformat=crx3&x=${x}`;
}

/** Where newer versions of the installed extensions are asked about, all in one request. */
export function updateCheckUrl(installed: ReadonlyArray<{ id: string; version: string }>, chrome: string, base: string = STORE_UPDATE_BASE): string {
  const each = installed.filter((entry) => ID.test(entry.id)).map((entry) => `x=${encodeURIComponent(`id=${entry.id}&v=${version(entry.version)}&uc`)}`);
  return `${base}/service/update2/crx?response=updatecheck&prodversion=${encodeURIComponent(version(chrome))}&acceptformat=crx3&${each.join('&')}`;
}

export interface UpdateOffer {
  id: string;
  version: string;
}

/** What the update service answered: the extensions it has another version of. The answer is read as text, never trusted for more than an id and a version. */
export function parseUpdateCheck(xml: string): UpdateOffer[] {
  const out: UpdateOffer[] = [];
  if (xml.length > 2_000_000) return out;
  for (const app of xml.matchAll(/<app\b[^>]*\bappid="([a-p]{32})"[^>]*>([\s\S]*?)<\/app>/g)) {
    const check = /<updatecheck\b([^>]*)\/?>/.exec(app[2] ?? '');
    if (!check) continue;
    const attributes = check[1] ?? '';
    const status = /\bstatus="([a-z]+)"/.exec(attributes)?.[1];
    const offered = /\bversion="([0-9.]+)"/.exec(attributes)?.[1];
    if (status === 'ok' && offered && version(offered) === offered) out.push({ id: app[1]!, version: offered });
  }
  return out;
}

/** Which of two versions ("1.2.10", "1.2.9") is the newer: above 0, `a`; below, `b`; 0, neither. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** A name in a manifest: its own words, or "__MSG_key__" looked up in the extension's messages (keys are compared without case). */
export function manifestText(text: string | undefined, messages: Record<string, { message?: unknown }> | null): string {
  if (!text) return '';
  const key = /^__MSG_(.+)__$/.exec(text)?.[1];
  if (!key) return text;
  const found = messages ? Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]?.message : undefined;
  return typeof found === 'string' && found !== '' ? found : text;
}

const EVERY_SITE = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*', 'file:///*']);

/** What a permission lets an extension do, in words. Permissions that let it do nothing to the user (storage, alarms) have none. */
const WORDS: Record<string, string> = {
  tabs: 'See the addresses and titles of your tabs',
  activeTab: 'Act on the page in front when you use it',
  scripting: 'Run its scripts in pages',
  cookies: 'Read and change cookies',
  webRequest: 'See the requests pages make',
  webRequestBlocking: 'Hold back or change the requests pages make',
  webNavigation: 'See where your tabs go',
  history: 'Read and change your history',
  bookmarks: 'Read and change your bookmarks',
  downloads: 'Manage your downloads',
  clipboardRead: 'Read what you copy',
  clipboardWrite: 'Change what you copy',
  notifications: 'Show notifications',
  nativeMessaging: 'Talk to programs installed on this computer',
  geolocation: 'Know where you are',
  management: 'See your other extensions',
  debugger: 'Inspect and change pages as a debugger does',
  proxy: 'Decide through where pages are fetched',
  privacy: 'Change settings that are about privacy',
  identity: 'Know who you are signed in as',
  desktopCapture: 'Record your screen',
  tabCapture: 'Record your tabs',
  pageCapture: 'Save pages whole',
  declarativeNetRequest: 'Hold back or change the requests pages make',
  declarativeNetRequestWithHostAccess: 'Hold back or change the requests pages make',
  browsingData: 'Clear what you have browsed',
  contentSettings: 'Change what sites may do',
  topSites: 'See the sites you visit most',
  sessions: 'See the tabs you closed',
  tabGroups: 'See and change your groups of tabs',
};

/**
 * The parts of Chrome an extension may ask for that Mozel does not have. On Electron 45.3.1 with
 * electron-chrome-extensions 4.10.0, an extension's `chrome` holds:
 * action, commands, contextMenus, cookies, dom, downloads, extension, i18n, management,
 * notifications, permissions, privacy, runtime, scripting, storage, tabs, topSites,
 * webNavigation, webRequest, windows. Of these commands, downloads, privacy and topSites are
 * there in name only (docs/decisions/0002-chrome-web-store.md).
 */
export const NOT_IN_MOZEL: ReadonlySet<string> = new Set([
  'declarativeNetRequest',
  'declarativeNetRequestWithHostAccess',
  'declarativeNetRequestFeedback',
  'sidePanel',
  'identity',
  'bookmarks',
  'history',
  'downloads',
  'tabGroups',
  'offscreen',
  'debugger',
  'proxy',
  'tts',
  'ttsEngine',
  'pageCapture',
  'desktopCapture',
  'tabCapture',
  'topSites',
  'sessions',
  'fontSettings',
  'privacy',
  'alarms',
  'idle',
  // By the package's own documentation: where the app itself listens to requests, as Mozel's
  // tracker blocking does, an extension's listener is never called.
  'webRequest',
  'webRequestBlocking',
  'webRequestAuthProvider',
  'userScripts',
  'browsingData',
  'contentSettings',
  'declarativeContent',
  'readingList',
  'search',
  'printing',
  'webAuthenticationProxy',
]);

export interface PermissionWords {
  /** What it can do, the widest first. */
  can: string[];
  /** Parts of Chrome it asks for that are not in Mozel. */
  missing: string[];
}

/** What a manifest's permissions and host patterns mean, in words, and what of it Mozel lacks. */
export function permissionWords(permissions: readonly string[], hosts: readonly string[]): PermissionWords {
  const can: string[] = [];
  if (hosts.some((host) => EVERY_SITE.has(host) || /^(\*|https?):\/\/\*\/\*?$/.test(host))) {
    can.push('Read and change everything on every site you visit');
  } else if (hosts.length > 0) {
    const names = [...new Set(hosts.map((host) => host.replace(/^[a-z*]+:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '')))].filter(Boolean);
    can.push(`Read and change what is on ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more site${names.length - 3 === 1 ? '' : 's'}` : ''}`);
  }
  for (const permission of permissions) {
    const words = WORDS[permission];
    if (words && !can.includes(words)) can.push(words);
  }
  return { can, missing: permissions.filter((permission) => NOT_IN_MOZEL.has(permission)) };
}

/** Whether an update asks for more than the version in use was given: then it waits for the user. */
export function asksForMore(before: { permissions: readonly string[]; hosts: readonly string[] }, after: { permissions: readonly string[]; hosts: readonly string[] }): string[] {
  const had = new Set([...before.permissions, ...before.hosts]);
  const everySite = before.hosts.some((host) => EVERY_SITE.has(host));
  return [...after.permissions, ...after.hosts].filter((entry) => !had.has(entry) && !(everySite && (entry.includes('://') || entry === '<all_urls>')) && (WORDS[entry] !== undefined || entry.includes('://') || entry === '<all_urls>'));
}
