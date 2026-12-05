// A space's icon: one of the ready-made icons by its id, or a glyph of its
// own, never both; validated over IPC and when the state is read from disk, and carried by exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { GLYPH_MAX, ownGlyph, SPACE_ICON_IDS, SPACE_ICONS, spaceIcon, spaceIconId } from '../src/shared/space-icons.ts';
import { ValidationError } from '../src/shared/validate.ts';

/** What a state file of this state would read back as (an export is the same file). */
const reread = (state: AppState): AppState => {
  const back = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())));
  assert.ok(back);
  return back;
};

test('the ready-made icons: 32, each with an id of its own, a name and a line drawing in the 24-point box', () => {
  assert.equal(SPACE_ICONS.length, 32);
  assert.equal(new Set(SPACE_ICON_IDS).size, SPACE_ICONS.length);
  assert.equal(new Set(SPACE_ICONS.map((one) => one.name)).size, SPACE_ICONS.length);
  for (const one of SPACE_ICONS) {
    assert.match(one.id, /^[a-z]+$/);
    assert.match(one.name, /^[A-Z][a-z]+( [A-Z][a-z]+)?$/, `${one.id}: a name in Title Case`);
    assert.match(one.d, /^M[\d\s.,MmLlHhVvCcSsQqTtAaZz-]+$/, `${one.id}: path data only`);
    // Every number of the drawing stays inside the box (absolute coordinates; relative steps are small).
    for (const n of one.d.match(/-?\d*\.?\d+/g) ?? []) assert.ok(Math.abs(Number(n)) <= 24, `${one.id}: ${n}`);
    assert.equal(spaceIcon(one.id)?.name, one.name);
  }
  for (const id of ['home', 'briefcase', 'code', 'terminal', 'book', 'pencil', 'palette', 'music', 'film', 'camera', 'plane', 'bag', 'money', 'heart', 'dumbbell', 'cup', 'gamepad', 'bulb', 'flask', 'chart', 'news', 'chat', 'star', 'globe', 'leaf', 'moon']) {
    assert.ok(spaceIcon(id), `${id} is offered`);
  }
});

test('an id read from anywhere is one of the ids, or none', () => {
  assert.equal(spaceIconId('briefcase'), 'briefcase');
  for (const value of ['Briefcase', 'rocket', '', null, undefined, 3, { id: 'home' }, '__proto__', 'constructor', 'toString']) assert.equal(spaceIconId(value), null);
});

test('one’s own glyph: trimmed, at most two characters as a person counts them, never only spaces', () => {
  assert.equal(ownGlyph('  🔥 '), '🔥');
  assert.equal(ownGlyph('abc'), 'ab');
  assert.equal(ownGlyph('   '), null);
  assert.equal(ownGlyph(''), null);
  assert.equal(ownGlyph(null), null);
  assert.equal(ownGlyph(7), null);
  // An emoji of several code points (a person at a computer, a flag, a family, a skin tone) is one character.
  assert.equal(ownGlyph('🧑‍💻🧑‍💻🧑‍💻'), '🧑‍💻🧑‍💻');
  assert.equal(ownGlyph('🇯🇵x'), '🇯🇵x');
  assert.equal(ownGlyph('👍🏽'), '👍🏽');
  assert.equal(ownGlyph('👨‍👩‍👧‍👦A'), '👨‍👩‍👧‍👦A');
  // A letter and the accent that follows it are one (the old rule counted code points and kept "e" and the accent as two).
  const accented = `e${String.fromCodePoint(0x301)}`;
  assert.equal(ownGlyph(`${accented}${accented}${accented}`), `${accented}${accented}`);
  // Never longer than the IPC takes.
  const long = '👨‍👩‍👧‍👦'.repeat(3);
  assert.ok((ownGlyph(long) ?? '').length <= GLYPH_MAX);
});

test('a space wears an icon or a glyph of its own, never both; none is its letter', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  assert.equal(home.icon, null);
  state.setSpaceMark(home.id, { icon: 'briefcase' });
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], ['briefcase', null]);
  state.setSpaceMark(home.id, { glyph: '🔥' });
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], [null, '🔥']);
  state.setSpaceMark(home.id, { icon: 'leaf' });
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], ['leaf', null]);
  state.setSpaceMark(home.id, null);
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], [null, null]);
  // A glyph that is only spaces is none; an id that is not one of the icons is none.
  state.setSpaceMark(home.id, { glyph: '  ' });
  assert.equal(state.getActiveSpace().glyph, null);
  state.setSpaceMark(home.id, { icon: 'rocket' as never });
  assert.equal(state.getActiveSpace().icon, null);
  // A rename that names a glyph takes the icon off; one that names none (null) leaves the letter; one that names nothing leaves the mark.
  state.setSpaceMark(home.id, { icon: 'code' });
  state.renameSpace(home.id, 'Work');
  assert.equal(state.getActiveSpace().icon, 'code');
  state.renameSpace(home.id, 'Work', 'W');
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], [null, 'W']);
  state.setSpaceMark(home.id, { icon: 'code' });
  state.renameSpace(home.id, 'Work', null);
  assert.deepEqual([state.getActiveSpace().icon, state.getActiveSpace().glyph], [null, null]);
});

