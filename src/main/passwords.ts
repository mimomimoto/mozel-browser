// Local password store. Secrets are encrypted with Electron's safeStorage, whose key lives in the macOS Keychain, and
// written to userData/passwords.json; usernames and hosts stay readable so the list can be shown without unlocking.
// Filling and capturing run fixed scripts in the page with a user gesture; values travel as JSON literals, never as
// code. No sync, no network. Mozel offers to save a submitted login and offers saved logins under a login field
// (autofill.ts); nothing is filled until the user picks it.

import { randomUUID } from 'node:crypto';
import { safeStorage, type WebContents } from 'electron';
import type { PasswordEntry } from '../shared/ipc.ts';
import { isLoopback, loginHost, loginsForPage, loginsHeldBack, type LoginMatch } from './password-match.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';
import { sealsForReal } from './seal-rule.ts';

/** Words that name an account field beside the username, for the menu's fill (the page script has its own in shared/autofill.ts). */
const ACCOUNT_HINT = 'account|alias|tenant|workspace';

/** How a store learns a host's registrable site (site-rules.ts); without one it matches hosts by name only. */
interface SiteLookup {
  cached: (host: string) => string | undefined;
  siteOf: (host: string) => Promise<string>;
}

const USERNAME_MAX = 200;

interface StoredEntry extends PasswordEntry {
  /** base64 of safeStorage.encryptString(password). */
  secret: string;
  /** Saved on a non-https page: the only kind offered on an http page (password-match.ts). */
  insecure?: boolean;
}

export class PasswordStore {
  private entries: StoredEntry[] = [];
  /** Hosts the user chose Never for: Mozel does not offer to save a login there (shared/autofill.ts). */
  private never: string[] = [];
  private readonly file: string;
  private readonly onChanged: () => void;
  private readonly sites: SiteLookup | null;

  constructor(options: { file: string; onChanged: () => void; sites?: SiteLookup }) {
    this.file = options.file;
    this.onChanged = options.onChanged;
    this.sites = options.sites ?? null;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as { entries?: unknown; never?: unknown } | null;
    if (Array.isArray(raw?.never)) this.never = [...new Set(raw.never.filter((h): h is string => typeof h === 'string').map(loginHost).filter(Boolean))].slice(0, 2000);
    if (!Array.isArray(raw?.entries)) return;
    this.entries = raw.entries
      .filter(
        (e): e is StoredEntry =>
          typeof e === 'object' && e !== null && typeof (e as StoredEntry).id === 'string' && typeof (e as StoredEntry).host === 'string' && typeof (e as StoredEntry).secret === 'string',
      )
      .map((e) => ({
        id: e.id,
        host: e.host,
        username: typeof e.username === 'string' ? e.username : '',
        ...(typeof e.account === 'string' && e.account ? { account: e.account.slice(0, USERNAME_MAX) } : {}),
        updatedAt: typeof e.updatedAt === 'number' ? e.updatedAt : 0,
        secret: e.secret,
        ...(e.insecure === true ? { insecure: true } : {}),
      }));
  }

  /**
   * Whether secrets can be encrypted. Assumed true until first use: on macOS the probe itself opens the Keychain, which
   * prompts when the app's code signature changed (dev build versus packaged build). A prompt at startup, before the user
   * touched passwords, would be a surprise; one when they save or fill a password is expected.
   */
  available(): boolean {
    return this.probed ?? true;
  }

  private probed: boolean | null = null;

  /** Opens the Keychain if needed and records the answer; call before encrypting or decrypting. */
  probe(): boolean {
    this.probed = sealsForReal(process.platform, safeStorage.isEncryptionAvailable(), process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null);
    return this.probed;
  }

  list(): PasswordEntry[] {
    return this.entries.map(shown).sort((a, b) => a.host.localeCompare(b.host) || a.username.localeCompare(b.username) || (a.account ?? '').localeCompare(b.account ?? ''));
  }

