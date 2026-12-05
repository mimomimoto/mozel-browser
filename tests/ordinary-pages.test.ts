// The broom of the row above the list (shared/ordinary-pages.ts, main/state.ts): which tabs are
// ordinary pages, and Undo putting the closed ones back where they stood, as one change.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppState } from '../src/main/state.ts';
import { invokeSchemas, type Item } from '../src/shared/ipc.ts';
import { isOrdinaryPage } from '../src/shared/ordinary-pages.ts';
import { leaf, split as splitOf } from '../src/shared/layout.ts';
import { ValidationError } from '../src/shared/validate.ts';

/** A space with one of everything the broom must leave alone, and loose pages and a project's page it closes. */
function scene() {
  const state = AppState.createDefault();
  const space = () => state.getActiveSpace();
  const page = (name: string) => state.createWebItem(`https://${name}.example`, { background: true });
  const pinned = page('pinned');
  state.pinItem(pinned.id, true);
  const loose1 = page('one');
  const project = state.projectGroup('/w/atlas', 'atlas');
  const dev = page('dev');
  state.addToGroup(dev.id, project.id);
  const loose2 = page('two');
  const reading = page('reading');
  const own = state.createGroup(reading.id, 'Reading')!;
  const left = page('left');
  const right = page('right');
  state.createSplitFromTree(splitOf('row', leaf(left.id), leaf(right.id)), 'Split');
  const favorite = state.addFavorite('https://fav.example');
  const atFavorite = page('fav');
  state.keepItem(atFavorite.id, { favoriteId: favorite.id });
  const term = state.createTerminalItem({ sessionId: 's1', title: 'zsh', presetId: 'shell', cwd: '/w' }, { background: true });
  const editor = state.createBoardItem({ path: '/w/notes/plan.board' }, { background: true });
  const chat = state.createAgentItem({ threadId: 't1', title: 'chat', presetId: 'claude', cwd: '/w' }, { background: true });
  const loose3 = page('three');
  return { state, space, pinned, loose1, loose2, loose3, dev, project, reading, own, left, right, atFavorite, term, editor, chat };
}

test('an ordinary page is a page of the list: not pinned, not at a favorite, not in a split or in a folder of the user’s own, not an agent’s', () => {
  const s = scene();
  const item = (id: string): Item => s.state.getItem(id)!;
  const ordinary = (id: string) => isOrdinaryPage(item(id), s.space());
  for (const id of [s.loose1.id, s.loose2.id, s.loose3.id, s.dev.id]) assert.equal(ordinary(id), true, item(id).title || id);
  for (const id of [s.pinned.id, s.reading.id, s.left.id, s.right.id, s.atFavorite.id, s.term.id, s.editor.id, s.chat.id]) assert.equal(ordinary(id), false, item(id).kind);
  // An agent's own page (its profile), and a page in a window of its own or in picture in picture, stay too.
  const page = item(s.loose1.id) as Extract<Item, { kind: 'web' }>;
  assert.equal(isOrdinaryPage({ ...page, agent: { threadId: 't1', lent: false } }, s.space()), false);
  assert.equal(isOrdinaryPage({ ...page, poppedOut: true }, s.space()), false);
  assert.equal(isOrdinaryPage({ ...page, pip: true }, s.space()), false);
  assert.equal(isOrdinaryPage(undefined, s.space()), false);
});

