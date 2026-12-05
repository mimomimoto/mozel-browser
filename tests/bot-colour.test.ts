// A bot's face in a custom colour: the ink of its letters at 4.5 : 1 on any colour, the hairline near the glass, the
// chooser's colours, a typed hex; the faces a custom colour gives (and the team hues the other bots keep); main noting
// which bots were given a colour in Mozel, so that Orca's own colours keep their old faces.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { contrast, parseColour, toHex } from '../src/shared/colour.ts';
import { CHOOSER_COLUMNS, CHOOSER_ROWS, customFace, faceInk, FACE_GROUNDS, nearGround, typedHex } from '../src/shared/face-colour.ts';
import { botFaces, freeHue, isTeamHex, TEAM_HEX, type OrcaBot } from '../src/shared/orca-bots.ts';
import { BotColours } from '../src/main/orca/bot-colours.ts';
import { OrcaBots } from '../src/main/orca/bots.ts';

const bot = (id: string, name: string, more: Partial<Pick<OrcaBot, 'colour' | 'custom'>> = {}): Pick<OrcaBot, 'id' | 'name' | 'colour' | 'custom'> => ({ id, name, colour: null, ...more });

test('the letters’ ink reads at 4.5 : 1 at least on every colour (a sweep of the cube, the chooser’s, the extremes)', () => {
  let worst = 21;
  for (let r = 0; r <= 255; r += 15) for (let g = 0; g <= 255; g += 15) for (let b = 0; b <= 255; b += 15) worst = Math.min(worst, faceInk(toHex([r, g, b, 1])).ratio);
  for (const one of CHOOSER_ROWS.flat()) worst = Math.min(worst, faceInk(one.hex).ratio);
  assert.ok(worst >= 4.5, `worst ${worst}`);
  // The ratio said is the one measured.
  for (const hex of ['#fffdf0', '#0a0a14', '#777777', '#e5484d']) {
    const { ink, ratio } = faceInk(hex);
    assert.equal(ratio.toFixed(3), contrast(parseColour(ink), parseColour(hex)).toFixed(3));
  }
  // A very light colour takes the dark ink, a very dark one white.
  assert.equal(faceInk('#fffdf0').ink, '#14181c');
  assert.equal(faceInk('#0a0a14').ink, '#ffffff');
});

test('a hairline where the colour comes near the glass: a dark teal by night, a sand by day, neither for a bright red', () => {
  assert.deepEqual(nearGround('#1e3036'), ['night']);
  assert.deepEqual(nearGround('#d4c5b2'), ['day']);
  assert.deepEqual(nearGround('#e5484d'), []);
  for (const look of ['night', 'day'] as const) assert.deepEqual(nearGround(toHex(FACE_GROUNDS[look])), [look]);
  assert.deepEqual(customFace('#1e3036'), { colour: '#1e3036', ink: '#ffffff', ratio: faceInk('#1e3036').ratio, near: ['night'] });
});

