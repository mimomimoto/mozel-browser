// The right sidebar's order by hand, the colour of a project's mark or a folder's sign, and the checks around New Project
// and the picker's Send to N: the pure rules and the stores that keep them.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { FACE_GROUNDS } from '../src/shared/face-colour.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { MARK_CONTRAST, markColour, markColourName, markTint, teamOf } from '../src/shared/mark-colour.ts';
import { projectMarkKey, withColour, withColours } from '../src/shared/project-icons.ts';
import { agentsKey, BOTS_KEY, cleanIds, isOrderKey, moved, ordered, projectsKey, stepped, TEAMS_KEY, withAbsent } from '../src/shared/right-order.ts';
import { RightOrderStore } from '../src/main/right-order.ts';
import { ProjectIconStore } from '../src/main/project-icons.ts';
import { pickerRefusal, sentToMany } from '../src/main/page-agent.ts';

// ----- the order by hand ---------------------------------------------------------------

test('a place’s key names a host’s projects, a project’s conversations under a host, or Orca’s bots or teams; nothing else', () => {
  assert.equal(projectsKey('t3'), 't3:projects');
  assert.equal(agentsKey('orca', '/work/atlas'), 'orca:agents:/work/atlas');
  for (const key of ['t3:projects', 'orca:projects', 't3:agents:/a', 'orca:agents:/a:b', BOTS_KEY, TEAMS_KEY]) assert.equal(isOrderKey(key), true, key);
  for (const key of ['', 'another:projects', 't3:projects:x', 't3:agents:relative', 't3:bots', 'orca:agents', '__proto__', 'x'.repeat(5000), 42]) assert.equal(isOrderKey(key), false, String(key).slice(0, 30));
});

test('the kept order first, as kept; what it does not name after, as it came; nothing lost or doubled', () => {
  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const idOf = (one: { id: string }): string => one.id;
  assert.deepEqual(ordered(items, ['c', 'a'], idOf).map(idOf), ['c', 'a', 'b', 'd']);
  assert.deepEqual(ordered(items, ['x', 'd', 'b'], idOf).map(idOf), ['d', 'b', 'a', 'c']);
  assert.deepEqual(ordered(items, undefined, idOf).map(idOf), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ordered(items, [], idOf).map(idOf), ['a', 'b', 'c', 'd']);
});

test('a drop moves one id before or after another (one whole new list); a step moves it one place; at an end, or onto itself, nothing', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moved(ids, 'd', 'a', false), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moved(ids, 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moved(ids, 'b', 'd', true), ['a', 'c', 'd', 'b']);
  assert.equal(moved(ids, 'b', 'c', false), null);
  assert.equal(moved(ids, 'b', 'b', true), null);
  assert.equal(moved(ids, 'x', 'a', false), null);
  assert.deepEqual(stepped(ids, 'b', -1), ['b', 'a', 'c', 'd']);
  assert.deepEqual(stepped(ids, 'b', 1), ['a', 'c', 'b', 'd']);
  assert.equal(stepped(ids, 'a', -1), null);
  assert.equal(stepped(ids, 'd', 1), null);
  assert.deepEqual(cleanIds(['a', 'a', '', 7, 'b', 'x'.repeat(5000)]), ['a', 'b']);
});

test('rows out of sight (pinned, or their host away) keep their places behind the row they followed when the others are moved', () => {
  const known = (id: string): boolean => id !== 'gone';
  assert.deepEqual(withAbsent(['a', 'pinned', 'b', 'c'], ['c', 'a', 'b'], known), ['c', 'a', 'pinned', 'b']);
  assert.deepEqual(withAbsent(['first', 'a', 'x', 'y', 'b'], ['b', 'a'], known), ['first', 'b', 'a', 'x', 'y']);
  assert.deepEqual(withAbsent(['a', 'gone', 'b'], ['b', 'a'], known), ['b', 'a']);
  assert.deepEqual(withAbsent(undefined, ['b', 'a'], known), ['b', 'a']);
  assert.deepEqual(withAbsent(['a'], ['new', 'a'], known), ['new', 'a']);
});

