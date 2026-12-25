// The Public Suffix List Mozel carries (src/shared/public-suffix-list.ts) and its algorithm (shared/public-suffix.ts).
// The list: that it is exactly what scripts/public-suffix.mjs makes from the copy kept beside these tests, that every
// rule of that copy is in it, and how the script reads the list's format. The algorithm: every case of the list
// project's own tests (tests/fixtures/public-suffix/test_psl.txt, its tests/test_psl.txt at the commit the kept copy
// names), and the names Mozel's WebAuthn check meets. No network: the script's --check and --from read local files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { domainToASCII } from 'node:url';
import { FIXTURE, MODULE, parseList, renderModule } from '../scripts/public-suffix.mjs';
import { isPublicSuffix, registrableDomain } from '../src/shared/public-suffix.ts';
import { ICANN_RULES, PRIVATE_RULES } from '../src/shared/public-suffix-list.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/public-suffix.mjs');
const rulesOf = (text: string): string[] => text.trim().split('\n');

/** The first line where two texts differ, so that a failure names a rule instead of printing the whole module. */
function firstDifference(a: string, b: string): string | null {
  if (a === b) return null;
  const x = a.split('\n');
  const y = b.split('\n');
  const at = x.findIndex((line, i) => line !== y[i]);
  const line = at < 0 ? x.length : at;
  return `line ${line + 1}: ${JSON.stringify(x[line])} against ${JSON.stringify(y[line])}`;
}

/** A small list in the published shape, with the two section markers. */
const list = (icann: string[], priv: string[] = []): string =>
  ['// VERSION: v1', '', '// ===BEGIN ICANN DOMAINS===', ...icann, '// ===END ICANN DOMAINS===', '// ===BEGIN PRIVATE DOMAINS===', ...priv, '// ===END PRIVATE DOMAINS===', ''].join('\n');

test('the committed module is exactly what scripts/public-suffix.mjs makes from the copy of the list kept here', () => {
  assert.equal(firstDifference(readFileSync(MODULE, 'utf8'), renderModule(readFileSync(FIXTURE, 'utf8'))), null);
});

test('--check passes on the kept copy and fails on a copy that lacks one rule, without the network', () => {
  const ok = spawnSync(process.execPath, [SCRIPT, '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-psl-'));
  const changed = path.join(dir, 'public_suffix_list.dat');
  writeFileSync(changed, readFileSync(FIXTURE, 'utf8').replace('\ngithub.io\n', '\n'));
  const off = spawnSync(process.execPath, [SCRIPT, '--check', '--from', changed], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(off.status, 1);
  assert.match(off.stderr, /src\/shared\/public-suffix-list\.ts is not what/);
});

test('every rule of the kept copy is in the module, in its own section, in ASCII', () => {
  const parsed = parseList(readFileSync(FIXTURE, 'utf8'));
  const text = readFileSync(FIXTURE, 'utf8');
  const lines = (section: string): string[] => {
    const body = text.slice(text.indexOf(`// ===BEGIN ${section} DOMAINS===`), text.indexOf(`// ===END ${section} DOMAINS===`));
    return body.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('//'));
  };
  // Counted from the published text itself, not from the parser under test.
  assert.equal(rulesOf(ICANN_RULES).length, lines('ICANN').length);
  assert.equal(rulesOf(PRIVATE_RULES).length, lines('PRIVATE').length);
  assert.deepEqual(rulesOf(ICANN_RULES), parsed.icann);
  assert.deepEqual(rulesOf(PRIVATE_RULES), parsed.private);
  assert.ok(rulesOf(ICANN_RULES).includes('co.uk') && !rulesOf(PRIVATE_RULES).includes('co.uk'));
  assert.ok(rulesOf(PRIVATE_RULES).includes('github.io') && !rulesOf(ICANN_RULES).includes('github.io'));
  // 公司.cn and 中国 as the published list writes them, in the form a URL gives a hostname.
  assert.ok(lines('ICANN').includes('公司.cn') && rulesOf(ICANN_RULES).includes('xn--55qx5d.cn'));
  assert.ok(lines('ICANN').includes('中国') && rulesOf(ICANN_RULES).includes('xn--fiqs8s'));
  assert.ok(/^[\x20-\x7e\n]*$/.test(ICANN_RULES + PRIVATE_RULES));
  assert.match(readFileSync(MODULE, 'utf8'), /^\/\/ VERSION: \S+$/m);
});

test('the script reads the format: Unicode to ASCII, wildcards, exceptions, text after a space, CRLF, right-to-left order', () => {
  const parsed = parseList(list(['uk', 'co.uk', 'com', '公司.cn', '*.예', '!www.ck', '*.ck', 'example.com  a note after the rule', 'ac', ''], ['github.io', 'b.github.io']).replace(/\n/g, '\r\n'));
  assert.equal(parsed.version, 'v1');
  assert.equal(parsed.commit, null);
  assert.deepEqual(parsed.icann, ['ac', '!www.ck', '*.ck', 'xn--55qx5d.cn', 'com', 'example.com', 'uk', 'co.uk', '*.xn--2j5b']);
  assert.deepEqual(parsed.private, ['github.io', 'b.github.io']);
  assert.match(renderModule(list(['com'])), /^\/\/ VERSION: v1$/m);
});

