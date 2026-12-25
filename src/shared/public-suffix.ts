// Which names are public suffixes (com, co.uk, github.io) and the registrable domain of a host (its eTLD+1: cloud.example
// for signin.console.cloud.example), by the Public Suffix List Mozel carries (public-suffix-list.ts, made by
// scripts/public-suffix.mjs). Chromium keeps its own copy to itself; Mozel's WebAuthn path needs the rule where it does
// a request itself, since a relying party id is never a public suffix. Pure.
//
// The algorithm is the list's own (https://github.com/publicsuffix/list/wiki/Format#algorithm), with private registries
// counted as Chromium counts them: an exception rule (!www.ck) prevails over every other, otherwise the matching rule
// with the most labels, a wildcard (*.ck) standing for one whole label; a name no rule matches has its last label as
// its public suffix (the implicit "*" rule), so localhost and a TLD the list does not know are public suffixes too.

import { ICANN_RULES, PRIVATE_RULES } from './public-suffix-list.ts';

interface Rules {
  /** Plain rules (co.uk). */
  plain: Set<string>;
  /** Wildcard rules by the name after their "*." (ck for *.ck). */
  wild: Set<string>;
  /** Exception rules without their "!" (www.ck). */
  except: Set<string>;
}

let rules: Rules | null = null;

/** The list as sets, made on first use: some ten thousand rules that cost nothing until a name is asked about. */
function loaded(): Rules {
  if (rules) return rules;
  const made: Rules = { plain: new Set(), wild: new Set(), except: new Set() };
  for (const rule of `${ICANN_RULES}\n${PRIVATE_RULES}`.split('\n')) {
    if (rule === '') continue;
    if (rule.startsWith('!')) made.except.add(rule.slice(1));
    else if (rule.startsWith('*.')) made.wild.add(rule.slice(2));
    else made.plain.add(rule);
  }
  rules = made;
  return made;
}

/** A label as a URL gives it in a hostname: lower-case ASCII letters, digits, hyphens and underscores, 1 to 63 long. */
const LABEL = /^[a-z0-9_-]{1,63}$/;
/** A last label that makes a URL parser read the whole host as an IPv4 address (WHATWG URL, "ends in a number"). */
const NUMBER = /^(\d+|0x[0-9a-f]*)$/;

/**
 * Where each label of `host` begins, when it is a domain name the list can answer for: lower-case ASCII (Punycode), no
 * empty label (so no leading or trailing dot), at most 253 characters, and not an IP address. Otherwise null.
 */
function labelStarts(host: string): number[] | null {
  if (typeof host !== 'string' || host.length === 0 || host.length > 253) return null;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL.test(label)) || NUMBER.test(labels[labels.length - 1]!)) return null;
  const starts: number[] = [];
  let at = 0;
  for (const label of labels) {
    starts.push(at);
    at += label.length + 1;
  }
  return starts;
}

/** How many of the host's labels, counted from the right, are its public suffix. */
function suffixLabels(host: string, starts: readonly number[]): number {
  const { plain, wild, except } = loaded();
  const n = starts.length;
  // The names to look up are the host's tails, longest first: the first hit is the rule with the most labels.
  for (let i = 0; i < n; i += 1) if (except.has(host.slice(starts[i]))) return n - i - 1;
  for (let i = 0; i < n; i += 1) {
    const tail = host.slice(starts[i]);
    // A wildcard over this tail also covers the label before it, one more than a plain rule for the same tail.
    if (i > 0 && wild.has(tail)) return n - i + 1;
    if (plain.has(tail)) return n - i;
  }
  return 1;
}

/**
 * Whether `host` (a URL's hostname: lower-case ASCII, no trailing dot) is a public suffix: com, co.uk, github.io, and
 * also localhost or any other single label. False for whatever is not a domain name (an IP address, an empty string,
 * upper case, a trailing dot, a Unicode name): false says only that the host is no public suffix, not that it may name
 * a site. registrableDomain, null for all of those, is the one to ask before trusting a name.
 */
export function isPublicSuffix(host: string): boolean {
  const starts = labelStarts(host);
  return starts !== null && suffixLabels(host, starts) === starts.length;
}

/**
 * The registrable domain of `host` (a URL's hostname: lower-case ASCII, no trailing dot): its public suffix and one
 * label more (cloud.example for signin.console.cloud.example, alice.github.io for itself), or null when it has none: it is a
 * public suffix itself, or not a domain name (an IP address, an empty string, upper case, a trailing dot).
 */
export function registrableDomain(host: string): string | null {
  const starts = labelStarts(host);
  if (!starts) return null;
  const suffix = suffixLabels(host, starts);
  return suffix < starts.length ? host.slice(starts[starts.length - suffix - 1]) : null;
}
