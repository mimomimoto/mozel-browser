// Address field helpers shared by main (resolution, policy) and the renderer (display).

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?(\/.*)?$/i;
const LOCALHOST_RE = /^localhost(:\d+)?(\/.*)?$/i;

/** The only search engine. Words typed in the address field or the palette go here. */
export const DEFAULT_SEARCH_TEMPLATE = 'https://www.google.com/search?q=%s';

export interface SearchEngine {
  id: string;
  name: string;
  template: string;
}

export const SEARCH_ENGINE: SearchEngine = { id: 'google', name: 'Google', template: DEFAULT_SEARCH_TEMPLATE };

/** The search engine's home page, from its template. */
export function searchHome(searchTemplate = DEFAULT_SEARCH_TEMPLATE): string {
  try {
    const url = new URL(searchTemplate.replace('%s', ''));
    if (url.protocol === 'https:' || url.protocol === 'http:') return `${url.origin}/`;
  } catch {
    // Not an address: fall back to the default engine's home.
  }
  return `${new URL(DEFAULT_SEARCH_TEMPLATE.replace('%s', '')).origin}/`;
}

/**
 * Turns what the user typed into a URL. Anything that does not look like a host or a URL becomes a search query. The
 * scheme policy lives in main.
 */
export function resolveAddressInput(raw: string, searchTemplate = DEFAULT_SEARCH_TEMPLATE): string {
  const input = raw.trim();
  if (input === '') return '';
  if (input === 'about:blank') return input;
  if (SCHEME_RE.test(input)) {
    // "localhost:3000" has a scheme-like prefix but is a host with a port.
    if (LOCALHOST_RE.test(input)) return `http://${input}`;
    if (/^https?:\/\//i.test(input) || !/^https?:/i.test(input)) return input;
    return `${input.slice(0, input.indexOf(':'))}://${input.slice(input.indexOf(':') + 1).replace(/^\/*/, '')}`;
  }
  if (/\s/.test(input)) return searchUrl(input, searchTemplate);
  if (LOCALHOST_RE.test(input) || IPV4_RE.test(input)) return `http://${input}`;
  if (HOST_RE.test(input)) return `https://${input}`;
  return searchUrl(input, searchTemplate);
}

export function searchUrl(query: string, template = DEFAULT_SEARCH_TEMPLATE): string {
  return template.replace('%s', encodeURIComponent(query));
}

/**
 * The origin of the web page that made a `blob:` address (`URL.createObjectURL`: a file or a page a script put together).
 * Null for any other address, and for one made by a page that has no origin of its own (`blob:null/…`) or is no web page.
 */
export function blobMaker(url: string): string | null {
  if (!/^blob:https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Host for the unfocused address field: for what a page made itself, that page's. IDN hosts stay in ASCII (punycode) on purpose. */
export function displayHost(url: string): string {
  try {
    const u = new URL(blobMaker(url) ?? url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      const host = u.host; // ASCII; "xn--" labels stay visible
      return u.protocol === 'http:' ? `http://${host}` : host;
    }
    if (u.protocol === 'about:') return url;
    // A file of this Mac (main/pages.ts): its name. The key it is served under says nothing to anyone.
    if (u.protocol === 'mozel-page:') return decodeURIComponent(u.pathname.split('/').at(-1) ?? '').slice(0, 200) || url;
    return `${u.protocol}${u.pathname.slice(0, 40)}`;
  } catch {
    return url;
  }
}

/** The file an address names (`report.pdf`, `notes.txt`): what a page without a title of its own is called. Null for a page of a site. */
export function fileNameOf(url: string): string | null {
  try {
    const { protocol, pathname } = new URL(url);
    const file = decodeURIComponent(pathname.split('/').at(-1) ?? '').trim();
    if (!/\S\.[a-z0-9]{1,8}$/i.test(file) || (/^https?:$/.test(protocol) && /\.(html?|php|aspx?|jsp|cgi)$/i.test(file))) return null;
    return file.slice(0, 200);
  } catch {
    return null;
  }
}

export function originOf(url: string): string {
  try {
    const u = new URL(blobMaker(url) ?? url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
    return u.protocol;
  } catch {
    return 'unknown';
  }
}

export function schemeOf(url: string): string | null {
  const m = SCHEME_RE.exec(url);
  return m ? m[0].slice(0, -1).toLowerCase() : null;
}

/**
 * Whether a saved login exists for the page's site, from the hosts main lists: the page's host, a host under it, or one
 * it is under; a leading "www." is ignored. Main decides again what is filled.
 */
export function hasSavedLogin(url: string, hosts: readonly string[]): boolean {
  if (hosts.length === 0) return false;
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return false;
  }
  return host !== '' && hosts.some((saved) => saved === host || host.endsWith(`.${saved}`) || saved.endsWith(`.${host}`));
}
