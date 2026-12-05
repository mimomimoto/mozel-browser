// One request of a host's API with the user's key (Bitbucket, GitCafe, Linear; decision 0009): through Chromium's
// network (the system's proxy and certificates, as pages have them), on Mozel's own service session, with no cookie
// and nothing from a cache. The key travels in a header, so a redirect is followed only to the same origin, with no
// name or password in its address, and a write only on 307 or 308 (which keep the method); anything else is refused
// before it is sent on (`fetch` would carry the bearer token to any redirect target). Electron's own `fetch` does not
// say where it was sent on to (main/store-fetch.ts), so `net.request` looks at each hop.

import { net, type Session } from 'electron';
import { mayFollow } from '../shared/host-keys.ts';

export interface HostCall {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  /** JSON text, sent as application/json. */
  body?: string;
}

export interface HostAnswer {
  status: number;
  text: string;
}

/** Sends one call (the app's is `hostSender`; tests give their own). Throws with a sentence for the user. */
export type HostSend = (call: HostCall) => Promise<HostAnswer>;

const MAX_HOPS = 5;
const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 30_000;

export function hostSender(session: () => Session, name: string): HostSend {
  return (call) =>
    new Promise((resolve, reject) => {
      if (!call.url.startsWith('https://')) {
        reject(new Error(`${name} is reached over https only`));
        return;
      }
      const request = net.request({ method: call.method, url: call.url, session: session(), redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store' });
      for (const [header, value] of Object.entries(call.headers)) request.setHeader(header, value);
      if (call.body !== undefined) request.setHeader('Content-Type', 'application/json');
      let hops = 0;
      let at = call.url;
      let settled = false;
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.abort();
        reject(new Error(message));
      };
      // Read by `fail` only from the callbacks below, when it has its value.
      const timer = setTimeout(() => fail(`${name} did not answer in time`), TIMEOUT_MS);
      request.on('redirect', (status, _method, redirectUrl) => {
        hops += 1;
        if (hops > MAX_HOPS) fail(`${name} sent the request on too many times`);
        else if (!mayFollow(at, redirectUrl, call.method, status)) fail(`${name} sent the request on elsewhere; your key was not sent with it`);
        else {
          at = new URL(redirectUrl, at).href;
          request.followRedirect();
        }
      });
      request.on('response', (response) => {
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_BYTES) fail(`${name} answered more than Mozel reads`);
          else chunks.push(chunk);
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') });
        });
        response.on('error', () => fail(`${name}’s answer broke off`));
      });
      request.on('error', (error) => fail(`${name} could not be reached (${error.message})`));
      request.end(call.body);
    });
}