test('main closes only the ordinary pages of that space it is asked about, and Undo puts each back where it stood, in its folder, with its time', () => {
  const s = scene();
  const { state } = s;
  state.activateItem(s.loose2.id);
  const timeOf = (id: string) => state.snapshot().lastActive[id];
  const times = new Map([s.loose1, s.loose2, s.loose3, s.dev].map((page) => [page.url, timeOf(page.id)]));
  const before = [...s.space().itemIds];
  const urlsBefore = before.map((id) => (state.getItem(id) as { url?: string }).url ?? id);
  // The renderer names what it counted, and more: the rest is left out.
  const asked = [s.loose1.id, s.loose2.id, s.loose3.id, s.dev.id, s.pinned.id, s.term.id, s.reading.id, s.left.id, 'not-a-tab'];
  const closing = state.beginClosingPages(s.space().id, asked)!;
  assert.deepEqual(new Set(closing.ids), new Set([s.loose1.id, s.loose2.id, s.loose3.id, s.dev.id]));
  // A page with unsaved changes may keep its tab when asked: that one is not counted.
  for (const id of [s.loose1.id, s.loose2.id, s.dev.id]) state.closeItem(id);
  assert.equal(state.endClosingPages(closing.id, [s.loose1.id, s.loose2.id, s.dev.id]), 3);
  assert.equal(s.space().itemIds.includes(s.loose3.id), true);
  const after = s.space().activeItemId;
  // Undo: all three come back, as one change, where they stood among what is still there.
  const back = state.bringPagesBack(closing.id);
  assert.equal(back, 3);
  const urls = s.space().itemIds.map((id) => (state.getItem(id) as { url?: string }).url ?? id);
  assert.deepEqual(urls, urlsBefore);
  const byUrl = (url: string) => Object.values(state.snapshot().items).find((item) => item.kind === 'web' && item.url === url)!;
  assert.equal(state.snapshot().spaces[0]!.groupOf[byUrl(s.dev.url).id], s.project.id, 'the project’s page is in its folder again');
  for (const url of [s.loose1.url, s.loose2.url, s.dev.url]) assert.equal(timeOf(byUrl(url).id), times.get(url), `${url} keeps its time`);
  // The one in front comes back to the front, since nothing else was brought there meanwhile.
  assert.notEqual(after, null);
  assert.equal(s.space().activeItemId, byUrl(s.loose2.url).id);
  // Reopen Closed Tab does not offer them a second time, and Undo again brings back nothing.
  assert.equal(state.reopenClosed()?.kind ?? null, null);
  assert.equal(state.bringPagesBack(closing.id), 0);
  assert.equal(before.length, s.space().itemIds.length);
});

test('Undo leaves the front where the user put it since, skips a page Reopen Closed Tab brought back, and keeps a folder that went out of it', () => {
  const s = scene();
  const { state } = s;
  state.activateItem(s.loose1.id);
  const closing = state.beginClosingPages(s.space().id, [s.loose1.id, s.loose2.id, s.dev.id])!;
  for (const id of closing.ids) state.closeItem(id);
  state.endClosingPages(closing.id, closing.ids);
  // Meanwhile: the user goes to the terminal, brings one page back by hand, and the project's folder goes.
  state.activateItem(s.term.id);
  const reopened = state.reopenClosedById(s.dev.id)!;
  assert.equal((reopened as { url: string }).url, s.dev.url);
  state.activateItem(s.term.id);
  state.ungroup(s.project.id);
  assert.equal(state.bringPagesBack(closing.id), 2);
  assert.equal(s.space().activeItemId, s.term.id, 'the front stays where the user put it');
  const pages = Object.values(state.snapshot().items).filter((item) => item.kind === 'web' && item.url === s.dev.url);
  assert.equal(pages.length, 1, 'the page brought back by hand is not doubled');
  // Nothing in a folder that is gone.
  assert.equal(Object.values(s.space().groupOf).includes(s.project.id), false);
});

test('more pages than Reopen Closed Tab keeps (twenty) all come back; another space’s tabs and an unknown space are refused', () => {
  const state = AppState.createDefault();
  const pages = Array.from({ length: 26 }, (_, i) => state.createWebItem(`https://p${i}.example`, { background: true }));
  const other = state.createSpace('Other');
  const there = state.createWebItem('https://there.example', { spaceId: other.id, background: true });
  const home = state.listSpaces()[0]!;
  assert.equal(state.beginClosingPages(home.id, [there.id]), null, 'not a tab of that space');
  assert.equal(state.beginClosingPages('no-such-space', pages.map((page) => page.id)), null);
  const closing = state.beginClosingPages(home.id, pages.map((page) => page.id))!;
  for (const id of closing.ids) state.closeItem(id);
  assert.equal(state.endClosingPages(closing.id, closing.ids), 26);
  assert.equal(home.itemIds.length, 0);
  assert.equal(state.bringPagesBack(closing.id), 26);
  assert.deepEqual(home.itemIds.map((id) => (state.getItem(id) as { url: string }).url), pages.map((page) => page.url));
  // Over IPC: ids only, and a bounded list.
  const schema = invokeSchemas['pages:close-ordinary'];
  assert.deepEqual(schema.parse({ spaceId: home.id, itemIds: [pages[0]!.id] }), { spaceId: home.id, itemIds: [pages[0]!.id] });
  assert.throws(() => schema.parse({ spaceId: home.id, itemIds: ['../../etc'] }), ValidationError);
  assert.throws(() => schema.parse({ spaceId: home.id, itemIds: Array.from({ length: 2001 }, () => pages[0]!.id) }), ValidationError);
  assert.throws(() => invokeSchemas['pages:bring-back'].parse({ closeId: 'x y' }), ValidationError);
});
