// What a page and the network are told of the browser, in one form everywhere.
//
// Mozel is a Chromium browser, and a site that checks for a person (Cloudflare's Turnstile among
// them) compares what each part of the page says: the user agent of the top document, of a frame
// of another site (the check itself runs in one), of every kind of worker, and of the requests,
// with the brands the engine reports beside it. A part that disagrees reads as a script pretending
// to be a browser, and the check fails ("Verification failed").
//
// Electron gives a session's user agent to its pages' own documents and dedicated workers only. A
// frame of another site, a shared worker and a service worker are given the app's default, which
// names Electron and the app. So the default is the plain one too (main/sessions.ts), and every
// part says the same.
//
// The plain form is Chromium's own, as Chrome sends it: the engine's major version with the rest
// reduced to zeros, no token for Electron or Mozel. The brands are the engine's own (Chromium and
// the engine's grease entry), never another browser's. Electron does not send the client hints
// headers Chromium browsers send with them; Mozel adds the low-entropy three, made from what the
// engine tells pages, so the wire and the page agree. Pure.

import type { EngineHints } from './own-agent.ts';

/** The user agent without the tokens of Electron and the app, its Chrome version reduced as Chromium reduces it. */
export function plainUserAgent(ua: string): string {
  return ua
    .replace(/\sElectron\/\S+/gi, '')
    .replace(/\smozel\/\S+/gi, '')
    .replace(/Chrome\/(\d+)\.\d+\.\d+\.\d+/, 'Chrome/$1.0.0.0')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Whether Chromium sends client hints with a request to this address: secure origins and this machine only. */
export function sendsClientHints(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') return true;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') return false;
  const host = parsed.hostname;
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** A list of brands in the form of the `Sec-CH-UA` header. */
export function brandsHeader(brands: ReadonlyArray<{ brand: string; version: string }>): string {
  return brands.map((entry) => `"${entry.brand.replace(/["\\]/g, '')}";v="${entry.version.replace(/["\\]/g, '')}"`).join(', ');
}

/** The three hints Chromium sends with every request it sends hints with, from what the engine tells pages. */
export function lowEntropyHints(hints: Pick<EngineHints, 'brands' | 'mobile' | 'platform'>): Record<string, string> {
  return {
    'sec-ch-ua': brandsHeader(hints.brands),
    'sec-ch-ua-mobile': hints.mobile ? '?1' : '?0',
    'sec-ch-ua-platform': `"${hints.platform.replace(/["\\]/g, '')}"`,
  };
}

/**
 * The languages a session's requests ask for, as the list pages read in `navigator.languages`: well-formed tags,
 * each once. Electron weighs them into the header (`en-US,en-GB;q=0.9,…`). Empty when there is none to name.
 */
export function acceptLanguages(languages: readonly string[]): string {
  const seen: string[] = [];
  for (const tag of languages) {
    if (!/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) continue;
    if (!seen.some((known) => known.toLowerCase() === tag.toLowerCase())) seen.push(tag);
  }
  return seen.slice(0, 12).join(',');
}