  /**
   * The logins to offer on a page, its own host's first (rules in password-match.ts). The sites of the page's host and
   * of every stored host are resolved first so hosts of one site match.
   */
  async forPage(pageUrl: string): Promise<Array<LoginMatch<PasswordEntry>>> {
    const sites = this.sites;
    if (sites) {
      let host = '';
      try {
        host = new URL(pageUrl).hostname;
      } catch {
        // no host: nothing matches below
      }
      const hosts = [...new Set([host, ...this.entries.map((e) => e.host)].filter(Boolean).map(loginHost))];
      await Promise.all(hosts.map((h) => sites.siteOf(h).catch(() => undefined)));
    }
    return this.forPageKnown(pageUrl);
  }

  /** `forPage` with only the sites resolved so far, for a count that cannot wait (the palette's). The page host's own logins are all included. */
  forPageKnown(pageUrl: string): Array<LoginMatch<PasswordEntry>> {
    const sites = this.sites;
    return loginsForPage(this.entries, pageUrl, sites ? (h) => sites.cached(h) : undefined).map(({ entry, exact }) => ({ entry: shown(entry), exact }));
  }

  /** Logins of this page's host withheld because the page is not https. */
  heldBack(pageUrl: string): number {
    return loginsHeldBack(this.entries, pageUrl);
  }

  hosts(): string[] {
    return [...new Set(this.entries.map((e) => e.host.toLowerCase().replace(/^www\./, '')))];
  }

