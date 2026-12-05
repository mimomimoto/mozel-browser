// Keys for the hosts that have no program of their own to speak through (decision 0009): Bitbucket's token, GitCafe's
// token, Linear's API key, Jira's API token (with its site and email). Main keeps them encrypted (main/host-keys.ts);
// the page only ever learns whether one is kept, and Bitbucket's email, which is no secret. A key may instead be where
// it is in one of the user's password managers (decision 0009): then that place is kept, and the key read from the manager
// when it is first needed, held in memory only. Pure.

import type { VaultId } from './vaults.ts';

export type KeyedHost = 'bitbucket' | 'gitcafe' | 'linear' | 'jira';
export const KEYED_HOSTS: readonly KeyedHost[] = ['bitbucket', 'gitcafe', 'linear', 'jira'];

/** What the page is told of one host's key. */
export interface HostKeyView {
  kept: boolean;
  /** Bitbucket's API token goes with the Atlassian account's email (null: the token is an access token of its own). */
  email: string | null;
  /** Jira's site (acme.atlassian.net), which the token is for; null for the other hosts. */
  site: string | null;
  updatedAt: number | null;
  /** Read from a password manager: which one, and where (no secret); null for a key kept here. */
  from: VaultId | null;
  reference: string | null;
}

/**
 * The managers a key may be read from: those that read without a password given on the card (KeePassXC needs its
 * database's, a locked Bitwarden its master password, each time).
 */
export const HOST_KEY_VAULTS: readonly VaultId[] = ['op', 'pass', 'dl', 'lpass', 'keychain'];

export type HostKeysView = Record<KeyedHost, HostKeyView>;

/** A key goes into a header: printable ASCII and no space, as T3 Code holds them (a value that is not would throw with the key in the message). */
export const HOST_KEY = /^[\x21-\x7e]{8,2000}$/;
/** An email for Basic authentication: no colon (it would split the pair) and no space. */
export const HOST_EMAIL = /^[^\s:@]{1,128}@[^\s:@]{1,125}$/;

/** What each host's key is called where it is entered. */
export const HOST_KEY_WORDS: Record<KeyedHost, { name: string; key: string }> = {
  bitbucket: { name: 'Bitbucket', key: 'API token or access token' },
  gitcafe: { name: 'GitCafe', key: 'Token' },
  linear: { name: 'Linear', key: 'Personal API key' },
  jira: { name: 'Jira', key: 'API token' },
};

/** Nothing kept: what the page is told before main has answered. */
export function noHostKeys(): HostKeysView {
  const none = (): HostKeyView => ({ kept: false, email: null, site: null, updatedAt: null, from: null, reference: null });
  return { bitbucket: none(), gitcafe: none(), linear: none(), jira: none() };
}

/** Whether a redirect may be followed with the key: the same origin, no credentials in it, and a write only where it keeps its method. */
export function mayFollow(from: string, to: string, method: string, status: number): boolean {
  let source: URL;
  let target: URL;
  try {
    source = new URL(from);
    target = new URL(to, from);
  } catch {
    return false;
  }
  if (target.protocol !== 'https:' || target.origin !== source.origin || target.username !== '' || target.password !== '') return false;
  return method === 'GET' || status === 307 || status === 308;
}