test('the chooser offers five rows of twelve distinct colours, named, lightest tone first', () => {
  assert.equal(CHOOSER_COLUMNS, 12);
  assert.deepEqual(CHOOSER_ROWS.map((row) => row.length), [12, 12, 12, 12, 12]);
  const all = CHOOSER_ROWS.flat();
  assert.equal(new Set(all.map((one) => one.hex)).size, 60);
  assert.ok(all.every((one) => /^#[0-9a-f]{6}$/.test(one.hex) && one.name.length > 0));
  assert.deepEqual([CHOOSER_ROWS[0]![0]!.name, CHOOSER_ROWS[3]![8]!.name, CHOOSER_ROWS[4]![0]!.name, CHOOSER_ROWS[4]![11]!.name], ['Red, pale', 'Blue, deep', 'White', 'Black']);
  // Each tone row is lighter than the one under it (by the mean luminance of its colours).
  const mean = (row: ReadonlyArray<{ hex: string }>): number => row.reduce((sum, one) => sum + contrast(parseColour(one.hex), [0, 0, 0, 1]), 0) / row.length;
  for (let r = 0; r < 3; r += 1) assert.ok(mean(CHOOSER_ROWS[r]!) > mean(CHOOSER_ROWS[r + 1]!));
});

test('a typed hex: with or without #, three or six digits, any case; anything else is none', () => {
  assert.equal(typedHex('#3A77CC'), '#3a77cc');
  assert.equal(typedHex('3a77cc'), '#3a77cc');
  assert.equal(typedHex(' #3a7 '), '#33aa77');
  for (const bad of ['', '#', '#12345', '#ggg', 'red', '#1234567']) assert.equal(typedHex(bad), null, bad);
});

test('faces: a custom colour is the bot’s own (and its hue the team hue nearest to it); it holds none of the four, so the others keep theirs', () => {
  const faces = botFaces([bot('a', 'Scout'), bot('b', 'Scribe', { colour: '#f08c2a', custom: '#f08c2a' }), bot('c', 'Critic')]);
  assert.deepEqual([...faces.values()], [
    { hue: 0, letters: 'Sc', colour: null },
    { hue: 3, letters: 'Sr', colour: '#f08c2a' },
    { hue: 1, letters: 'C', colour: null },
  ]);
  // A colour Orca keeps that Mozel did not note (one of Orca's own, chosen in Orca) is drawn in a team hue, as before.
  const orcas = botFaces([bot('a', 'Scout', { colour: '#b3dbf4' }), bot('b', 'Scribe')]);
  assert.deepEqual([...orcas.values()].map((face) => [face.hue, face.colour]), [[0, null], [1, null]]);
  // A note of a team hue is no custom colour.
  assert.equal(botFaces([bot('a', 'Scout', { colour: TEAM_HEX[2]!.night, custom: TEAM_HEX[2]!.night })]).get('a')?.colour, null);
  // The next new bot is offered a hue no bot holds: the custom one holds none.
  assert.equal(freeHue([bot('a', 'A'), bot('b', 'B', { colour: '#123456', custom: '#123456' }), bot('c', 'C')]), 2);
  assert.equal(isTeamHex(TEAM_HEX[1]!.day), true);
  assert.equal(isTeamHex('#123456'), false);
});

test('the note of colours is kept in the profile and read back; a team hue or null takes a bot out of it', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-bot-colours-')));
  const file = path.join(dir, 'orca-bot-colours.json');
  const one = new BotColours(file);
  await one.set('a', '#f08c2a');
  await one.set('b', '#123456');
  await one.set('b', null);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, bots: { a: '#f08c2a' } });
  const again = new BotColours(file);
  await again.ready();
  assert.equal(again.of('a'), '#f08c2a');
  assert.equal(again.of('b'), null);
});

test('main: a custom colour on create or edit goes to Orca as its avatarColor and into the note; the bots read say which are custom', async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const listed: Array<Record<string, unknown>> = [{ id: 'a', name: 'Scout', avatarColor: '#b3dbf4' }];
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'bots.list': () => ({ bots: listed, botsEnabled: true }),
    'bots.upNext.unseen': () => ({ unseen: {} }),
    'bots.groups.list': () => ({ groups: [] }),
    'bots.chatTree': () => ({ chats: [] }),
    'bots.create': (params) => {
      listed.push({ id: 'n', name: params['name'], avatarColor: params['avatarColor'] });
      return { bot: { id: 'n', name: params['name'] } };
    },
    'bots.update': (params) => {
      const row = listed.find((one) => one['id'] === params['botId'])!;
      const updates = params['updates'] as Record<string, unknown>;
      if ('avatarColor' in updates) row['avatarColor'] = updates['avatarColor'];
      return {};
    },
  };
  const colours = new BotColours(null);
  const bots = new OrcaBots({
    call: (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      return Promise.resolve(answers[method]?.(params as Record<string, unknown>) ?? {});
    },
    connected: () => true,
    changed: () => undefined,
    pageChanged: () => undefined,
    worktrees: () => [],
    colours,
  });
  const made = await bots.create({ name: 'Critic', agent: 'claude', model: null, access: 'ask', colour: '#f08c2a' });
  assert.equal(calls.find((one) => one.method === 'bots.create')?.params['avatarColor'], '#f08c2a');
  assert.equal(made.custom, '#f08c2a');
  assert.equal(colours.of('n'), '#f08c2a');
  // Orca's own colour on the bot made in Orca is not a custom one.
  assert.equal(bots.view().bots.find((one) => one.id === 'a')?.custom, undefined);
  // Changed later from its settings: to another custom colour, then back to a team hue.
  await bots.edit('n', { colour: '#123456' });
  assert.equal(bots.view().bots.find((one) => one.id === 'n')?.custom, '#123456');
  await bots.edit('n', { colour: TEAM_HEX[0]!.night });
  assert.equal(colours.of('n'), null);
  assert.equal(bots.view().bots.find((one) => one.id === 'n')?.custom, undefined);
  // A bot made in Orca, given a colour of its own in Mozel, wears it.
  await bots.edit('a', { colour: '#abcdef' });
  assert.equal(bots.view().bots.find((one) => one.id === 'a')?.custom, '#abcdef');
  bots.stop();
});
