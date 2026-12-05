import { test } from 'node:test';
import assert from 'node:assert/strict';
import { v, ValidationError } from '../src/shared/validate.ts';
import { ATTENTIONS, invokeSchemas, type InvokeChannel, type InvokeResponse } from '../src/shared/ipc.ts';

test('object schema accepts exact shape and drops undefined optionals', () => {
  const s = v.object({ a: v.string(), b: v.optional(v.number({ int: true })) });
  assert.deepEqual(s.parse({ a: 'x' }), { a: 'x' });
  assert.deepEqual(s.parse({ a: 'x', b: 2 }), { a: 'x', b: 2 });
  assert.equal('b' in s.parse({ a: 'x', b: undefined }), false);
});

test('object schema rejects unknown keys, arrays, null, and prototype tricks', () => {
  const s = v.object({ a: v.string() });
  assert.throws(() => s.parse({ a: 'x', extra: 1 }), ValidationError);
  assert.throws(() => s.parse(['x']), ValidationError);
  assert.throws(() => s.parse(null), ValidationError);
  assert.throws(() => s.parse(JSON.parse('{"a":"x","__proto__":{"polluted":true}}')), ValidationError);
  const out = s.parse({ a: 'x' }) as Record<string, unknown>;
  assert.equal(out['polluted'], undefined);
});

test('string/number constraints', () => {
  assert.throws(() => v.string({ max: 2 }).parse('abc'), /at most 2/);
  assert.throws(() => v.string({ pattern: /^[a-z]+$/ }).parse('A1'), /pattern/);
  assert.throws(() => v.number().parse(Number.NaN), /finite/);
  assert.throws(() => v.number({ int: true }).parse(1.5), /integer/);
  assert.throws(() => v.number({ min: 0 }).parse(-1), />= 0/);
  assert.equal(v.number({ max: 10 }).parse(10), 10);
});

test('enum, literal, nullable, array, union, void', () => {
  assert.equal(v.enum(['a', 'b']).parse('a'), 'a');
  assert.throws(() => v.enum(['a', 'b']).parse('c'), ValidationError);
  assert.equal(v.literal(true).parse(true), true);
  assert.equal(v.nullable(v.string()).parse(null), null);
  assert.deepEqual(v.array(v.number(), { max: 2 }).parse([1, 2]), [1, 2]);
  assert.throws(() => v.array(v.number(), { max: 2 }).parse([1, 2, 3]), /at most 2 items/);
  const u = v.union([v.string(), v.number()]);
  assert.equal(u.parse(1), 1);
  assert.throws(() => u.parse(true), /no variant/);
  assert.equal(v.void().parse(undefined), undefined);
  assert.throws(() => v.void().parse(null), /no payload/);
});

test('errors carry the path of the offending field', () => {
  const s = v.object({ nested: v.object({ list: v.array(v.string()) }) });
  assert.throws(() => s.parse({ nested: { list: ['ok', 3] } }), (err: unknown) => {
    return err instanceof ValidationError && err.path === '$.nested.list[1]';
  });
});

test('the channels that give a favorite, a bookmark or a folder to a space take well-formed ids only', () => {
  const favorite = invokeSchemas['favorite:space'];
  assert.deepEqual(favorite.parse({ id: 'f1', spaceId: 's-2' }), { id: 'f1', spaceId: 's-2' });
  assert.deepEqual(favorite.parse({ id: 'f1', spaceId: null }), { id: 'f1', spaceId: null }, 'null: kept in every space');
  for (const bad of [{ id: 'f1' }, { id: 'f1', spaceId: '' }, { id: '../x', spaceId: null }, { id: 'f1', spaceId: 7 }, { id: 'f1', spaceId: 's1', extra: 1 }]) assert.throws(() => favorite.parse(bad), ValidationError, JSON.stringify(bad));
  const bookmark = invokeSchemas['bookmark:space'];
  assert.deepEqual(bookmark.parse({ id: 'b1', spaceId: 's1' }), { id: 'b1', spaceId: 's1' });
  for (const bad of [{ id: 'b1', spaceId: null }, { id: 'b1' }, { id: 'b 1', spaceId: 's1' }, { id: 'b1', spaceId: 'x'.repeat(65) }]) assert.throws(() => bookmark.parse(bad), ValidationError, JSON.stringify(bad));
  const folder = invokeSchemas['bookmark:folder-space'];
  assert.deepEqual(folder.parse({ folder: 'Work/Docs', spaceId: 's1' }), { folder: 'Work/Docs', spaceId: 's1' });
  for (const bad of [{ folder: '', spaceId: 's1' }, { folder: 'x'.repeat(321), spaceId: 's1' }, { folder: 'Work', spaceId: null }, { folder: 'Work' }, { folder: ['Work'], spaceId: 's1' }]) assert.throws(() => folder.parse(bad), ValidationError, JSON.stringify(bad).slice(0, 60));
});

