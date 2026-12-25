// Which saved logins belong on a page. Pure (no Electron), so the rules are unit-tested.

/**
 * Whether a tab may have a saved login filled in, or a login read from it to be saved: only the user's own web tabs. A
 * tab lent to an agent is excluded because the agent reads its page, clicks in it and may run scripts there, so a
 * password put into it is exposed to the agent. The same rule decides whether autofill watches a tab (autofill.ts).
 */
export function holdsLogins(item: { kind: string; agent?: unknown } | undefined): boolean {
  return item?.kind === 'web' && item.agent == null;
}

export interface LoginRecord {
  id: string;
  host: string;
  username: string;
  /** The account field value beside the username, for sign-ins that ask for one. */
  account?: string;
  /** Saved on a non-https page. Only such logins are offered on an http page. */
  insecure?: boolean;
}

export interface LoginMatch<T extends LoginRecord> {
  entry: T;
  /** Whether the login's host is the page's own (ignoring www.). False: another host of the same site (login.example.com for example.com, us-west-2.signin.console.cloud.example for us-east-2.signin.console.cloud.example). */
  exact: boolean;
}

const bare = (host: string): string => host.toLowerCase().replace(/^www\./, '');
const isAddress = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');

/** Loopback counts as secure, as in other browsers: nobody on the network sits in between. */
export function isLoopback(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]';
}

/** The host a login is stored under: lower case, without scheme, user, path, port or "www.". */
export function loginHost(input: string): string {
  const rest = input.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  const host = rest.split(/[/?#]/)[0]!.replace(/^[^@]*@/, '');
  // An IPv6 literal keeps its brackets; everything else loses its port.
  return (host.startsWith('[') ? host.replace(/\]:\d+$/, ']') : host.replace(/:\d+$/, '')).replace(/^www\./, '');
}

/**
 * How many logins of the page's own host are withheld because the page is not https, so the caller can explain why it
 * offers none instead of looking empty.
 */
export function loginsHeldBack(entries: readonly LoginRecord[], pageUrl: string): number {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return 0;
  }
  if (url.protocol !== 'http:' || isLoopback(url.hostname)) return 0;
  const host = bare(url.hostname);
  return entries.filter((entry) => !entry.insecure && bare(entry.host) === host).length;
}

/** Like Chrome, Mozel excludes google.com from public-suffix sibling matching: its hosts serve too many unrelated things. */
const NO_SIBLINGS = new Set(['google.com']);

/**
 * The logins to offer on the page at `pageUrl`, its own host's first.
 * - Only web pages have logins; an address that does not parse has none.
 * - A login saved on https is never offered on an http page, since anyone on the network can rewrite such a page.
 *   Loopback is exempt. A login saved on http is offered on both.
 * - Another host of the same site is offered, marked not exact: one nested under the other by name (login.example.com
 *   and example.com), and, when `siteOf` knows both, any host of the same registrable site by the public suffix list
 *   (us-east-2.signin.console.cloud.example and us-west-2.signin.console.cloud.example), as Chrome matches them. Nothing is related
 *   across a public suffix (alice.github.io and bob.github.io): on hosts that give each customer its own name that is
 *   another party, so the caller says whose login it is and never fills one without the user choosing it. IP addresses
 *   (1.2.3.4) and bare names match exactly only.
 */
export function loginsForPage<T extends LoginRecord>(entries: readonly T[], pageUrl: string, siteOf?: (host: string) => string | undefined): Array<LoginMatch<T>> {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return [];
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return [];
  const host = bare(url.hostname);
  if (!host) return [];
  const insecurePage = url.protocol === 'http:' && !isLoopback(url.hostname);
  const out: Array<LoginMatch<T>> = [];
  for (const entry of entries) {
    const stored = bare(entry.host);
    const exact = stored === host;
    const named = stored.includes('.') && host.includes('.') && !isAddress(stored) && !isAddress(host);
    const pageSite = siteOf?.(host);
    const storedSite = siteOf?.(stored);
    const bySuffix = pageSite !== undefined && storedSite !== undefined;
    const nested = host.endsWith(`.${stored}`) || stored.endsWith(`.${host}`);
    // With the suffix list available, a nested host counts only within one site (github.io does not match alice.github.io).
    const sameSite = bySuffix && pageSite === storedSite && pageSite.includes('.') && (nested || !NO_SIBLINGS.has(pageSite));
    const related = !exact && named && (bySuffix ? sameSite : nested);
    if (!exact && !related) continue;
    if (insecurePage && !entry.insecure) continue;
    out.push({ entry, exact });
  }
  return out.sort((a, b) => Number(b.exact) - Number(a.exact) || a.entry.host.localeCompare(b.entry.host) || a.entry.username.localeCompare(b.entry.username));
}
