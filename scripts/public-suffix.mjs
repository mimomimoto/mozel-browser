// Writes src/shared/public-suffix-list.ts, the Public Suffix List (https://publicsuffix.org/) as data, with Node
// built-ins only. Chromium keeps its own copy of the list to itself, and Mozel needs the rule where it checks names on
// its own (a WebAuthn relying party id is never a public suffix).
//
//   node scripts/public-suffix.mjs                 fetch the list, keep it as the tests' copy, write the module
//   node scripts/public-suffix.mjs --from <file>   the same from a local copy of the list (no network)
//   node scripts/public-suffix.mjs --check         exit 1 if the module differs from what the tests' copy makes
//                                                  (or the copy named with --from); no network
//
// The list is fetched only when someone runs this script, and only from its canonical address: the list asks to be
// pulled from there alone, and not more than once a day. The copy it was made from is kept at
// tests/fixtures/public-suffix/public_suffix_list.dat, so that a test can prove the module is what this script makes
// from it, and so that the list's source form sits in the repository beside the file made from it (MPL-2.0).
//
// Both sections are kept, ICANN and PRIVATE: Chromium's checks (cookies, WebAuthn's relying party) count private
// registries (github.io) as public suffixes too. Each rule is converted to ASCII by node:url's domainToASCII, the
// WHATWG host parser that gives a URL its hostname, since hosts reach Mozel in that form. Each section is sorted right
// to left by label (the list's own order within a section), one rule per line of a template literal: a list update
// reads as a diff of rules, and the bundle carries one byte per rule beyond the names.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { domainToASCII, fileURLToPath } from 'node:url';

export const LIST_URL = 'https://publicsuffix.org/list/public_suffix_list.dat';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The module this script writes. */
export const MODULE = path.join(ROOT, 'src/shared/public-suffix-list.ts');
/** The copy of the list the module was made from. */
export const FIXTURE = path.join(ROOT, 'tests/fixtures/public-suffix/public_suffix_list.dat');

const SECTION = /^\/\/ ===(BEGIN|END) (ICANN|PRIVATE) DOMAINS===$/;
/** A rule's name once in ASCII: labels of letters, digits, hyphens and underscores (what a URL's hostname may hold). */
const ASCII_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

/** A rule as the module writes it: `!` and `*.` kept, the name in ASCII. Throws on what the list's format forbids. */
function asciiRule(rule) {
  const exception = rule.startsWith('!');
  const body = exception ? rule.slice(1) : rule;
  const wild = body.startsWith('*.');
  const name = wild ? body.slice(2) : body;
  // The format allows one wildcard, as the whole leftmost label, and never together with an exception
  // (https://github.com/publicsuffix/list/wiki/Format). src/shared/public-suffix.ts matches only that shape.
  if (name.includes('*') || (exception && wild)) throw new Error(`public suffix list: a wildcard the format does not allow: ${rule}`);
  const ascii = domainToASCII(name);
  // A name that ends in a number is read as an IPv4 address (0 becomes 0.0.0.0): no rule may be one.
  if (!ASCII_NAME.test(ascii) || /^(\d+|0x[0-9a-f]*)$/.test(ascii.slice(ascii.lastIndexOf('.') + 1))) throw new Error(`public suffix list: a rule that is not a host name: ${rule}`);
  return `${exception ? '!' : ''}${wild ? '*.' : ''}${ascii}`;
}

