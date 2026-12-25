// A site that asks who the user is by a certificate (TLS client authentication: a company's network, a bank). None is
// ever handed over by itself: a card names the site and lists the certificates the user has that the site takes
// (Chromium has matched them with the issuers it names), and the one chosen is shown to the site. Pure.

import type { AskChoice, Question } from './ask.ts';

/** A certificate as Electron describes it, the parts a card shows. */
interface ClientCertificate {
  subjectName: string;
  issuerName: string;
  /** Seconds since 1970. */
  validExpiry: number;
}

/** The most a card lists (the ask card's schema allows twelve rows). */
const MOST = 12;

/** The site as the card names it: `host` as Electron gives it, with its port; the usual one is left out. */
export function askingHost(host: string): string {
  const bare = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return bare.replace(/:443$/, '').slice(0, 120);
}

const day = (seconds: number): string => new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** One row for each certificate, the ones still good first; each row's id is the certificate's place in the list. */
export function certificateQuestion(host: string, certificates: readonly ClientCertificate[], now: number): Question {
  const over = (one: ClientCertificate): boolean => one.validExpiry * 1000 < now;
  const rows = certificates.map((one, place) => ({ one, place })).sort((a, b) => Number(over(a.one)) - Number(over(b.one)) || a.place - b.place);
  const choices: AskChoice[] = rows.slice(0, MOST).map(({ one, place }) => ({
    id: `certificate-${place}`,
    label: (one.subjectName || 'Unnamed certificate').slice(0, 120),
    // The day first: a long issuer's name is cut at the card's edge.
    detail: `${over(one) ? 'Expired' : 'Until'} ${day(one.validExpiry)}${one.issuerName ? `, from ${one.issuerName.slice(0, 100)}` : ''}`,
  }));
  return {
    kind: 'offer',
    raised: 'page',
    icon: 'card',
    title: ['Choose a certificate'],
    detail: [{ site: askingHost(host) }, ' asks who you are. It sees the certificate you choose, with your name in it.'],
    note: 'Cancel goes on without one.',
    remember: null,
    choices,
    actions: [{ id: 'none', label: 'Cancel', role: 'out' }],
    start: 'out',
  };
}

/** The certificate a choice names, by its place in the list; null for anything else. */
export function chosenCertificate(action: string, count: number): number | null {
  const place = /^certificate-(\d{1,3})$/.exec(action)?.[1];
  return place !== undefined && Number(place) < count ? Number(place) : null;
}