test('"Read the Whole Answer" is a command the palette may run', () => {
  const run = invokeSchemas['palette:run'];
  const action = { mode: 'new', action: { kind: 'command', command: 'reply-read' } };
  assert.deepEqual(run.parse(action), action);
  assert.throws(() => run.parse({ mode: 'new', action: { kind: 'command', command: 'reply-everything' } }), ValidationError);
});

test('the colour of what waits is no setting: Settings and a space refuse every value of it, Auto too', () => {
  const settings = invokeSchemas['settings:set'];
  const space = invokeSchemas['space:colours'];
  const spaceId = '0b6f9a2e-7c1d-4e8a-9f3b-2d5c6a7e8f90';
  for (const attention of [...ATTENTIONS, null]) {
    assert.throws(() => settings.parse({ attention }), ValidationError, String(attention));
    assert.throws(() => space.parse({ spaceId, attention }), ValidationError, String(attention));
  }
  for (const destroy of ['auto', 'red', 'rose', 'amber', null]) assert.throws(() => space.parse({ spaceId, destroy }), ValidationError, String(destroy));
});

test('a space\'s colours are set one by one or together; null is Auto (or the built-in palettes), and nothing else gets through', () => {
  const set = invokeSchemas['space:colours'];
  const spaceId = '0b6f9a2e-7c1d-4e8a-9f3b-2d5c6a7e8f90';
  for (const patch of [{ colour: '#237a7a' }, { colour: null }, { accent: 'blue' }, { accent: null }, { colour: '#94487f', accent: 'mono' }]) {
    assert.deepEqual(set.parse({ spaceId, ...patch }), { spaceId, ...patch });
  }
  for (const bad of [{ colour: 'teal' }, { accent: 'auto' }, { colour: '#12345' }]) assert.throws(() => set.parse({ spaceId, ...bad }), ValidationError, JSON.stringify(bad));
});

/** One value of each removed setting, as the page sent it before. */
const REMOVED_SETTINGS: Record<string, unknown> = {
  // Not a setting: suggestions are always asked for (never from a private space).
  searchSuggestions: false,
  defaultZoom: 100,
  sleepAfterMinutes: 60,
  searchEngines: [{ key: 'gh', name: 'GitHub', template: 'https://github.com/search?q=%s' }],
  attention: 'auto',
  themes: [],
  agentWork: 'all',
  agentFollowUp: 'queue',
  guideWords: '',
  agentsGentle: true,
  conversationText: 'default',
  conversationWidth: 'default',
  agentAnnounce: 'status',
  agentSuggest: true,
  scoreNotes: true,
  nameTasks: true,
  settleAfterDays: 0,
  branchPrefix: 'mozel',
  worktreeSubmodules: true,
  clearByProject: [],
  securityKeys: false,
  browserSignIn: false,
};

