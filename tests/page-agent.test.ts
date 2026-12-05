// The send picker's rules (src/main/page-agent.ts): which conversation comes first, how the
// conversations stand by project folder, what can be sent, the one entry of the page's context menu, where the card
// stands in the window, and that only what was offered for the page is done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentTitle, contextEntry, firstAction, frontOf, PICKER, PICKER_MARGIN, pickerActions, pickerGroups, pickerHeight, pickerPlace, pickerRefusal, sentWords, type PickerOffer, type PickerTarget } from '../src/main/page-agent.ts';

const target = (threadId: string, usedAt: number, project: string | null, title = threadId): PickerTarget => ({
  threadId,
  title,
  program: 'Claude Code',
  figure: { level: 'lead', team: 0, face: 0 },
  bead: 'quiet',
  project: project ? { id: `g-${project}`, name: project } : null,
  parent: null,
  usedAt,
});
const A = target('a', 30, 'atlas');
const B = target('b', 50, 'borealis');
const C = target('c', 10, 'atlas');
const Q = target('q', 70, null);

test('the first conversation: the one beside the page, else the one sent to last, else the one last in use', () => {
  assert.equal(frontOf([A, B, C], 'c', 'a'), 'c');
  assert.equal(frontOf([A, B, C], null, 'a'), 'a');
  assert.equal(frontOf([A, B, C], null, null), 'b');
  // One that is not in the space any more is passed over.
  assert.equal(frontOf([A, B, C], 'gone', 'gone too'), 'b');
  assert.equal(frontOf([], 'a', 'a'), null);
});

test('by project folder: the first one’s folder at the head with it on top, then by use; no project last', () => {
  const groups = pickerGroups([A, B, C, Q], 'c');
  assert.deepEqual(
    groups.map((group) => [group.name, group.project, group.rows.map((row) => row.threadId)]),
    [
      ['atlas', true, ['c', 'a']],
      ['borealis', true, ['b']],
      ['No project', false, ['q']],
    ],
  );
  // The first one without a project: its group heads the list.
  assert.deepEqual(
    pickerGroups([A, B, Q], 'q').map((group) => group.name),
    ['No project', 'borealis', 'atlas'],
  );
  // A folder's key names it apart from the conversations of no project.
  assert.deepEqual(
    pickerGroups([A, Q], 'a').map((group) => group.key),
    ['p-g-atlas', 'none'],
  );
  assert.deepEqual(pickerGroups([], null), []);
});

test('a child stands under its lead, as in the sidebar’s nest; where the first is a child, its lead heads the list above it', () => {
  const lead = target('lead', 20, 'atlas');
  const kid = { ...target('kid', 90, 'atlas'), figure: { level: 'child' as const, team: 0, face: 1 }, parent: 'lead' };
  const grandchild = { ...target('grand', 95, 'atlas'), parent: 'kid' };
  const rows = (front: string | null) => pickerGroups([A, B, lead, kid, grandchild], front).map((group) => [group.name, group.rows.map((row) => `${row.under ? '  ' : ''}${row.threadId}`)]);
  // The lead's block is in use last through its children: it heads its folder, children under it by their use.
  assert.deepEqual(rows(null), [
    ['atlas', ['lead', '  grand', '  kid', 'a']],
    ['borealis', ['b']],
  ]);
  assert.deepEqual(rows('kid')[0], ['atlas', ['lead', '  grand', '  kid', 'a']]);
  assert.deepEqual(rows('b')[0], ['borealis', ['b']]);
  // A child whose lead is not offered stands alone.
  assert.deepEqual(
    pickerGroups([kid, A], null).map((group) => group.rows.map((row) => [row.threadId, row.under ?? false])),
    [[['kid', false], ['a', false]]],
  );
});

test('what can be sent: address, picture, pointing, then the selection and the element where there are', () => {
  assert.deepEqual(
    pickerActions({ selection: false, element: false, marks: null }).map((action) => action.id),
    ['address', 'picture', 'point'],
  );
  const all = pickerActions({ selection: true, element: true, marks: null });
  assert.deepEqual(
    all.map((action) => [action.id, action.name]),
    [
      ['address', 'Address'],
      ['picture', 'Picture'],
      ['point', 'Point at parts'],
      ['selection', 'Selection'],
      ['element', 'Element'],
    ],
  );
  // Every sign says what it does to a screen reader and to the pointer.
  for (const action of all) assert.ok(action.says.length > action.name.length, action.id);
  // While the pointer is on the page for a conversation, pointing puts it away or takes it up again, for that one.
  assert.deepEqual(pickerActions({ selection: false, element: false, marks: { threadId: 'a', title: 'Fix it', pointing: true } })[2], { id: 'point', name: 'Stop pointing', says: 'Stop pointing at parts for “Fix it”' });
  assert.equal(pickerActions({ selection: false, element: false, marks: { threadId: 'a', title: 'Fix it', pointing: false } })[2]!.name, 'Point at more');
  // The act asked for, where it is offered; else the address.
  assert.equal(firstAction(all, 'element'), 'element');
  assert.equal(firstAction(pickerActions({ selection: false, element: false, marks: null }), 'element'), 'address');
});

