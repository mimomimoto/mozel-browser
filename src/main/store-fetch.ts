// Fetches one file for Mozel itself (an extension from the store, the store's word on newer
// versions): with nothing of the user's sent along, to an address that is allowed at every
// step, and no more of it kept than the caller takes. Electron's own `fetch` does not say where
// a request was sent on to (on Electron 45 the answer's address is empty), so each redirect is
// looked at here before it is followed.

import { net, type Session } from 'electron';

const MAX_HOPS = 5;

/**
 * The bytes at `url`. `allowed` is asked about the address itself and about every address the
 * request is sent on to. Throws with a sentence for the user.
 */
export function fetchBounded(
  session: Session,
  url: string,
  maxBytes: number,
  allowed: (address: string) => boolean,
  /** Whose answer it is, for the sentences: the store's where nothing is said. */
  names: { who: string; nothing: string } = { who: 'The store', nothing: 'The store has no such extension for this version of Mozel' },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (!allowed(url)) {
      reject(new Error('Only https is fetched'));
      return;
    }
    // No cookies of any session, nothing from a cache, and no redirect followed unseen.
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
        // The update service answers 204 with nothing for an id it does not have (or not for this Chromium).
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
