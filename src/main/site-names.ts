// The pure half of main/site-rules.ts (no Electron), so that the rule is unit-tested: the domains a
// host's registrable site could be, and the first of them that Chromium takes.

const isAddress = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':');

/** The domains a host's site could be, shortest first (example.com, then www.example.com), or none for an address or a bare name. */
export function siteCandidates(host: string): string[] {
  const clean = host.trim().toLowerCase().replace(/\.$/, '');
  if (!clean || isAddress(clean) || !clean.includes('.')) return [];
  const labels = clean.split('.');
  if (labels.some((label) => label === '')) return [];
  const out: string[] = [];
  for (let n = 2; n <= labels.length; n += 1) out.push(labels.slice(-n).join('.'));
  return out;
}

/**
 * The site of `host`: the first candidate `accepts` takes, the host itself when none does (an
 * address, a bare name, a host that is a public suffix).
 */
export async function siteBy(host: string, accepts: (host: string, domain: string) => Promise<boolean>): Promise<string> {
  const clean = host.trim().toLowerCase().replace(/\.$/, '');
  for (const domain of siteCandidates(clean)) if (await accepts(clean, domain)) return domain;
  return clean;
}