test('settings:set refuses every setting that went with the audit, and the parts of a record that went', () => {
  const set = invokeSchemas['settings:set'];
  for (const [key, value] of Object.entries(REMOVED_SETTINGS)) assert.throws(() => set.parse({ [key]: value }), ValidationError, key);
  // A project's auto is gone, and its budget with it.
  assert.throws(() => set.parse({ autoStart: { overall: 4 } }), ValidationError);
  // A record that kept some parts takes only those.
  for (const part of ['bell', 'dockBadge', 'replySeconds']) assert.throws(() => set.parse({ notifications: { [part]: part === 'replySeconds' ? 10 : true } }), ValidationError, part);
  assert.deepEqual(set.parse({ notifications: { agentDone: false, sound: 'none' } }), { notifications: { agentDone: false, sound: 'none' } });
  for (const part of ['lineHeight', 'cursorStyle', 'cursorBlink', 'scrollback', 'copyOnSelect']) assert.throws(() => set.parse({ terminal: { fontFamily: 'Menlo', fontSize: 12, palette: 'muted', persistSessions: false, [part]: 1 } }), ValidationError, part);
  // The editor's record is no setting.
  assert.throws(() => set.parse({ editor: { autosave: false } }), ValidationError);
  // The one switch of the light model is what is sent instead of the three.
  assert.deepEqual(set.parse({ lightModel: false }), { lightModel: false });
});

test('an id is not one of the names every object has', () => {
  const close = invokeSchemas['item:close'];
  assert.deepEqual(close.parse({ itemId: '0b6f9a2e-7c1d-4e8a-9f3b-2d5c6a7e8f90' }), { itemId: '0b6f9a2e-7c1d-4e8a-9f3b-2d5c6a7e8f90' });
  assert.deepEqual(close.parse({ itemId: 'proto_type-1' }), { itemId: 'proto_type-1' });
  // As a key of a plain object "__proto__" would swap the object's prototype.
  for (const bad of ['__proto__', 'constructor', 'prototype', '', 'a b', '../x', 'x'.repeat(65)]) assert.throws(() => close.parse({ itemId: bad }), ValidationError, bad);
});

test('Settings › Performance is gone: nothing asks main for its trees any more', () => {
  assert.equal('app:performance' in invokeSchemas, false);
});

// The calls whose answer hands a renderer a password, a card's number, a secret or a token in clear (their top-level
// fields), with why. Pinned for the typecheck: a channel that comes to answer with one fails it until it is named here.
type Field<R> = R extends object ? keyof R : never;
type Tells<K extends InvokeChannel> = [Extract<Field<InvokeResponse<K>>, 'password' | 'number' | 'secret' | 'token'>] extends [never] ? never : K;
type Telling = { [K in InvokeChannel]: Tells<K> }[InvokeChannel];
const TELLING: Record<Telling, string> = {
  'pw:generate': 'a new password the user asked for (Settings › Passwords › Generate), into the field they save it from',
  'card:reveal': 'a card’s number, after the user proved themselves (Touch ID) and pressed Show',
};

test('"Save Password from This Page" runs in main: no channel hands the chrome page a password it read from a page', () => {
  // The chrome page asked main to read the form and was answered with the password; main reads it now, and keeps it.
  assert.equal('pw:capture' in invokeSchemas, false);
  // The command is still run from the palette.
  const run = invokeSchemas['palette:run'];
  const action = { mode: 'current', action: { kind: 'command', command: 'tab-save-password' } };
  assert.deepEqual(run.parse(action), action);
  assert.deepEqual(Object.keys(TELLING).sort(), ['card:reveal', 'pw:generate']);
  for (const channel of Object.keys(TELLING)) assert.ok(channel in invokeSchemas, channel);
});

test('the stage and its panes may stand left of the window while the right sidebar peeks; sizes stay positive', () => {
  // The right sidebar's peek slides the content (and so the stage) aside by its width, to a negative x.
  const bounds = invokeSchemas['layout:bounds'];
  assert.deepEqual(bounds.parse({ x: -272, y: 8, width: 1496, height: 804 }), { x: -272, y: 8, width: 1496, height: 804 });
  assert.throws(() => bounds.parse({ x: 8, y: 8, width: -1, height: 804 }), ValidationError);
  assert.throws(() => bounds.parse({ x: -40000, y: 8, width: 10, height: 10 }), ValidationError);
  const panes = invokeSchemas['layout:panes'];
  const pane = { itemId: '5e98cd77-d79c-4243-ad05-cf2429e02644', x: -264, y: 44, width: 1480, height: 760 };
  assert.deepEqual(panes.parse({ panes: [pane] }), { panes: [pane] });
});
