// The words for a page that could not be loaded or whose process ended: on the stage's card (renderer/components/stage.ts)
// and, where the tab stands in a window of its own, in a question's card there. Pure.

import type { Question } from './ask.ts';
import type { WebItem } from './ipc.ts';
import { displayHost } from './url.ts';

type Failure = NonNullable<WebItem['error']>;

/**
 * A page went where it may not lead, by itself, and the engine kept it: a page of this Mac out of its folder (main/pages.ts,
 * `pageConnections`), or a website's past a rule of its own site. To a website the user may still go.
 */
export const heldBack = ({ description }: Failure): boolean => description.includes('NETWORK_ACCESS_REVOKED');
export const heldFromWeb = (error: Failure): boolean => heldBack(error) && /^https?:/i.test(error.url);

/** An address longer than this is cut on a card, and its length said. */
const ADDRESS_SHOWN = 200;

/**
 * What the card over a page that failed says: its first line around the name of what was asked for, why, one thing more
 * ('' for none), and its button. `url`: the page the tab was at (one held back is still there).
 */
export function pageFailed({ url }: Pick<WebItem, 'url'>, error: Failure): { title: readonly [string, string]; words: string; detail: string; again: string } {
  if (!heldBack(error)) return { title: ['Can’t reach ', ''], words: describeError(error.code, error.description), detail: error.description, again: 'Retry' };
  const title = ['', ' was not opened'] as const;
  const file = url.startsWith('mozel-page:');
  if (!heldFromWeb(error)) return { title, words: file ? 'The page before is a file on this Mac. It leads only to files of its own folder.' : 'The page before may not lead there.', detail: '', again: 'Back to the Page' };
  const words = file
    ? 'The page before is a file on this Mac and went to this address by itself. Mozel keeps such pages off the network. Open it if you meant to go there.'
    : 'The page before may not lead to this address, by a rule of its own site. Open it if you meant to go there.';
  return { title, words, detail: error.url.length > ADDRESS_SHOWN ? `${error.url.slice(0, ADDRESS_SHOWN)}… (${error.url.length.toLocaleString('en-US')} characters)` : error.url, again: 'Open Website' };
}

/** Why an address could not be loaded. */
export function describeError(code: number, description: string): string {
  if (description.includes('NAME_NOT_RESOLVED')) return 'The address could not be found. Check the spelling, or try again when you are online.';
  if (description.includes('CONNECTION_REFUSED')) return 'The server refused the connection. If this is a local server, make sure it is running.';
  if (description.includes('INTERNET_DISCONNECTED')) return 'You appear to be offline.';
  if (description.includes('CERT')) return 'The connection is not secure: the site’s certificate could not be verified.';
  if (description.includes('UNSAFE_PORT')) return 'That port is reserved and cannot be browsed.';
  if (description.includes('TIMED_OUT')) return 'The server took too long to respond.';
  return `The page could not be loaded (error ${code}).`;
}

export const CRASHED_TITLE = 'This page crashed';
export const CRASHED_WORDS = 'The renderer process for this tab stopped. Nothing else is affected.';

/** The same as a card over a window of the tab's own, which would stay white and say nothing. */
export function pageFailedQuestion({ url, error }: Pick<WebItem, 'url' | 'error'>): Question {
  const failed = error ? pageFailed({ url }, error) : null;
  return {
    kind: 'notice',
    raised: 'app',
    icon: 'alert',
    title: error && failed ? [failed.title[0], { site: displayHost(error.url).slice(0, 80) }, failed.title[1]].filter((part) => part !== '') : [CRASHED_TITLE],
    detail: [failed ? failed.words : CRASHED_WORDS],
    note: failed?.detail || null,
    remember: null,
    actions: [
      { id: 'leave', label: 'OK', role: 'out' },
      { id: 'again', label: failed ? failed.again : 'Reload', role: 'go' },
    ],
    start: null,
  };
}