test('the page’s context menu has one entry, worded by what the pointer was on', () => {
  assert.deepEqual(contextEntry(true, true), { label: 'Ask an Agent About the Selection…', want: 'selection' });
  assert.deepEqual(contextEntry(false, true), { label: 'Send This Element to an Agent…', want: 'element' });
  assert.deepEqual(contextEntry(false, false), { label: 'Send to an Agent…', want: 'address' });
});

test('the toast says to whom and in which project; a long title is cut', () => {
  assert.equal(sentWords('Fix the login page', 'atlas'), 'Sent to “Fix the login page” · atlas');
  assert.equal(sentWords('Ask me', null), 'Sent to “Ask me”');
  assert.equal(agentTitle('x'.repeat(60)), `${'x'.repeat(39)}…`);
  assert.equal(agentTitle('  '), 'Untitled');
});

test('the card’s height: the row of signs, the heads and rows, the start row; the start row alone without a conversation', () => {
  assert.equal(pickerHeight(0, 0), PICKER.alone);
  assert.equal(pickerHeight(2, 3), PICKER.acts + 2 * PICKER.listPad + 2 * PICKER.head + 3 * PICKER.row + PICKER.foot);
});

test('where it stands: under the bar’s button with its right edge there, at the pointer, above it near the foot, always inside', () => {
  const win = { width: 1200, height: 800 };
  const height = pickerHeight(2, 3);
  // Under the button: the card's right edge at the button's, the view around it with room for the shadow.
  const bar = pickerPlace({ x: 1100, y: 60, align: 'end' }, height, win);
  assert.deepEqual(bar.card, { x: PICKER_MARGIN.left, y: PICKER_MARGIN.top, width: 320, height });
  assert.deepEqual([bar.bounds.x + bar.card.x, bar.bounds.y + bar.card.y], [780, 60]);
  assert.equal(bar.bounds.width, 320 + PICKER_MARGIN.left + PICKER_MARGIN.right);
  assert.equal(bar.above, false);
  // At the pointer: from it, to the right and down; pushed in at the window's right edge.
  const at = pickerPlace({ x: 300, y: 200, align: 'start' }, height, win);
  assert.deepEqual([at.bounds.x + at.card.x, at.bounds.y + at.card.y], [300, 200]);
  const right = pickerPlace({ x: 1150, y: 200, align: 'start' }, height, win);
  assert.equal(right.bounds.x + right.card.x, 1200 - 320 - PICKER.edge);
  // Near the foot it opens above the pointer.
  const low = pickerPlace({ x: 300, y: 760, align: 'start' }, height, win);
  assert.equal(low.above, true);
  assert.equal(low.bounds.y + low.card.y + low.card.height, 760);
  // A window too short for it: as tall as fits, its list scrolls.
  const short = pickerPlace({ x: 300, y: 100, align: 'start' }, 900, { width: 1200, height: 400 });
  assert.equal(short.card.height, 400 - 2 * PICKER.edge);
  assert.equal(short.bounds.y + short.card.y, PICKER.edge);
  // A narrow window: narrower than its width, inside the window by its edge.
  const narrow = pickerPlace({ x: 280, y: 60, align: 'end' }, height, { width: 300, height: 800 });
  assert.equal(narrow.card.width, 300 - 2 * PICKER.edge);
  assert.equal(narrow.bounds.x + narrow.card.x, PICKER.edge);
});

test('only what was offered for the page is done: this picker, an act it offered, a conversation it offered', () => {
  const offer: PickerOffer = { id: 'picker-1', itemId: 'page-1', actions: ['address', 'picture', 'point'], threads: ['a', 'b'], pointOwner: null, selection: '', element: null, names: {} };
  assert.equal(pickerRefusal(offer, { id: 'picker-1', threadId: 'a', action: 'address' }), null);
  assert.equal(pickerRefusal(offer, { id: 'picker-1', threadId: 'b', action: 'picture' }), null);
  assert.match(pickerRefusal(offer, { id: 'picker-0', threadId: 'a', action: 'address' }) ?? '', /not the picker that is open/);
  assert.match(pickerRefusal(null, { id: 'picker-1', threadId: 'a', action: 'address' }) ?? '', /not the picker that is open/);
  assert.match(pickerRefusal(offer, { id: 'picker-1', threadId: 'a', action: 'selection' }) ?? '', /not offered/);
  assert.match(pickerRefusal(offer, { id: 'picker-1', threadId: 'z', action: 'address' }) ?? '', /conversation was not offered/);
  // Pointing goes to the conversation the pointer on this page is for, alone.
  const pointed = { ...offer, pointOwner: 'b' };
  assert.equal(pickerRefusal(pointed, { id: 'picker-1', threadId: 'b', action: 'point' }), null);
  assert.match(pickerRefusal(pointed, { id: 'picker-1', threadId: 'a', action: 'point' }) ?? '', /another conversation/);
  assert.equal(pickerRefusal(pointed, { id: 'picker-1', threadId: 'a', action: 'address' }), null);
});
