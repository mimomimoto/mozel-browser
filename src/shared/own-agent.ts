// Where Mozel says what it is.
//
// Everywhere, a page is told Chrome's own form of user agent, without the two tokens that name
// Electron and Mozel: sites sort browsers by that string, and some turn an unknown one away. On
// Google's sign-in it is the other way round. Google refuses a browser that says it is Chrome
// and is not (measured), and its sign-in is reported to accept
// one that says what it is: another Electron app found so in October 2026 and sends Electron's
// own user agent to exactly these hosts (github.com/aurigax-ai/ostia, issue 669).
//
// So on these hosts Mozel sends the user agent Electron gives it, with the Electron and Mozel
// tokens in it. Nothing is hidden from Google by this, and nothing is made up: whether a
// browser built on Electron may sign in is Google's to decide, with the facts before it. The
// other ways that open-source Electron browsers take on the same host (a Firefox user agent; a
// user agent with the Chrome token or its version taken out) say something that is not so, and
// Mozel does not take them.

/** The hosts of Google's sign-in, exactly. */
export const OWN_AGENT_HOSTS: readonly string[] = ['accounts.google.com', 'accounts.youtube.com'];

/** The same as patterns for a session's request filter. */
export const OWN_AGENT_URLS: readonly string[] = OWN_AGENT_HOSTS.map((host) => `https://${host}/*`);

/** Whether a page at this address is told Electron's own user agent. */
export function saysWhatItIs(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && OWN_AGENT_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * What the engine itself says of its brand and platform beside the user agent (the client
 * hints), in the form the DevTools protocol takes them. Setting a user agent through the
 * protocol blanks them unless they are given; given as the engine has them, a sign-in page
 * reads exactly what a plain Electron window would tell it (measured: an empty list of brands
 * without this, the engine's own two with it).
 */
export interface EngineHints {
  brands: Array<{ brand: string; version: string }>;
  fullVersionList: Array<{ brand: string; version: string }>;
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness: string;
  wow64: boolean;
}

/** Asked of Mozel's own page, which has the engine's user agent untouched: what the engine says of itself. */
export const ENGINE_HINTS_SCRIPT = `(async () => (navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'wow64']) : null))()`;

/** The answer read as data: every part of the expected kind and of a sane length, or nothing at all. */
export function engineHints(raw: unknown): EngineHints | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const text = (part: unknown, most: number): string | null => (typeof part === 'string' && part.length <= most ? part : null);
  const list = (part: unknown): Array<{ brand: string; version: string }> | null => {
    if (!Array.isArray(part) || part.length === 0 || part.length > 8) return null;
    const out: Array<{ brand: string; version: string }> = [];
    for (const entry of part as unknown[]) {
      if (typeof entry !== 'object' || entry === null) return null;
      const brand = text((entry as Record<string, unknown>)['brand'], 60);
      const version = text((entry as Record<string, unknown>)['version'], 40);
      if (brand === null || brand === '' || version === null || version === '') return null;
      out.push({ brand, version });
    }
    return out;
  };
  const brands = list(value['brands']);
  const fullVersionList = list(value['fullVersionList']);
  const platform = text(value['platform'], 40);
  const platformVersion = text(value['platformVersion'], 40);
  const architecture = text(value['architecture'], 20);
  const model = text(value['model'], 60);
  const bitness = text(value['bitness'], 8);
  if (!brands || !fullVersionList || !platform || platformVersion === null || architecture === null || model === null || bitness === null) return null;
  if (typeof value['mobile'] !== 'boolean' || typeof value['wow64'] !== 'boolean') return null;
  return { brands, fullVersionList, platform, platformVersion, architecture, model, mobile: value['mobile'], bitness, wow64: value['wow64'] };
}
