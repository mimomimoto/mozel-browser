// The keys of the hosts that have no program of their own (shared/host-keys.ts; decision 0009): kept encrypted with
// Electron's safeStorage, whose key lives in the macOS Keychain, in userData/host-keys.json, as the passwords are
// (main/passwords.ts). Each is used for its own host only, by the driver of that host, and never handed to a page. The
// Keychain is opened on first real use (a key saved, or the first request that needs one), never at start: a changed
// code signature makes macOS ask, and a question at start that nobody caused is a bad surprise.
//
// A key may instead live in one of the user's password managers (decision 0009): then only where it is (a reference, no
// secret) is kept here; the key is read with the manager's own program when it is first needed, and held in memory for
// as long as Mozel runs, until the host refuses it or the user keeps or forgets another.

import { HOST_EMAIL, HOST_KEY, HOST_KEY_VAULTS, KEYED_HOSTS, noHostKeys, type HostKeysView, type KeyedHost } from '../shared/host-keys.ts';
import { JIRA_SITE } from '../shared/jira.ts';
import { vaultAskProblem, type VaultAsk, type VaultId } from '../shared/vaults.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;

/** What encrypts: safeStorage in the app, a stand-in in tests. */
export interface HostKeyCrypt {
  available(): boolean;
  encrypt(text: string): string;
  decrypt(secret: string): string;
}

interface Kept {
  /** base64 of what `encrypt` gave; '' for a key read from a manager. */
  secret: string;
  email: string | null;
  /** Jira's site, the only host its token goes to. */
  site?: string | null;
  updatedAt: number;
  /** Where the key is in a password manager, instead of a secret here. */
  ref?: { vault: VaultId; reference: string };
}

export interface HostKeysDeps {
  file: string;
  crypt: HostKeyCrypt;
  /** Reads a value from a password manager (main/vaults.ts). */
  read?: (ask: VaultAsk) => Promise<{ ok: true; value: string } | { ok: false; message: string }>;
  changed?: (view: HostKeysView) => void;
  now?: () => number;
}

export class HostKeys {
  private readonly deps: HostKeysDeps;
  private kept: Partial<Record<KeyedHost, Kept>> = {};
  /** Keys read from a manager, for as long as Mozel runs. */
  private readonly cache = new Map<KeyedHost, string>();

