// The one GET of a dashboard's feed (main/widget-sources.ts `web`), apart from the readers so that their tests need no
// Electron.

import { net, type Session } from 'electron';
import { FEED_MAX, type SourceDeps } from './widget-sources.ts';

/**
 * One GET of a feed for a `web` source (docs/SECURITY.md, "The dashboard's sources"): Chromium's network on Mozel's own
 * service session (in memory, no page in it), no cookie, no credential, nothing from a cache; no header but the ones given
 * (If-None-Match); a redirect followed only on https within the same host, five at most; 4 MB and 20 seconds at most.
 * `devBase` (a build from source under test only) sends every address to a local server in its place.
 */
export function feedFetcher(session: () => Session, devBase: string | null): SourceDeps['fetch'] {
  return (address, headers) =>
    new Promise((resolve, reject) => {
      const asked = new URL(address);
      const url = devBase ? `${devBase}${asked.pathname}${asked.search}` : address;
      if (!devBase && asked.protocol !== 'https:') {
        reject(new Error('Feeds are fetched over https only'));
        return;
      }
      const request = net.request({ method: 'GET', url, session: session(), redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store' });
      for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
      let hops = 0;
      let settled = false;
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.abort();
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail(`${asked.hostname} did not answer in time`), 20_000);
      request.on('redirect', (_status, _method, to) => {
        hops += 1;
        let next: URL | null;
        try {
          next = new URL(to, url);
        } catch {
          next = null;
        }
        if (hops > 5 || !next || (!devBase && (next.protocol !== 'https:' || next.hostname !== asked.hostname))) fail(`${asked.hostname} sent the request elsewhere; it was not followed`);
        else request.followRedirect();
      });
      request.on('response', (response) => {
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > FEED_MAX) fail(`${asked.hostname} sent more than ${FEED_MAX / 1024 / 1024} MB`);
          else chunks.push(chunk);
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const tag = response.headers['etag'];
          resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8'), etag: typeof tag === 'string' ? tag : Array.isArray(tag) ? (tag[0] ?? null) : null, bytes: total });
        });
        response.on('error', () => fail(`${asked.hostname}’s answer broke off`));
      });
      request.on('error', (error) => fail(`${asked.hostname} could not be reached (${error.message})`));
      request.end();
    });
}