test('the store keeps each place’s list in the profile, refuses a key that names no place, and forgets an emptied one', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-right-order-')));
  let told = 0;
  const one = new RightOrderStore(dir, () => (told += 1));
  await one.load();
  await one.set('t3:projects', ['/b', '/a', '/b']);
  await one.set(BOTS_KEY, ['w', 's']);
  await one.set(BOTS_KEY, ['w', 's']);
  assert.equal(told, 2);
  await assert.rejects(one.set('another:projects', ['/a']), /no place of the right sidebar/);
  const two = new RightOrderStore(dir, () => undefined);
  await two.load();
  assert.deepEqual(two.view(), { 't3:projects': ['/b', '/a'], 'orca:bots': ['w', 's'] });
  await two.set(BOTS_KEY, []);
  assert.deepEqual(two.view(), { 't3:projects': ['/b', '/a'] });
  // A hand-edited file: what is not a place, or not a list of ids, is not read.
  writeFileSync(path.join(dir, 'right-order.json'), JSON.stringify({ version: 1, places: { 'nope:x': ['a'], 't3:agents:/a': ['t', 3, 't'], 'orca:teams': 'x' } }));
  const three = new RightOrderStore(dir, () => undefined);
  await three.load();
  assert.deepEqual(three.view(), { 't3:agents:/a': ['t'] });
});

// ----- the colour of a sign ------------------------------------------------------------

test('a sign’s colour is a team hue or a hex colour of one’s own; anything else is none', () => {
  for (let n = 0; n < 8; n += 1) assert.equal(markColour(`team-${n}`), `team-${n}`);
  assert.equal(markColour('#1B2A33'), '#1b2a33');
  for (const no of ['team-8', 'red', '#12345', 'var(--x)', '', null, 3]) assert.equal(markColour(no), null, String(no));
  assert.equal(teamOf('team-3'), 3);
  assert.equal(teamOf('#123456'), null);
  assert.equal(markColourName('team-0'), 'Leaf');
  assert.equal(markColourName(null), 'No colour');
});

test('a colour of one’s own is drawn in a shade that stands 3 : 1 against the glass by night and by day; a team hue by its tokens', () => {
  assert.deepEqual(markTint('team-4'), { night: 'var(--team-4)', day: 'var(--team-4)' });
  for (const hex of ['#1b2a33', '#ffffff', '#d6c7b4', '#1c2e34', '#808080', '#ff0000', '#003300']) {
    const tint = markTint(hex);
    assert.ok(contrast(parseColour(tint.night), FACE_GROUNDS.night) >= MARK_CONTRAST, `${hex} by night: ${tint.night}`);
    assert.ok(contrast(parseColour(tint.day), FACE_GROUNDS.day) >= MARK_CONTRAST, `${hex} by day: ${tint.day}`);
  }
  // One that stands out already is drawn as it is.
  assert.equal(markTint('#ff6600').night, '#ff6600');
});

test('a project’s colour goes on whatever it wears (the cube when nothing), and into the key a redraw is keyed by', () => {
  assert.deepEqual(withColour(null, 'team-1'), { cube: true, colour: 'team-1' });
  assert.deepEqual(withColour({ icon: 'flask', from: 't3' }, '#123456'), { icon: 'flask', from: 't3', colour: '#123456' });
  assert.deepEqual(withColour({ glyph: 'A' }, null), { glyph: 'A' });
  assert.deepEqual(withColours({ '/a': { icon: 'flask' } }, { '/a': 'team-0', '/b': 'team-1' }), { '/a': { icon: 'flask', colour: 'team-0' }, '/b': { cube: true, colour: 'team-1' } });
  assert.notEqual(projectMarkKey({ icon: 'flask' }), projectMarkKey({ icon: 'flask', colour: 'team-0' }));
  assert.equal(projectMarkKey({ cube: true, colour: 'team-0' }), 'c/team-0');
});