  constructor(deps: HostKeysDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.deps.file)) as { keys?: unknown } | null;
    const keys = raw?.keys && typeof raw.keys === 'object' && !Array.isArray(raw.keys) ? (raw.keys as Record<string, unknown>) : {};
    this.kept = {};
    for (const host of KEYED_HOSTS) {
      const one = keys[host] as Partial<Kept> | undefined;
      if (!one || typeof one !== 'object') continue;
      const email = typeof one.email === 'string' && HOST_EMAIL.test(one.email) ? one.email : null;
      const updatedAt = typeof one.updatedAt === 'number' ? one.updatedAt : 0;
      const site = host === 'jira' && typeof one.site === 'string' && JIRA_SITE.test(one.site) ? one.site.toLowerCase() : null;
      const ref = one.ref;
      if (ref && typeof ref.reference === 'string' && HOST_KEY_VAULTS.includes(ref.vault) && vaultAskProblem({ vault: ref.vault, reference: ref.reference, extra: null, password: null }) === null) {
        this.kept[host] = { secret: '', email, site, updatedAt, ref: { vault: ref.vault, reference: ref.reference } };
      } else if (typeof one.secret === 'string' && one.secret !== '') {
        this.kept[host] = { secret: one.secret, email, site, updatedAt };
      }
    }
  }

  /** What the page may know: whether each is kept, Bitbucket's email, when, and from which manager where. */
  view(): HostKeysView {
    const view = noHostKeys();
    for (const host of KEYED_HOSTS) {
      const one = this.kept[host];
      if (one) view[host] = { kept: true, email: one.email, site: one.site ?? null, updatedAt: one.updatedAt, from: one.ref?.vault ?? null, reference: one.ref?.reference ?? null };
    }
    return view;
  }

  /** Keeps a host's key (and Bitbucket's email); throws with a sentence for the user. */
  async save(host: KeyedHost, key: string, email: string | null = null, site: string | null = null): Promise<HostKeysView> {
    const trimmed = key.trim();
    if (!HOST_KEY.test(trimmed)) throw new Error('A key is one word of letters, digits and signs, as the host gave it');
    const mail = this.mail(host, email);
    const where = this.site(host, site);
    if (!this.deps.crypt.available()) throw new Error('Encryption is not available (Keychain access was denied)');
    this.kept[host] = { secret: this.deps.crypt.encrypt(trimmed), email: mail, site: where, updatedAt: (this.deps.now ?? Date.now)() };
    this.cache.delete(host);
    await this.persist();
    return this.view();
  }

  /** Keeps where a host's key is in a password manager; nothing is read until the key is needed. */
  async saveReference(host: KeyedHost, vault: VaultId, reference: string, email: string | null = null, site: string | null = null): Promise<HostKeysView> {
    if (!HOST_KEY_VAULTS.includes(vault)) throw new Error('A key is read only from a manager that needs no password here');
    const where = reference.trim();
    const problem = vaultAskProblem({ vault, reference: where, extra: null, password: null });
    if (problem) throw new Error(problem);
    const mail = this.mail(host, email);
    const at = this.site(host, site);
    this.kept[host] = { secret: '', email: mail, site: at, updatedAt: (this.deps.now ?? Date.now)(), ref: { vault, reference: where } };
    this.cache.delete(host);
    await this.persist();
    return this.view();
  }

  async forget(host: KeyedHost): Promise<HostKeysView> {
    this.cache.delete(host);
    if (this.kept[host]) {
      delete this.kept[host];
      await this.persist();
    }
    return this.view();
  }

  /** The host refused the key: one read from a manager is read again next time (it may have been changed there). */
  refused(host: KeyedHost): void {
    this.cache.delete(host);
  }

  /** The key itself, for its host's driver only; null when none is kept. Throws with a sentence when it cannot be had. */
  async get(host: KeyedHost): Promise<{ key: string; email: string | null; site: string | null } | null> {
    const one = this.kept[host];
    if (!one) return null;
    const site = one.site ?? null;
    if (one.ref) {
      const held = this.cache.get(host);
      if (held !== undefined) return { key: held, email: one.email, site };
      if (!this.deps.read) throw new Error('No password manager can be read here');
      const read = await this.deps.read({ vault: one.ref.vault, reference: one.ref.reference, extra: null, password: null });
      if (!read.ok) throw new Error(read.message);
      const key = read.value.trim();
      if (!HOST_KEY.test(key)) throw new Error('What the password manager holds there is not a key (one word of letters, digits and signs)');
      // Still the same place: a forget or another key while the manager was asked does not take this answer.
      if (this.kept[host] === one) this.cache.set(host, key);
      return { key, email: one.email, site };
    }
    if (!this.deps.crypt.available()) throw new Error('Encryption is not available (Keychain access was denied)');
    return { key: this.deps.crypt.decrypt(one.secret), email: one.email, site };
  }

  private mail(host: KeyedHost, email: string | null): string | null {
    const mail = (host === 'bitbucket' || host === 'jira') && email !== null && email.trim() !== '' ? email.trim() : null;
    if (mail !== null && !HOST_EMAIL.test(mail)) throw new Error('That is not an email address');
    // Jira's token works only with the email of the Atlassian account that made it.
    if (host === 'jira' && mail === null) throw new Error('Jira needs the Atlassian account’s email with its API token');
    return mail;
  }

  /** Jira's site: its name under atlassian.net (the token goes there only); none for the other hosts. */
  private site(host: KeyedHost, site: string | null): string | null {
    if (host !== 'jira') return null;
    const name = (site ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, '');
    if (!JIRA_SITE.test(name)) throw new Error('Jira’s site is its name under atlassian.net (acme.atlassian.net)');
    return name;
  }

  private async persist(): Promise<void> {
    await writeJsonFileAtomic(this.deps.file, { version: VERSION, keys: this.kept });
    this.deps.changed?.(this.view());
  }
}