test('a change of mark is said; the same mark again, or a space that is not there, says nothing', async () => {
  const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  let changes = 0;
  state.on('change', () => (changes += 1));
  state.setSpaceMark(home.id, { icon: 'star' });
  await tick();
  assert.equal(changes, 1);
  state.setSpaceMark(home.id, { icon: 'star' });
  await tick();
  state.setSpaceMark('no-such-space', { icon: 'moon' });
  await tick();
  assert.equal(changes, 1);
});

test('the icon is kept on disk, private spaces too, and comes back after a restart and through an export', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  state.setSpaceMark(home.id, { icon: 'home' });
  const work = state.createSpace('Work');
  state.setSpaceMark(work.id, { glyph: '🧑‍💻' });
  const secret = state.createSpace(undefined, true);
  state.setSpaceMark(secret.id, { icon: 'moon' });
  state.createSpace('Plain');
  const saved = state.serialize();
  assert.deepEqual(
    saved.spaces.map((s) => [s.name, s.icon, s.glyph, s.private]),
    [['Home', 'home', null, false], ['Work', null, '🧑‍💻', false], ['Private', 'moon', null, true], ['Plain', null, null, false]],
  );
  const back = reread(state);
  assert.deepEqual(
    back.listSpaces().map((s) => [s.name, s.icon, s.glyph]),
    [['Home', 'home', null], ['Work', null, '🧑‍💻'], ['Private', 'moon', null], ['Plain', null, null]],
  );
  // And on to the renderer.
  assert.deepEqual(back.snapshot().spaces.map((s) => s.icon), ['home', null, 'moon', null]);
});

test('reading a file: an unknown id is none, both at once wear the icon, older files have no icon at all', () => {
  const state = AppState.createDefault();
  const file = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<Record<string, unknown>> };
  const base = file.spaces[0]!;
  file.spaces = [
    { ...base, id: 'a', name: 'Unknown', icon: 'rocket', glyph: null },
    { ...base, id: 'b', name: 'Both', icon: 'flask', glyph: 'X' },
    { ...base, id: 'c', name: 'Older', glyph: '◆', icon: undefined },
    { ...base, id: 'd', name: 'Odd', icon: 42, glyph: 'abcdef' },
    { ...base, id: 'e', name: 'Unknown and own', icon: 'rocket', glyph: '🔥' },
  ];
  for (const s of file.spaces) s['itemIds'] = [];
  const back = AppState.fromPersisted(file);
  assert.ok(back);
  assert.deepEqual(
    back.listSpaces().map((s) => [s.name, s.icon, s.glyph]),
    [['Unknown', null, null], ['Both', 'flask', null], ['Older', null, '◆'], ['Odd', null, 'ab'], ['Unknown and own', null, '🔥']],
  );
});

test('the IPC takes an icon only from the list, and one’s own glyph only so long', () => {
  const schema = invokeSchemas['space:icon'];
  const spaceId = '0b0f7c1e-0000-4000-8000-000000000000';
  assert.deepEqual(schema.parse({ spaceId, icon: 'briefcase', glyph: null }), { spaceId, icon: 'briefcase', glyph: null });
  assert.deepEqual(schema.parse({ spaceId, icon: null, glyph: '🔥' }), { spaceId, icon: null, glyph: '🔥' });
  assert.deepEqual(schema.parse({ spaceId, icon: null, glyph: null }), { spaceId, icon: null, glyph: null });
  assert.throws(() => schema.parse({ spaceId, icon: 'rocket', glyph: null }), ValidationError);
  assert.throws(() => schema.parse({ spaceId, icon: '__proto__', glyph: null }), ValidationError);
  assert.throws(() => schema.parse({ spaceId, icon: null, glyph: 'x'.repeat(GLYPH_MAX + 1) }), ValidationError);
  assert.throws(() => schema.parse({ spaceId, icon: 'home' }), ValidationError);
  assert.throws(() => schema.parse({ spaceId, icon: 'home', glyph: null, extra: 1 }), ValidationError);
  // A rename takes one's own glyph as long as the icon's field does (an emoji of several code points).
  const rename = invokeSchemas['space:rename'];
  assert.deepEqual(rename.parse({ spaceId, name: 'Work', glyph: '🧑‍💻' }), { spaceId, name: 'Work', glyph: '🧑‍💻' });
});
