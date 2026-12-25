// A file or folder of this Mac typed or pasted into the address field: every way its path is written, what stands for a
// place and what stays words, what the palette offers for it, which key it is shown under, and that no path goes to the
// search engine as it is typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromHome, typedPath } from '../src/shared/local-pages.ts';
import { displayHost, SEARCH_ENGINE } from '../src/shared/url.ts';
import { ALONE_PAGE_CSP, PAGE_CSP, PageRoots } from '../src/main/pages.ts';
import { paletteAnswer, type PaletteSources } from '../src/main/palette.ts';
import { AppState } from '../src/main/state.ts';
import { Suggester } from '../src/main/suggest.ts';
import { typedPlace, type Found } from '../src/main/typed-file.ts';

test('a path is read as Finder, a shell and a link write it; words, web addresses and other computers’ files are none', () => {
  const first = (raw: string): string | undefined => typedPath(raw)?.paths[0];
  assert.equal(first('file:///Users/me/clip.mp4'), '/Users/me/clip.mp4');
  assert.equal(first('file://localhost/Users/me/clip.mp4'), '/Users/me/clip.mp4');
  assert.equal(first('file:/Users/me/clip.mp4'), '/Users/me/clip.mp4');
  assert.equal(first('  FILE:///Users/me/%E8%B3%87%E6%96%99/a%20b%23c.mp4#t=3 '), '/Users/me/資料/a b#c.mp4');
  assert.equal(first('/Users/me/My Film (1).mp4'), '/Users/me/My Film (1).mp4');
  assert.equal(first('~/Movies/clip.mp4'), '~/Movies/clip.mp4');
  for (const quoted of ["'/Users/me/a b.mp4'", '"/Users/me/a b.mp4"', '`/Users/me/a b.mp4`']) assert.equal(first(quoted), '/Users/me/a b.mp4', quoted);
  assert.ok(typedPath('/Users/me/My\\ Film\\ \\(1\\).mp4')?.paths.includes('/Users/me/My Film (1).mp4'), 'as a terminal writes it');
  assert.ok(typedPath('/Users/me/a%20b.html?tab=2#top')?.paths.includes('/Users/me/a b.html'), 'as a link writes it');
  assert.equal(first('/Users/me/100% #1?.mp4'), '/Users/me/100% #1?.mp4', 'a name may hold what ends an address');
  for (const none of ['clip.mp4', './clip.mp4', 'example.com/a.mp4', 'https://example.com/a.mp4', 'file://nas/films/a.mp4', '//cdn.example/a.js', 'what is /etc', '~me/x', 'file:', '', '/a\n/b']) assert.equal(typedPath(none), null, none);
  assert.deepEqual([typedPath('~/x')?.sure, typedPath('file:///x')?.sure, typedPath('/x')?.sure], [true, true, false]);
});

test('what stands at the path decides: a file, a folder, a name with nothing there; words that begin with a slash stay words', async () => {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-typed-')));
  mkdirSync(path.join(home, 'My Films'));
  const film = path.join(home, 'My Films', 'clip 1.mp4');
  writeFileSync(film, 'x');
  writeFileSync(path.join(home, 'a%20b.txt'), 'x');
  const at = (raw: string) => typedPlace(raw, home);
  for (const written of [film, pathToFileURL(film).href, '~/My Films/clip 1.mp4', `'${film}'`, film.replace(/ /g, '\\ '), '~/My%20Films/clip%201.mp4']) assert.deepEqual(await at(written), { path: film, found: 'file' }, written);
  assert.deepEqual(await at(path.join(home, 'a%20b.txt')), { path: path.join(home, 'a%20b.txt'), found: 'file' }, 'the name as it stands comes first');
  assert.deepEqual(await at(path.join(home, 'My Films')), { path: path.join(home, 'My Films'), found: 'folder' });
  // Nothing there: a wrong path where only a place can be meant, or where a file is named in a folder that is there.
  assert.deepEqual(await at('~/gone'), { path: path.join(home, 'gone'), found: 'none' });
  assert.deepEqual(await at('file:///nowhere/at all.mp4'), { path: '/nowhere/at all.mp4', found: 'none' });
  assert.deepEqual(await at(path.join(home, 'My Films', 'clip 2.mp4')), { path: path.join(home, 'My Films', 'clip 2.mp4'), found: 'none' });
  for (const words of ['/r/books', '/dev/null とは', '/usr/bin vs /usr/local/bin', '/etc/hosts 編集', '/imagine a cat.png', '24/7']) assert.equal(await at(words), null, words);
});