  /** The decrypted logins stored under exactly this host, to tell a login seen in a form from stored ones. Never leaves the main process. */
  savedFor(host: string): Array<{ id: string; username: string; account: string; password: string }> {
    const clean = loginHost(host);
    const mine = this.entries.filter((e) => e.host === clean);
    if (mine.length === 0) return [];
    if (!this.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    return mine.map((e) => ({ id: e.id, username: e.username, account: e.account ?? '', password: safeStorage.decryptString(Buffer.from(e.secret, 'base64')) }));
  }

  isNever(host: string): boolean {
    return this.never.includes(loginHost(host));
  }

  neverList(): string[] {
    return [...this.never].sort();
  }

  /** Sets or clears "Never for This Site" (cleared from Settings). */
  async setNever(host: string, never: boolean): Promise<void> {
    const clean = loginHost(host);
    if (!clean) return;
    const had = this.never.includes(clean);
    if (had === never) return;
    this.never = never ? [...this.never, clean] : this.never.filter((h) => h !== clean);
    await this.persist();
    this.onChanged();
  }

  reveal(id: string): { username: string; account: string; password: string } | null {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return null;
    if (!this.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    return { username: entry.username, account: entry.account ?? '', password: safeStorage.decryptString(Buffer.from(entry.secret, 'base64')) };
  }

  /**
   * `insecure`: the login was typed on a non-https page that is not on this machine; saving it again on https clears it.
   * A login is unique per host, account and username: saving the same three again replaces its password.
   */
  async save(host: string, username: string, password: string, insecure = false, account = ''): Promise<PasswordEntry> {
    if (!this.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    const entry = this.put(host, username, password, insecure, account);
    if (!entry) throw new Error('That is not a site, such as github.com');
    await this.persist();
    this.onChanged();
    return shown(entry);
  }

  /** Many logins at once (an import): the file is written once and everyone is told once. How many were taken. */
  async saveAll(logins: ReadonlyArray<{ host: string; username: string; password: string; insecure: boolean }>): Promise<number> {
    if (logins.length === 0) return 0;
    if (!this.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    const taken = logins.filter((one) => this.put(one.host, one.username, one.password, one.insecure, '') !== null).length;
    await this.persist();
    this.onChanged();
    return taken;
  }

  /** Seals a login and puts it into the list, in place of the one with the same host, account and username; null for no site. */
  private put(host: string, username: string, password: string, insecure: boolean, account: string): StoredEntry | null {
    const cleanHost = loginHost(host);
    if (!isSite(cleanHost)) return null;
    const cleanAccount = account.trim().slice(0, USERNAME_MAX);
    const secret = safeStorage.encryptString(password).toString('base64');
    const existing = this.entries.find((e) => e.host === cleanHost && e.username === username && (e.account ?? '') === cleanAccount);
    const entry: StoredEntry = { id: existing?.id ?? randomUUID(), host: cleanHost, username, ...(cleanAccount ? { account: cleanAccount } : {}), secret, updatedAt: Date.now(), ...(insecure ? { insecure: true } : {}) };
    this.entries = existing ? this.entries.map((e) => (e.id === entry.id ? entry : e)) : [...this.entries, entry];
    return entry;
  }

  /** Replaces a login's password in place (an offered update), and fills in its username and account if it had none. */
  async update(id: string, username: string, password: string, account = ''): Promise<PasswordEntry | null> {
    const existing = this.entries.find((e) => e.id === id);
    if (!existing) return null;
    if (!this.probe()) throw new Error('Encryption is not available (Keychain access was denied)');
    const named = existing.username || username;
    const accountNow = existing.account || account.trim().slice(0, USERNAME_MAX);
    // With its new name it may duplicate a login stored under that name: the older one is removed.
    const twin = this.entries.find((e) => e.id !== id && e.host === existing.host && e.username === named && (e.account ?? '') === accountNow);
    const entry: StoredEntry = { ...existing, username: named, ...(accountNow ? { account: accountNow } : {}), secret: safeStorage.encryptString(password).toString('base64'), updatedAt: Date.now() };
    this.entries = this.entries.filter((e) => e !== twin).map((e) => (e.id === id ? entry : e));
    await this.persist();
    this.onChanged();
    return shown(entry);
  }

  /**
   * The user changed a stored login's site, username or account in Settings. The password is left as is (nothing is
   * decrypted). Refused when another login is stored under the same three.
   */
  async edit(id: string, change: { host: string; username: string; account: string }): Promise<PasswordEntry> {
    const existing = this.entries.find((e) => e.id === id);
    if (!existing) throw new Error('That saved password is gone');
    const host = loginHost(change.host);
    if (!isSite(host)) throw new Error('That is not a site, such as github.com');
    const username = change.username.trim().slice(0, USERNAME_MAX);
    const account = change.account.trim().slice(0, USERNAME_MAX);
    if (this.entries.some((e) => e.id !== id && e.host === host && e.username === username && (e.account ?? '') === account)) {
      throw new Error(`A password for ${username || '(no username)'} at ${host} is already saved`);
    }
    const entry: StoredEntry = { id: existing.id, host, username, ...(account ? { account } : {}), updatedAt: Date.now(), secret: existing.secret, ...(existing.insecure ? { insecure: true } : {}) };
    this.entries = this.entries.map((e) => (e.id === id ? entry : e));
    await this.persist();
    this.onChanged();
    return shown(entry);
  }

  async remove(id: string): Promise<void> {
    this.entries = this.entries.filter((e) => e.id !== id);
    await this.persist();
    this.onChanged();
  }

  /** Types the credential into the page's login form (the first visible password field and the text field before it). */
  async fill(contents: WebContents, id: string): Promise<boolean> {
    // Checked again against the page loaded now: the tab may have navigated since the list was drawn.
    const address = contents.getURL();
    if (!(await this.forPage(address)).some((match) => match.entry.id === id)) return false;
    if (contents.isDestroyed() || contents.getURL() !== address) return false;
    const credential = this.reveal(id);
    if (!credential) return false;
    const script = `(() => {
      const visible = (el) => el && el.offsetParent !== null;
      const pw = [...document.querySelectorAll('input[type="password"]')].find(visible) || document.querySelector('input[type="password"]');
      if (!pw) return false;
      const scope = pw.form || document;
      const fields = [...scope.querySelectorAll('input')].filter((el) => !['hidden', 'submit', 'button', 'checkbox', 'radio', 'password', 'file', 'image', 'reset'].includes(el.type));
      const before = fields.filter((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
      const words = (el) => el.name + ' ' + el.id + ' ' + el.autocomplete + ' ' + el.placeholder;
      const named = before.filter((el) => /user|email|login|account|name|id/i.test(words(el)));
      // Beside an account field (an account id, a tenant), the name is the other one.
      const user = named.find((el) => !/${ACCOUNT_HINT}/i.test(words(el)) || /user|email|login/i.test(words(el))) || named[0] || before[before.length - 1] || fields[0];
      const set = (el, value) => {
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (setter && setter.set) setter.set.call(el, value); else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set(user, ${JSON.stringify(credential.username)});
      const account = ${JSON.stringify(credential.account)};
      if (account) set(before.filter((el) => el !== user && /${ACCOUNT_HINT}/i.test(el.name + ' ' + el.id + ' ' + el.placeholder)).pop(), account);
      set(pw, ${JSON.stringify(credential.password)});
      pw.focus();
      return true;
    })()`;
    // Run in the frame that was just checked: if the page navigates meanwhile, the script is discarded with it and never
    // runs in the next page.
    const result: unknown = await contents.mainFrame.executeJavaScript(script, true);
    return result === true;
  }

  /** Reads what the user typed into the login form so it can be saved (the user asked for it). */
  async capture(contents: WebContents): Promise<{ host: string; username: string; password: string; insecure: boolean } | null> {
    const script = `(() => {
      const visible = (el) => el && el.offsetParent !== null;
      const pw = [...document.querySelectorAll('input[type="password"]')].find((el) => visible(el) && el.value) || [...document.querySelectorAll('input[type="password"]')].find((el) => el.value);
      if (!pw) return null;
      const scope = pw.form || document;
      const fields = [...scope.querySelectorAll('input')].filter((el) => !['hidden', 'submit', 'button', 'checkbox', 'radio', 'password', 'file', 'image', 'reset'].includes(el.type) && el.value);
      const before = fields.filter((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
      // A page that shows the name as text may still carry it in a hidden field it marked as the username.
      const hidden = [...scope.querySelectorAll('input[type="hidden"]')].find((el) => /(^|\\s)(username|email)(\\s|$)/i.test(el.getAttribute('autocomplete') || '') && el.value);
      const user = before[before.length - 1] || fields[0] || hidden;
      return { username: user ? String(user.value).slice(0, 200) : '', password: String(pw.value).slice(0, 500) };
    })()`;
    // The host is read before the form: a page that navigates meanwhile (a form just submitted) must not have its password
    // stored under the next page's host.
    const address = contents.getURL();
    let page: URL;
    try {
      page = new URL(address);
    } catch {
      return null;
    }
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return null;
    const result: unknown = await contents.mainFrame.executeJavaScript(script, true);
    if (contents.getURL() !== address) return null;
    if (typeof result !== 'object' || result === null) return null;
    const { username, password } = result as { username?: unknown; password?: unknown };
    if (typeof password !== 'string' || !password) return null;
    const host = loginHost(page.hostname);
    return { host, username: typeof username === 'string' ? username : '', password, insecure: page.protocol === 'http:' && !isLoopback(page.hostname) };
  }

  private persist(): Promise<void> {
    return writeJsonFileAtomic(this.file, { version: 1, entries: this.entries, ...(this.never.length ? { never: this.never } : {}) });
  }
}

/** Whether a host as `loginHost` gives it can be a site's: a name with a space or a quote in it matches no page. */
const isSite = (host: string): boolean => host !== '' && !/[\s<>"'`]/.test(host);

/** What the chrome page sees of a stored login: never its secret. */
function shown(entry: StoredEntry): PasswordEntry {
  return { id: entry.id, host: entry.host, username: entry.username, ...(entry.account ? { account: entry.account } : {}), updatedAt: entry.updatedAt };
}

export { generatePassword } from './password-gen.ts';