test('the script refuses what is not the list, so that nothing is written from it', () => {
  for (const [why, text] of [
    ['a page served in its place', '<!doctype html><title>Not here</title>\n'],
    ['no private section', '// ===BEGIN ICANN DOMAINS===\ncom\n// ===END ICANN DOMAINS===\n'],
    ['a section never closed', '// ===BEGIN ICANN DOMAINS===\ncom\n// ===BEGIN PRIVATE DOMAINS===\n'],
    ['a rule outside the sections', `stray.example\n${list(['com'])}`],
    ['a wildcard not leftmost', list(['bar.*.foo'])],
    ['two wildcards', list(['*.*.foo'])],
    ['a wildcard inside a label', list(['*bar.foo'])],
    ['an exception of a wildcard', list(['!*.foo'])],
    ['a rule a URL reads as an address', list(['0'])],
    ['a rule that is not a host name', list(['exa%mple.com'])],
  ] as const)
    assert.throws(() => parseList(text), /public suffix list:/, why);
});

const CASES = path.join(ROOT, 'tests/fixtures/public-suffix/test_psl.txt');

/**
 * The list project's cases, `checkPublicSuffix(input, expected)` with each side a quoted name or null. The lines it
 * comments out itself (names under local, which it lists as not on the Internet) stay out, as in its own runs.
 */
function cases(): Array<{ input: string | null; expected: string | null }> {
  const quoted = (side: string): string | null => (side === 'null' ? null : side.slice(1, -1));
  return readFileSync(CASES, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('checkPublicSuffix('))
    .map((line) => {
      const m = /^checkPublicSuffix\((null|'[^']*'), (null|'[^']*')\);$/.exec(line);
      assert.ok(m, `a case the reader does not understand: ${line}`);
      return { input: quoted(m[1]!), expected: quoted(m[2]!) };
    });
}

test('every case of the list project’s own tests gives its registrable domain', () => {
  const all = cases();
  // Counted in the file with grep: a reader that understood nothing would otherwise pass on nothing.
  assert.equal(all.length, 78);
  const wrong = all.flatMap(({ input, expected }) => {
    // The cases write names as people do (upper case, Unicode); a URL hands Mozel its hostname in lower-case ASCII, as
    // domainToASCII does. null stands for no name at all.
    const host = input === null ? '' : domainToASCII(input);
    const want = expected === null ? null : domainToASCII(expected);
    const got = registrableDomain(host);
    // A registrable domain is no public suffix and is its own registrable domain. (The name one label shorter need not
    // be a public suffix: kobe.jp is none, since the list has *.kobe.jp and !city.kobe.jp but no kobe.jp.)
    const consistent = got === null || (!isPublicSuffix(got) && registrableDomain(got) === got);
    return got === want && consistent ? [] : [`${input} as ${host}: ${got} instead of ${want}${consistent ? '' : ' (the two functions disagree)'}`];
  });
  assert.deepEqual(wrong, []);
});

test('the names a relying party check meets: public suffixes of both sections, and the sites under them', () => {
  // ICANN (com, co.uk), private (github.io), wildcard (*.ck, *.kobe.jp), Punycode TLDs (中国, рф), and localhost by the
  // implicit rule: a single label is a public suffix.
  for (const host of ['com', 'co.uk', 'github.io', 'test.ck', 'c.kobe.jp', 'xn--fiqs8s', 'xn--p1ai', 'localhost']) assert.equal(isPublicSuffix(host), true, host);
  // Exceptions (!www.ck, !city.kobe.jp) are registrable domains, not suffixes.
  for (const host of ['cloud.example', 'signin.console.cloud.example', 'example.co.uk', 'alice.github.io', 'www.ck', 'city.kobe.jp', 'example.xn--p1ai', 'app.localhost']) assert.equal(isPublicSuffix(host), false, host);
  assert.equal(registrableDomain('signin.console.cloud.example'), 'cloud.example');
  assert.equal(registrableDomain('us-east-2.signin.console.cloud.example'), 'cloud.example');
  assert.equal(registrableDomain('cloud.example'), 'cloud.example');
  assert.equal(registrableDomain('alice.github.io'), 'alice.github.io');
  assert.equal(registrableDomain('login.alice.github.io'), 'alice.github.io');
  assert.equal(registrableDomain('www.example.co.uk'), 'example.co.uk');
  assert.equal(registrableDomain('a.b.test.ck'), 'b.test.ck');
  assert.equal(registrableDomain('app.localhost'), 'app.localhost');
  for (const host of ['com', 'co.uk', 'github.io', 'xn--fiqs8s', 'localhost']) assert.equal(registrableDomain(host), null, host);
});

test('what is not a domain name is no public suffix and has no registrable domain', () => {
  const notNames = [
    '',
    '127.0.0.1',
    '0x7f.1',
    'example.123',
    '[::1]',
    '::1',
    'EXAMPLE.com',
    'Com',
    'example.com.',
    '.example.com',
    'a..example.com',
    'exa mple.com',
    '食狮.com.cn',
    'example.com:443',
    `${'a'.repeat(64)}.com`,
    `${'a.'.repeat(126)}com`,
  ];
  for (const host of notNames) {
    assert.equal(isPublicSuffix(host), false, host);
    assert.equal(registrableDomain(host), null, host);
  }
  // At the limits: a label of 63 characters, a name of 253.
  assert.equal(registrableDomain(`${'a'.repeat(63)}.com`), `${'a'.repeat(63)}.com`);
  assert.equal(registrableDomain(`${'a.'.repeat(125)}com`), 'a.com');
});