test('a disk that does not answer in time, and a folder Mozel may not look into, are a place all the same', async () => {
  const never = (): Promise<Found> => new Promise(() => undefined);
  assert.deepEqual(await typedPlace('/Volumes/nas/film.mp4', '/Users/me', 20, never), { path: '/Volumes/nas/film.mp4', found: 'late' });
  assert.deepEqual(await typedPlace('~/Desktop/film.mp4', '/Users/me', 20, () => Promise.resolve('closed')), { path: '/Users/me/Desktop/film.mp4', found: 'closed' });
});

const sources = (overrides: Partial<PaletteSources> = {}): PaletteSources => ({ items: [], activeItemId: null, history: () => [], searchTemplate: SEARCH_ENGINE.template, suggestions: true, home: '/Users/me', ...overrides });

test('the palette’s first row is the file, with what Return does and where it stands; a search is the last resort', () => {
  const film = '/Users/me/My Films/資料 #1.mp4';
  const answer = paletteAnswer(film, 'new', sources({ place: { path: film, found: 'file' } }));
  assert.deepEqual(answer.results[0], { id: 'file', title: '資料 #1.mp4', subtitle: 'Open in new tab · ~/My Films', icon: 'file', action: { kind: 'url', url: pathToFileURL(film).href } });
  assert.deepEqual(answer.results.map((row) => row.action.kind), ['url', 'search'], 'nothing is asked of an agent about a path');
  const row = (found: Found, name = film): string | undefined => paletteAnswer(name, 'current', sources({ place: { path: name, found } })).results[0]?.subtitle;
  assert.equal(row('file'), 'Open in this tab · ~/My Films');
  assert.equal(row('file', '/Users/me/report.pdf'), 'Open in its own app · ~');
  assert.equal(row('folder', '/Users/me/My Films/'), 'Open the folder · ~');
  assert.equal(row('none'), 'Nothing is there · ~/My Films');
  assert.equal(row('closed', '/Users/you/x.txt'), 'Mozel is not allowed to read it · /Users/you');
  assert.equal(row('late'), 'Open in this tab · ~/My Films');
  assert.equal(row('folder', '/'), 'Open the folder · /');
  // Words that begin with a slash are searched for, as ever.
  assert.deepEqual(paletteAnswer('/r/books', 'new', sources({ place: null })).results[0]?.action, { kind: 'search', query: '/r/books' });
});

test('an open tab that shows the file is offered beside it, told by its folder', () => {
  const state = AppState.createDefault();
  const film = '/Users/me/Films/clip.mp4';
  state.fileOfPage = (url) => (url.startsWith('mozel-page:') ? film : null);
  const item = state.createWebItem(`mozel-page://${'a'.repeat(32)}/clip.mp4`);
  const items = Object.values(state.snapshot().items);
  assert.deepEqual(items.map((one) => (one.kind === 'web' ? one.file : null)), [film]);
  const answer = paletteAnswer(pathToFileURL(film).href, 'new', sources({ items, place: { path: film, found: 'file' } }));
  assert.deepEqual(answer.results[1], { id: `i:${item.id}`, title: 'clip.mp4', subtitle: 'Switch to · ~/Films', icon: 'file', action: { kind: 'item', itemId: item.id } });
  // The file is told to the pages, never stored; outside Mozel the page goes by the file's own address.
  assert.doesNotMatch(JSON.stringify(state.serialize()), /Films/);
  assert.equal(state.addressOutside(item.url), 'file:///Users/me/Films/clip.mp4');
  assert.equal(state.addressOutside('https://example.com/a'), 'https://example.com/a');
});

