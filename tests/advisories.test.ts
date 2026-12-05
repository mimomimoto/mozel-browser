// Advisories matched to the lockfiles, on this Mac (shared/advisories.ts), and a site's robots.txt (shared/robots.ts).
// tests/fixtures/widgets/gh-advisories.json is four entries of what `gh api '/advisories?type=reviewed&ecosystem=npm'`
// printed (descriptions cut); cisa-robots.txt below is the head of www.cisa.gov's robots.txt.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { advisoriesFrom, advisoryRecords, compareVersions, inRange, lockfilePackages, packageRecords, parseVersion } from '../src/shared/advisories.ts';
import { robotsAllows } from '../src/shared/robots.ts';
import { runSteps } from '../src/shared/widget-pipe.ts';
import { BUILT_IN } from '../src/shared/widgets.ts';

const FIX = path.join(import.meta.dirname, 'fixtures', 'widgets');
const ADVISORIES = JSON.parse(readFileSync(path.join(FIX, 'gh-advisories.json'), 'utf8')) as unknown;

test('versions in semver’s order, a pre-release before its release', () => {
  const v = (text: string) => parseVersion(text)!;
  assert.ok(compareVersions(v('1.2.3'), v('1.10.0')) < 0);
  assert.ok(compareVersions(v('2.0.0-beta.2'), v('2.0.0')) < 0);
  assert.ok(compareVersions(v('2.0.0-beta.10'), v('2.0.0-beta.2')) > 0);
  assert.ok(compareVersions(v('v1.0'), v('1.0.0')) === 0);
  assert.equal(parseVersion('latest'), null);
  assert.equal(parseVersion('git+https://x'), null);
});

test('ranges as GitHub writes them: comparisons joined by commas all hold; a bare version is that version', () => {
  assert.equal(inRange('1.1.0', '< 1.1.1'), true);
  assert.equal(inRange('1.1.1', '< 1.1.1'), false);
  assert.equal(inRange('3.0.0', '>= 1.8.14, < 3.3.3'), true);
  assert.equal(inRange('1.8.13', '>= 1.8.14, < 3.3.3'), false);
  assert.equal(inRange('16.4.4', '>= 16.0.0, <= 16.4.4'), true);
  assert.equal(inRange('1.0.0', '= 1.0.0'), true);
  assert.equal(inRange('1.0.0', '1.0.0'), true);
  assert.equal(inRange('2.0.0', '< 1.0.0 || >= 2.0.0'), true);
  assert.equal(inRange('1.0.0', 'not a range'), false);
  assert.equal(inRange('latest', '< 9.0.0'), false);
});

test('a lockfile’s packages, forms 2 and 3 by path (nested too), form 1 by its nesting; links and the project left out', () => {
  const v3 = lockfilePackages({ lockfileVersion: 3, packages: { '': { name: 'app', version: '1.0.0' }, 'node_modules/aedes': { version: '1.1.0' }, 'node_modules/x/node_modules/next': { version: '15.5.20' }, 'node_modules/next': { version: '16.4.5' }, 'node_modules/local': { link: true, resolved: '../local' }, 'node_modules/@scope/pkg': { version: '2.0.0' } } });
  assert.deepEqual([...v3.entries()].map(([name, set]) => [name, [...set].sort()]), [['aedes', ['1.1.0']], ['next', ['15.5.20', '16.4.5']], ['@scope/pkg', ['2.0.0']]]);
  const v1 = lockfilePackages({ lockfileVersion: 1, dependencies: { aedes: { version: '1.0.0', dependencies: { ws: { version: '7.4.6' } } } } });
  assert.deepEqual([...v1.keys()], ['aedes', 'ws']);
  assert.equal(lockfilePackages('not a lockfile').size, 0);
});

