// The registrable site of a host (its eTLD+1: amazon.com for us-east-2.signin.aws.amazon.com,
// alice.github.io for itself), by Chromium's own public suffix list, the one Chrome's password
// manager matches logins with. Electron offers no call for it, but Chromium refuses a cookie for a
// domain that is a public suffix: the shortest domain of the host that a cookie may be set for is
// its registrable site (main/site-names.ts). The cookies go into a session of their own, in memory,
// that never loads a page and is asked nothing else; each is taken out again at once.

import { session, type Session } from 'electron';
import { siteBy } from './site-names.ts';

export class SiteRules {
  private readonly known = new Map<string, string>();
  private ses: Session | null = null;

  /** The site, if it was worked out before (for rules that cannot wait). */
  cached(host: string): string | undefined {
    return this.known.get(host.trim().toLowerCase());
  }

  async siteOf(host: string): Promise<string> {
    const clean = host.trim().toLowerCase();
    const hit = this.known.get(clean);
    if (hit !== undefined) return hit;
    const site = await siteBy(clean, (h, domain) => this.accepts(h, domain));
    if (this.known.size > 5000) this.known.clear();
    this.known.set(clean, site);
    return site;
  }

  private async accepts(host: string, domain: string): Promise<boolean> {
    this.ses ??= session.fromPartition('site-rules');
    const url = `https://${host}/`;
    try {
      await this.ses.cookies.set({ url, domain: `.${domain}`, name: 's', value: '1' });
    } catch {
      return false;
    }
    await this.ses.cookies.remove(url, 's').catch(() => undefined);
    return true;
  }
}