test('a path is never sent for suggestions, as it is typed or whole', async () => {
  const asked: string[] = [];
  const suggester = new Suggester((url) => {
    asked.push(url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(['x', ['y']]) });
  });
  for (const typed of ['/Us', '/Users/me/secret', '~/Doc', '~/Documents/tax 2026.pdf', 'file:///Users/me/a b.mp4', "'/Users/me/a b.mp4'", '/r/books']) {
    assert.equal(paletteAnswer(typed, 'new', sources()).suggestable, false, typed);
    assert.deepEqual(await suggester.suggest(SEARCH_ENGINE, typed), [], typed);
  }
  assert.deepEqual(asked, []);
  assert.equal(paletteAnswer('what is /etc', 'new', sources()).suggestable, true);
});

test('a page from a folder of no project has a key of its own, beside that of the folder’s other files, and an origin of its own', () => {
  let saved: Record<string, unknown> = {};
  const store = { load: () => saved, save: (keys: Record<string, unknown>) => void (saved = { ...keys }) };
  const roots = new PageRoots(store);
  const keyOf = (address: string): string => new URL(address).host;
  const page = roots.address('/Users/me/Downloads', 'report.html', 'alone');
  const film = roots.address('/Users/me/Downloads', 'clip.mp4', false);
  assert.notEqual(keyOf(page), keyOf(film));
  assert.deepEqual(roots.entry(keyOf(page)), { root: '/Users/me/Downloads', pages: 'alone' });
  assert.equal(roots.entry(keyOf(film))?.pages, false, 'the page beside it does not let the other files’ key show pages');
  assert.equal(keyOf(roots.address('/Users/me/Downloads', 'other.html', 'alone')), keyOf(page));
  // After a restart both keys are what they were.
  const next = new PageRoots(store);
  assert.deepEqual([next.entry(keyOf(page))?.pages, next.entry(keyOf(film))?.pages], ['alone', false]);
  assert.equal(keyOf(next.address('/Users/me/Downloads', 'report.html', 'alone')), keyOf(page));
  // No origin of the folder's (it could read what stands beside it), no network, no forms, no frames.
  assert.ok(ALONE_PAGE_CSP.startsWith(`${PAGE_CSP}; sandbox `));
  assert.doesNotMatch(ALONE_PAGE_CSP, /allow-same-origin|allow-top-navigation|allow-forms/);
});

test('a folder opened in a private space is not written to disk, until something that is written names it', () => {
  let saved: Record<string, unknown> = {};
  const store = { load: () => saved, save: (keys: Record<string, unknown>) => void (saved = { ...keys }) };
  const roots = new PageRoots(store);
  const hidden = roots.address('/Users/me/private', 'clip.mp4', false, false);
  const plain = roots.address('/Users/me/Films', 'clip.mp4', false);
  assert.deepEqual(Object.values(saved), [{ root: '/Users/me/Films', pages: false }]);
  assert.equal(roots.fileOf(hidden), '/Users/me/private/clip.mp4', 'it is shown all the same');
  roots.keepNamedIn({ items: { a: { url: plain } } });
  assert.equal(JSON.stringify(saved).includes('private'), false);
  // A bookmark made there is kept with the others, and so is its folder.
  roots.keepNamedIn({ bookmarks: [{ url: hidden }] });
  assert.equal(JSON.stringify(saved).includes('/Users/me/private'), true);
  // So is a folder that is opened again outside the private space.
  const again = roots.address('/Users/me/other', 'a.png', false, false);
  assert.equal(JSON.stringify(saved).includes('/Users/me/other'), false);
  assert.equal(roots.address('/Users/me/other', 'a.png', false), again);
  assert.equal(JSON.stringify(saved).includes('/Users/me/other'), true);
});

test('a file of this Mac goes by its name, a path in the home folder by ~', () => {
  assert.equal(displayHost(`mozel-page://${'0'.repeat(32)}/reports/Q3%20%E8%A1%A8.html?x=1`), 'Q3 表.html');
  assert.equal(fromHome('/Users/me/Films', '/Users/me'), '~/Films');
  assert.equal(fromHome('/Users/me', '/Users/me'), '~');
  assert.equal(fromHome('/Users/me2/Films', '/Users/me'), '/Users/me2/Films');
});
