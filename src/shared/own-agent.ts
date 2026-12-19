// The user agent Mozel sends.
//
// Pages get Chrome's own form of user agent, without the Electron and Mozel tokens: sites sort browsers by that string,
// and some turn an unknown one away. Google's sign-in is the exception: Google refuses a browser that claims to be
// Chrome and is not (measured), and is reported to accept one that names itself. So on these hosts Mozel sends
// Electron's user agent with the Electron and Mozel tokens. Nothing is hidden or made up: whether an Electron browser
// may sign in is Google's decision. The alternatives other Electron browsers use (a Firefox user agent, removing the
// Chrome token or version) state something false, so Mozel does not use them.

/** The hosts of Google's sign-in, matched exactly. */
export const OWN_AGENT_HOSTS: readonly string[] = ['accounts.google.com', 'accounts.youtube.com'];

/** Whether a page at this address gets Electron's own user agent. */
export function saysWhatItIs(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && OWN_AGENT_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * The engine's own brand and platform client hints, in the form the DevTools protocol takes them. Setting a user agent
 * through the protocol blanks them unless they are given; with these a sign-in page reads what a plain Electron window
 * would send (measured: an empty brand list without them, the engine's two brands with them).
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

/** Run in Mozel's own page, whose user agent is untouched, to read the engine's client hints. */
export const ENGINE_HINTS_SCRIPT = `(async () => (navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'wow64']) : null))()`;

/** The answer as data: every part of the expected type and a sane length, or null. */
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
