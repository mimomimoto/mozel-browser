// The Chrome Web Store as Mozel uses it: which address is an extension's page, where its file and newer versions are
// requested, and what a manifest's permissions mean in words. Pure. What is sent to Google: docs/SECURITY.md.

const STORE_HOME = 'https://chromewebstore.google.com/';
/** Google's update service: where an extension's file and its versions are requested. */
const STORE_UPDATE_BASE = 'https://clients2.google.com';

const ID = /^[a-p]{32}$/;

/** The store's page of a search for `words`; its front page for none. */
export function storeSearchUrl(words: string): string {
  return words.trim() === '' ? STORE_HOME : `${STORE_HOME}search/${encodeURIComponent(words.trim())}`;
}

const STORE_TABS = new Set(['reviews', 'support', 'privacy', 'related']);

/** The id of the extension whose page `url` is, or null when it is no such page. */
export function storeDetailId(url: string): string | null {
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
  if (!rest) return null;
  // "/detail/<name>/<id>", "/detail/<id>", and the page's tabs ("/detail/<name>/<id>/reviews", support, privacy,
  // related) name the same extension. Anything else after the id does not.
  const tab = rest.length === 3 && STORE_TABS.has(rest[2]!);
  const id = rest.length === 1 ? rest[0] : rest.length === 2 || tab ? rest[1] : undefined;
  return id && ID.test(id) ? id : null;
}

const version = (text: string): string => (/^[0-9]{1,5}(\.[0-9]{1,5}){0,3}$/.test(text) ? text : '0.0.0.0');

/** Where an extension's file is fetched. `chrome`: the requesting Chromium version ("140.0.7339.41"). */
export function crxUrl(id: string, chrome: string, base: string = STORE_UPDATE_BASE): string {
  if (!ID.test(id)) throw new Error('Not the id of an extension');
  const x = encodeURIComponent(`id=${id}&installsource=ondemand&uc`);
  return `${base}/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(version(chrome))}&acceptformat=crx3&x=${x}`;
}

/** One request asking about newer versions of all installed extensions. */
export function updateCheckUrl(installed: ReadonlyArray<{ id: string; version: string }>, chrome: string, base: string = STORE_UPDATE_BASE): string {
  const each = installed.filter((entry) => ID.test(entry.id)).map((entry) => `x=${encodeURIComponent(`id=${entry.id}&v=${version(entry.version)}&uc`)}`);
  return `${base}/service/update2/crx?response=updatecheck&prodversion=${encodeURIComponent(version(chrome))}&acceptformat=crx3&${each.join('&')}`;
}

interface UpdateOffer {
  id: string;
  version: string;
}

/** The extensions the update service offers a newer version of. Only an id and a version are taken from the answer. */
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

/** Compares dotted versions ("1.2.10", "1.2.9"): above 0 when `a` is newer, below 0 when `b` is, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** A manifest name: its text, or "__MSG_key__" looked up in the extension's messages (keys compared case-insensitively). */
export function manifestText(text: string | undefined, messages: Record<string, { message?: unknown }> | null): string {
  if (!text) return '';
  const key = /^__MSG_(.+)__$/.exec(text)?.[1];
  if (!key) return text;
  const found = messages ? Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]?.message : undefined;
  return typeof found === 'string' && found !== '' ? found : text;
}

const EVERY_SITE = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*', 'file:///*']);

/** What a permission lets an extension do, in words. Harmless permissions (storage, alarms) have none. */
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
 * Chrome APIs an extension may ask for that Mozel does not have (measured with Electron 45.8.2). The engine has alarms,
 * declarativeNetRequest, dns, idle, management, offscreen, permissions, power, runtime, scripting, storage, system,
 * tabs and webRequest itself (for the ones about requests: main/request-path.ts); electron-chrome-extensions 4.10.0 adds
 * action, contextMenus, cookies, notifications, webNavigation, windows and more of runtime and tabs; downloads is
 * Mozel's own. The package's commands, privacy and topSites exist in name only.
 */
const NOT_IN_MOZEL: ReadonlySet<string> = new Set([
  'sidePanel',
  'identity',
  'bookmarks',
  'history',
  'tabGroups',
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
  // (Electron asks the app who signs in to a site, not the extension: its listener is never called.)
  'webRequestAuthProvider',
  'userScripts',
  'browsingData',
  'contentSettings',
  'declarativeContent',
  'readingList',
  'search',
  'printing',
  'webAuthenticationProxy',
  'gcm',
  'favicon',
  'processes',
  'enterprise.deviceAttributes',
  'enterprise.hardwarePlatform',
  'enterprise.networkingAttributes',
  'enterprise.platformKeys',
]);

/** The permissions that see or change requests: with one of them an extension needs Chromium's own request path. */
const REQUEST_PERMISSIONS: ReadonlySet<unknown> = new Set(['webRequest', 'webRequestBlocking', 'webRequestAuthProvider', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess', 'declarativeNetRequestFeedback']);

/** Whether an extension with this manifest needs Chromium's own request path (main/request-path.ts). */
export function needsRequestPath(manifest: { permissions?: unknown; optional_permissions?: unknown; declarative_net_request?: unknown }): boolean {
  const asks = (list: unknown): boolean => Array.isArray(list) && list.some((one) => REQUEST_PERMISSIONS.has(one));
  return asks(manifest.permissions) || asks(manifest.optional_permissions) || manifest.declarative_net_request !== undefined;
}

interface PermissionWords {
  /** What it can do, widest first. */
  can: string[];
  /** Chrome APIs it asks for that Mozel lacks. */
  missing: string[];
}

/** A manifest's permissions and host patterns in words, and what of them Mozel lacks. */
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

/** Whether an update asks for more than the installed version had; such an update waits for the user. */
export function asksForMore(before: { permissions: readonly string[]; hosts: readonly string[] }, after: { permissions: readonly string[]; hosts: readonly string[] }): string[] {
  const had = new Set([...before.permissions, ...before.hosts]);
  const everySite = before.hosts.some((host) => EVERY_SITE.has(host));
  return [...after.permissions, ...after.hosts].filter((entry) => !had.has(entry) && !(everySite && (entry.includes('://') || entry === '<all_urls>')) && (WORDS[entry] !== undefined || entry.includes('://') || entry === '<all_urls>'));
}
