// What pages and the network are told about the browser, in one form everywhere. Pure.
//
// Bot checks (Cloudflare's Turnstile among them) compare the user agent of the top document, cross-site frames,
// every kind of worker and the requests, and the brands the engine reports. A mismatch fails the check.
// Electron applies a session's user agent only to its pages' documents and dedicated workers; cross-site frames,
// shared workers and service workers get the app default, which names Electron. So the default is set to the plain
// form too (main/sessions.ts).
//
// The plain form is Chrome's: the engine's major version with the rest zeroed, no Electron or Mozel token. Brands
// are the engine's own. Electron does not send client hints headers, so Mozel adds the three low-entropy ones from
// what the engine tells pages.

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