test('GitHub’s advisories read as data (recorded): each vulnerable package of the ecosystem a record, https links only', () => {
  const advisories = advisoriesFrom(ADVISORIES);
  assert.equal(advisories.length, 4);
  assert.deepEqual(advisories.map((one) => [one.id, one.severity]), [['GHSA-xxqp-5qx8-gj5q', 'high'], ['GHSA-mc8w-wjhw-45x5', 'critical'], ['GHSA-3mgh-93r5-r7jf', 'high'], ['GHSA-f3mh-rxg3-f5g2', 'medium']]);
  const records = advisoryRecords(advisories);
  // The rust package of the third is not npm's; the fourth names next twice (two ranges).
  assert.deepEqual(records.map((row) => [row['package'], row['vulnerableRange']]), [['aedes', '< 1.1.1'], ['ep_etherpad-lite', '>= 1.8.14, < 3.3.3'], ['codewhale', '<= 0.8.67'], ['next', '>= 15.0.0, <= 15.5.28'], ['next', '>= 16.0.0, <= 16.4.4']]);
  assert.ok(records.every((row) => String(row['link']).startsWith('https://github.com/advisories/')));
  // What is not data is left out, not trusted: a link elsewhere, an id of another shape, a severity that is none.
  const bad = advisoriesFrom([{ ghsa_id: 'GHSA-xxqp-5qx8-gj5q', severity: 'high', html_url: 'https://evil.example/x', published_at: '2026-11-20T00:00:00Z', vulnerabilities: [] }, { ghsa_id: 'x', severity: 'high', html_url: 'https://github.com/advisories/x', published_at: '2026-11-20T00:00:00Z' }]);
  assert.deepEqual(bad, []);
});

test('the built-in “Advisories in my projects”: matched to the projects’ lockfiles here, the worst first, then the newest', () => {
  const spec = BUILT_IN.find((one) => one.id === 'w-advisories')!;
  const adv = { rows: advisoryRecords(advisoriesFrom(ADVISORIES)) };
  const lock = {
    rows: [
      ...packageRecords('mozel', lockfilePackages({ packages: { 'node_modules/aedes': { version: '1.1.0' }, 'node_modules/next': { version: '16.4.4' } } })),
      ...packageRecords('said', lockfilePackages({ packages: { 'node_modules/ep_etherpad-lite': { version: '3.0.0' }, 'node_modules/aedes': { version: '1.1.1' } } })),
    ],
  };
  const rows = runSteps(spec, new Map([['adv', adv], ['lock', lock]]), Date.parse('2026-11-21T12:00:00Z'));
  assert.deepEqual(rows.map((row) => [row['tags'], row['title'], row['subtitle']]), [
    [['critical'], 'ep_etherpad-lite 3.0.0', 'said'],
    [['high'], 'aedes 1.1.0', 'mozel'],
    [['medium'], 'next 16.4.4', 'mozel'],
  ]);
});

const CISA = `User-agent: *
# CSS, JS, Images
Allow: /core/*.css$
Allow: /core/*.js?
# Directories
Disallow: /core/
Disallow: /profiles/
# Paths (clean URLs)
Disallow: /admin/
Disallow: /search/
Disallow: /search?
Disallow: /user/register
`;

test('robots.txt (www.cisa.gov’s head): the feed is allowed; the longest rule wins, Allow on a tie; * and $', () => {
  assert.equal(robotsAllows(CISA, 'Mozel', '/sites/default/files/feeds/known_exploited_vulnerabilities.json'), true);
  assert.equal(robotsAllows(CISA, 'Mozel', '/core/misc/x.js'), false);
  assert.equal(robotsAllows(CISA, 'Mozel', '/core/misc/x.css'), true);
  assert.equal(robotsAllows(CISA, 'Mozel', '/core/misc/x.css?v=1'), false);
  assert.equal(robotsAllows(CISA, 'Mozel', '/search?q=kev'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\n\nUser-agent: Mozel\nAllow: /feeds/\nDisallow: /\n', 'Mozel', '/feeds/a.json'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\n', 'Mozel', '/feeds/a.json'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow:\n', 'Mozel', '/anything'), true);
  // A pattern is plain characters and stars: a site's expression is never run as one.
  assert.equal(robotsAllows('User-agent: *\nDisallow: /a(b|c)+\n', 'Mozel', '/ab'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /a(b|c)+\n', 'Mozel', '/a(b|c)+x'), false);
});