/** Right to left by label, as the list sorts itself (`psl-sort`): com before co.uk, uk before example.uk. */
function byLabels(a, b) {
  const x = a.split('.').reverse();
  const y = b.split('.').reverse();
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

/**
 * The list's version lines and its rules by section, in ASCII, sorted, without duplicates. Throws when the text does
 * not have the list's shape (no sections, a rule outside them), so that a page served in its place is never written.
 */
export function parseList(text) {
  const sections = { ICANN: new Set(), PRIVATE: new Set() };
  const seen = new Set();
  let open = null;
  let version = null;
  let commit = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = SECTION.exec(line);
    if (marker) {
      if ((marker[1] === 'BEGIN') !== (open === null) || (marker[1] === 'END' && marker[2] !== open)) throw new Error(`public suffix list: a section marker out of place: ${line}`);
      open = marker[1] === 'BEGIN' ? marker[2] : null;
      if (open) seen.add(open);
      continue;
    }
    version ??= /^\/\/ VERSION: (\S+)$/.exec(line)?.[1] ?? null;
    commit ??= /^\/\/ COMMIT: (\S+)$/.exec(line)?.[1] ?? null;
    if (line === '' || line.startsWith('//')) continue;
    // The format reads a line only up to its first whitespace.
    const rule = line.split(/\s/)[0];
    if (open === null) throw new Error(`public suffix list: a rule outside the ICANN and PRIVATE sections: ${rule}`);
    sections[open].add(asciiRule(rule));
  }
  if (open !== null || seen.size !== 2) throw new Error('public suffix list: the ICANN and PRIVATE sections are not both there and closed');
  const sorted = (set) => [...set].sort(byLabels);
  return { version, commit, icann: sorted(sections.ICANN), private: sorted(sections.PRIVATE) };
}

/** The module's text for a copy of the list. */
export function renderModule(text) {
  const list = parseList(text);
  const header = [
    '// The Public Suffix List (https://publicsuffix.org/) as data for public-suffix.ts, generated by',
    `// scripts/public-suffix.mjs from ${LIST_URL}.`,
    '// Do not edit it by hand: run the script again to take a newer list.',
    '//',
    '// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not',
    '// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.',
    '//',
  ];
  if (list.version || list.commit) {
    header.push('// From the list this file was made from:');
    if (list.version) header.push(`// VERSION: ${list.version}`);
    if (list.commit) header.push(`// COMMIT: ${list.commit}`);
    header.push('//');
  }
  header.push(
    '// Changed from the list as published: its comments are dropped, every rule is in ASCII (Punycode) as a URL gives a',
    '// hostname, and each section is sorted right to left by label. One rule per line.',
  );
  return [
    ...header,
    '',
    `/** The ICANN section (${list.icann.length} rules): names in the root zone and their registries' own subdivisions (com, co.uk). */`,
    `export const ICANN_RULES = \`\n${list.icann.join('\n')}\n\`;`,
    '',
    `/** The PRIVATE section (${list.private.length} rules): names their holders give out to others (github.io). */`,
    `export const PRIVATE_RULES = \`\n${list.private.join('\n')}\n\`;`,
    '',
  ].join('\n');
}

/** The list from its canonical address, as text. Throws on anything but a successful plain-text answer in UTF-8. */
async function fetchList() {
  const response = await fetch(LIST_URL, { redirect: 'error' });
  if (!response.ok) throw new Error(`${LIST_URL}: HTTP ${response.status}`);
  const type = response.headers.get('content-type') ?? '';
  if (!type.startsWith('text/plain')) throw new Error(`${LIST_URL}: unexpected content type ${type}`);
  return new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fromAt = args.indexOf('--from');
  const from = fromAt >= 0 ? args[fromAt + 1] : undefined;
  if (fromAt >= 0 && !from) {
    console.error('--from needs the path of a copy of the list');
    process.exit(2);
  }
  const rel = (file) => path.relative(ROOT, file);
  if (args.includes('--check')) {
    const source = path.resolve(from ?? FIXTURE);
    const text = renderModule(readFileSync(source, 'utf8'));
    const current = existsSync(MODULE) ? readFileSync(MODULE, 'utf8') : '';
    if (current !== text) {
      console.error(`${rel(MODULE)} is not what ${rel(source)} makes: run node scripts/public-suffix.mjs --from ${rel(source)}`);
      process.exit(1);
    }
    console.log(`${rel(MODULE)} is up to date with ${rel(source)}`);
  } else {
    const text = from ? readFileSync(path.resolve(from), 'utf8') : await fetchList();
    // Rendered before anything is written, so that a copy without the list's shape changes nothing.
    const out = renderModule(text);
    const list = parseList(text);
    if (!from || path.resolve(from) !== FIXTURE) {
      mkdirSync(path.dirname(FIXTURE), { recursive: true });
      writeFileSync(FIXTURE, text);
    }
    writeFileSync(MODULE, out);
    console.log(`wrote ${rel(MODULE)}: ${list.icann.length} ICANN and ${list.private.length} private rules, version ${list.version ?? 'not stated'}`);
  }
}
