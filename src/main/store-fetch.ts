// Fetches one file for Mozel itself (an extension from the store, the store's update answer) with no cookies,
// no cache, and every redirect checked against `allowed`. Electron's `fetch` reports an empty final address on
// Electron 45, so redirects are followed by hand with `net.request`.

import { net, type Session } from 'electron';

const MAX_HOPS = 5;

/** The bytes at `url`. `allowed` is checked for the address and every redirect target. Throws with a user-facing sentence. */
export function fetchBounded(
  session: Session,
  url: string,
  maxBytes: number,
  allowed: (address: string) => boolean,
  /** Names used in the error sentences. */
  names: { who: string; nothing: string } = { who: 'The store', nothing: 'The store has no such extension for this version of Mozel' },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (!allowed(url)) {
      reject(new Error('Only https is fetched'));
      return;
    }
    const request = net.request({ url, session, redirect: 'manual', useSessionCookies: false, cache: 'no-store' });
    let hops = 0;
    let settled = false;
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      request.abort();
      reject(new Error(message));
    };
    request.on('redirect', (_status, _method, redirectUrl) => {
      hops += 1;
      if (hops > MAX_HOPS) fail(`${names.who} sent the request on too many times`);
      else if (!allowed(redirectUrl)) fail(`${names.who} sent the request on to somewhere that is not https`);
      else request.followRedirect();
    });
    request.on('response', (response) => {
      if (response.statusCode === 204) {
        // The update service answers 204 with no body for an unknown id (or one not built for this Chromium).
        fail(names.nothing);
        return;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        fail(`${names.who} answered ${response.statusCode}`);
        return;
      }
      const declared = Number([response.headers['content-length']].flat()[0] ?? 0);
      if (declared > maxBytes) {
        fail('The file is larger than Mozel takes');
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > maxBytes) fail('The file is larger than Mozel takes');
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (settled) return;
        settled = true;
        if (total === 0) reject(new Error(names.nothing));
        else resolve(Buffer.concat(chunks));
      });
      response.on('error', () => fail(`${names.who}: the answer broke off`));
    });
    request.on('error', (error) => fail(`${names.who} could not be reached (${error.message})`));
    request.end();
  });
}
