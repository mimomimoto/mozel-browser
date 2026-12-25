// A server that asks for a name and a password by itself, before it sends the page (HTTP sign-in: a router, a staging
// site, a build server), or a proxy that does: which of a page's requests the user is asked about, and the two cards,
// the name and then the password. What is typed goes to that server alone and is kept nowhere but in the engine's memory,
// until Mozel quits or the private space closes. Pure.

import type { AskWords, Question } from './ask.ts';
import { displayHost } from './url.ts';
import { secureOrigin } from './webauthn.ts';

export interface HttpAsk {
  /** Who asks: the site as the address field names it, or the proxy's host and port. */
  who: string;
  proxy: boolean;
  /** What was typed was not accepted. */
  again: boolean;
  /** What is typed crosses the network as it is, for anyone on the way to read. */
  open: boolean;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

/**
 * The question a request is worth, or null: then the server's refusal is the answer. A proxy's, and one of the site the
 * tab is at or on its way to (`page`). A picture or a frame of another site that asks would look like the page asking,
 * and the user's password for the one would go to the other.
 */
export function httpAskOf(request: { url: string; firstAuthAttempt: boolean }, info: { isProxy: boolean; scheme: string; host: string; port: number }, page: string): HttpAsk | null {
  const again = !request.firstAuthAttempt;
  if (info.isProxy) return { who: `${info.host}:${info.port}`, proxy: true, again, open: false };
  const host = hostOf(request.url);
  if (host === '' || host !== hostOf(page)) return null;
  return { who: displayHost(request.url), proxy: false, again, open: info.scheme.toLowerCase() === 'basic' && !secureOrigin(new URL(request.url).origin) };
}

const titleOf = (ask: HttpAsk): AskWords => [ask.proxy ? 'Sign in to the proxy ' : 'Sign in to ', { site: ask.who.slice(0, 80) }];
const LENGTH = 128;

export function httpNameQuestion(ask: HttpAsk): Question {
  return {
    kind: 'offer',
    raised: 'page',
    icon: 'key',
    title: titleOf(ask),
    detail: [ask.proxy ? 'It asks for a user name and a password before it lets anything through.' : 'The server asks for a user name and a password before it sends the page.'],
    note: ask.open ? 'This connection is not encrypted: others on the network can read what you type.' : null,
    remember: null,
    field: { label: 'User name', secret: false, minLength: 1, maxLength: LENGTH, error: ask.again ? 'That name or password was not accepted.' : null },
    actions: [
      { id: 'cancel', label: 'Cancel', role: 'out' },
      { id: 'next', label: 'Continue', role: 'go' },
    ],
    start: 'go',
  };
}

export function httpPasswordQuestion(ask: HttpAsk, name: string): Question {
  return {
    ...httpNameQuestion(ask),
    detail: ['The password of ', { site: name }, '.'],
    field: { label: 'Password', secret: true, minLength: 0, maxLength: LENGTH, error: null },
    actions: [
      { id: 'cancel', label: 'Cancel', role: 'out' },
      { id: 'sign-in', label: 'Sign In', role: 'go' },
    ],
  };
}
