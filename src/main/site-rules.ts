// The registrable site of a host (its eTLD+1: cloud.example for us-east-2.signin.console.cloud.example, alice.github.io for
// itself), by Chromium's public suffix list, the one Chrome's password manager matches logins with. Electron has no API
// for it, but Chromium refuses a cookie for a domain that is a public suffix, so the shortest domain of the host that
// accepts a cookie is its registrable site (site-names.ts). The probe cookies go into a dedicated in-memory session that
// never loads a page and is used for nothing else; each is removed at once.

import { session, type Session } from 'electron';
import { siteBy } from './site-names.ts';

export class SiteRules {
  private readonly known = new Map<string, string>();
  private ses: Session | null = null;

  /** The site, if already resolved (for rules that cannot wait). */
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