test('the icon store keeps a project’s colour with its icon, or alone; Reset of the icon keeps the colour; tidied with the project', async () => {
  const dir = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-mark-colour-'))), 'project-icons');
  let told = 0;
  const make = (): ProjectIconStore => new ProjectIconStore({ dir, normalise: () => Promise.resolve({ ok: false, why: 'unknown' }), changed: () => (told += 1) });
  const one = make();
  await one.load();
  await one.set('/work/atlas', { icon: 'flask' });
  await one.setColour('/work/atlas', 'team-2');
  await one.setColour('/work/borealis', '#1B2A33');
  await one.setColour('/work/borealis', '#1b2a33');
  assert.equal(told, 3);
  await one.set('/work/atlas', null);
  const two = make();
  await two.load();
  assert.deepEqual(two.view(), {});
  assert.deepEqual(two.colourView(), { '/work/atlas': 'team-2', '/work/borealis': '#1b2a33' });
  const kept = JSON.parse(readFileSync(path.join(dir, 'icons.json'), 'utf8')) as { projects: Array<Record<string, unknown>> };
  assert.deepEqual(kept.projects, [{ root: '/work/atlas', colour: 'team-2' }, { root: '/work/borealis', colour: '#1b2a33' }]);
  await two.tidy(new Set(['/work/atlas']));
  assert.deepEqual(two.colourView(), { '/work/atlas': 'team-2' });
  await two.setColour('/work/atlas', null);
  assert.equal(two.colourOf('/work/atlas'), null);
});

// ----- what the pages may ask -----------------------------------------------------------

test('the channels take only what they should: a colour, an order, New Project’s fields, Send to N', () => {
  const ok = (channel: keyof typeof invokeSchemas, payload: unknown): boolean => {
    try {
      invokeSchemas[channel].parse(payload);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(ok('group:colour', { groupId: 'g1', colour: 'team-7' }), true);
  assert.equal(ok('group:colour', { groupId: 'g1', colour: '#a1B2c3' }), true);
  assert.equal(ok('group:colour', { groupId: 'g1', colour: null }), true);
  assert.equal(ok('group:colour', { groupId: 'g1', colour: 'red' }), false);
  assert.equal(ok('project-icon:colour', { groupId: 'g1', colour: 'url(x)' }), false);
  assert.equal(ok('right-order:set', { key: 't3:projects', ids: ['/a', '/b'] }), true);
  assert.equal(ok('right-order:set', { key: 't3:projects', ids: 'x' }), false);
  assert.equal(ok('project:new', { name: 'atlas', parent: '/work', git: true, hostIds: ['t3', 'orca'] }), true);
  assert.equal(ok('project:new', { folder: '/work/x', git: false, hostIds: ['another'] }), false);
  assert.equal(ok('picker:send', { id: 'picker-1', threadIds: ['a', 'b'], action: 'address' }), true);
  assert.equal(ok('picker:send', { id: 'picker-1', threadId: 'a', action: 'address' }), true);
  assert.equal(ok('item:context-menu', { itemId: 'i1', order: { token: 'o1', up: false, down: true, keys: true } }), true);
  assert.equal(ok('item:context-menu', { itemId: 'i1', order: { token: '../x', up: false, down: true } }), false);
});

test('Send to N: each conversation is checked against what the picker offered; the toast counts them', () => {
  const offer = { id: 'p1', itemId: 'i', actions: ['address', 'point'], threads: ['a', 'b'], pointOwner: null } as unknown as Parameters<typeof pickerRefusal>[0];
  assert.equal(pickerRefusal(offer, { id: 'p1', threadId: 'a', action: 'address' }), null);
  assert.equal(pickerRefusal(offer, { id: 'p1', threadId: 'c', action: 'address' }), 'that conversation was not offered for this page');
  assert.equal(sentToMany(2), 'Sent to 2 conversations');
});
