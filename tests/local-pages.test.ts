// Local pages an answer names: how a link to this machine is read (a path, `~/…`, a `file:` address, escapes undone),
// which words and which code count as a path, where a file stands among the folders a conversation shows pages from
// (links read through, `..` and links that lead out refused), what a key of a folder outside them serves, and that a
// page goes on to pages of its own folder only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODE_PATH, localPathOf, namesLocalFile, PLAIN_PATH, RUNS_SCRIPTS } from '../src/shared/local-pages.ts';
import { decideNavigation, decidePopup, pageKeyOf } from '../src/main/policy.ts';
import { PageRoots, PASSIVE_PAGE_CSP, PAGE_CSP, placeIn } from '../src/main/pages.ts';

test('a link to this machine is read as the path it names, however it was written', () => {
  assert.equal(localPathOf('file:///Users/me/proj/report.html'), '/Users/me/proj/report.html');
  assert.equal(localPathOf('file://localhost/Users/me/report.html'), '/Users/me/report.html');
  assert.equal(localPathOf('FILE:///Users/me/My%20Project/r%C3%A9sum%C3%A9.html'), '/Users/me/My Project/résumé.html');
  assert.equal(localPathOf('file://other-mac/Users/me/report.html'), null, 'another host is none of this Mac’s');
  assert.equal(localPathOf('/Users/me/my%20dir/space.html?tab=2#top'), '/Users/me/my dir/space.html');
  assert.equal(localPathOf('reports/sub.html'), 'reports/sub.html');
  assert.equal(localPathOf('~/Desktop/notes.md'), '~/Desktop/notes.md');
  assert.equal(localPathOf('broken%E0%A4%A.html'), 'broken%E0%A4%A.html', 'a broken escape stays as written');
  for (const href of ['https://example.com/a.html', 'http://localhost:3000/r.html', 'mailto:a@b.c', 'javascript:alert(1)', '#top', '']) assert.equal(localPathOf(href), null, href);
  assert.equal(namesLocalFile('file:///a/b.html'), true);
  assert.equal(namesLocalFile('reports/sub.html'), true);
  assert.equal(namesLocalFile('docs/README'), false, 'a folder or a word without an extension is not pressable');
  assert.equal(namesLocalFile('https://x.example/a.html'), false);
  assert.equal(RUNS_SCRIPTS.test('/a/b.html') && RUNS_SCRIPTS.test('/a/b.HTM') && RUNS_SCRIPTS.test('/a/b.svg'), true);
  assert.equal(RUNS_SCRIPTS.test('/a/b.md') || RUNS_SCRIPTS.test('/a/clip.mp4') || RUNS_SCRIPTS.test('/a/b.html.txt'), false);
});

test('a path written as plain words is found: whole ones in any script, a page by a relative path; the words around it stay', () => {
  const found = (text: string): string[] => [...text.matchAll(PLAIN_PATH)].map((match) => match[1]!);
  assert.deepEqual(found('The page is at /Users/me/proj/report.html.'), ['/Users/me/proj/report.html']);
  assert.deepEqual(found('構成表: /Users/me/proj/資料/レポート.htmlを作りました'), ['/Users/me/proj/資料/レポート.html']);
  assert.deepEqual(found('レポートはreports/summary.htmlです'), ['reports/summary.html']);
  assert.deepEqual(found('See reports/sub.html and ./a/b.htm, then ../up.html'), ['reports/sub.html', './a/b.htm', '../up.html']);
  assert.deepEqual(found('A film /tmp/x/clip.mp4, and ~/Desktop/notes.md'), ['/tmp/x/clip.mp4', '~/Desktop/notes.md']);
  assert.deepEqual(found('file:///Users/me/a.html'), [], 'a file: address is the link’s, not a path in words');
  assert.deepEqual(found('/usr/bin/env node, and/or'), []);
  // A relative path only for a page: a relative name of another kind is a word.
  assert.deepEqual(found('see notes.md and src/app.ts'), []);
});

test('a path written as code: folders in any script, a whole path with spaces when it ends in a kind Mozel shows', () => {
  for (const code of ['reports/sub.html', '/Users/me/資料/レポート.html', '/Users/me/My Project/report.html', '~/My Notes/plan.md', 'src/app.ts:12', 'report.html']) assert.equal(CODE_PATH.test(code), true, code);
  for (const code of ['/usr/bin/python script.py', 'npm run build', 'a b', '/bin/rm -rf x.txt.sh']) assert.equal(CODE_PATH.test(code), false, code);
});

test('a file is placed in the outermost folder that holds it, both read through links; one that leads out is nowhere', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-local-pages-')));
  const proj = path.join(base, 'proj');
  const worktree = path.join(proj, '.claude', 'worktrees', 'wt');
  const outside = path.join(base, 'outside');
  for (const dir of [path.join(proj, 'reports'), worktree, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(proj, 'reports', 'sub.html'), '<h1>Sub</h1>');
  writeFileSync(path.join(worktree, 'out.html'), '<h1>Worktree</h1>');
  writeFileSync(path.join(outside, 'secret.html'), '<h1>Secret</h1>');
  // A link inside the project to a file outside it, and to a folder outside it.
  symlinkSync(path.join(outside, 'secret.html'), path.join(proj, 'innocent.html'));
  symlinkSync(outside, path.join(proj, 'linked-dir'));
  // A link to the project itself, named among the folders.
  symlinkSync(proj, path.join(base, 'proj-link'));
  assert.deepEqual(await placeIn(path.join(proj, 'reports', 'sub.html'), [proj]), { root: proj, relative: path.join('reports', 'sub.html') });
  // In a worktree inside the project: the outermost folder, so that `../` of a page reaches the project's own files.
  assert.deepEqual(await placeIn(path.join(worktree, 'out.html'), [worktree, proj]), { root: proj, relative: path.join('.claude', 'worktrees', 'wt', 'out.html') });
  assert.deepEqual(await placeIn(path.join(worktree, 'out.html'), [worktree]), { root: worktree, relative: 'out.html' });
  // `..` that climbs out, a link to a file outside, a file through a linked folder outside: nowhere.
  assert.equal(await placeIn(path.join(proj, 'reports', '..', '..', 'outside', 'secret.html'), [proj]), null);
  assert.equal(await placeIn(path.join(proj, 'innocent.html'), [proj]), null);
  assert.equal(await placeIn(path.join(proj, 'linked-dir', 'secret.html'), [proj]), null);
  assert.equal(await placeIn(path.join(outside, 'secret.html'), [proj, worktree]), null);
  // A folder named through a link is the folder it leads to.
  assert.deepEqual(await placeIn(path.join(proj, 'reports', 'sub.html'), [path.join(base, 'proj-link')]), { root: proj, relative: path.join('reports', 'sub.html') });
  // Not there, not absolute, or the folder itself: nowhere.
  assert.equal(await placeIn(path.join(proj, 'gone.html'), [proj]), null);
  assert.equal(await placeIn(path.join(proj, 'reports', 'sub.html'), ['relative/proj', path.join(base, 'missing')]), null);
  assert.equal(await placeIn(proj, [proj]), null);
});

test('a key says whether its folder shows pages; one of an earlier build does not say, and keys kept on disk keep the word', () => {
  let saved: Record<string, unknown> = { ['a'.repeat(32)]: '/work/earlier', ['b'.repeat(32)]: { root: '/work/flagged', pages: false }, ['c'.repeat(32)]: { root: '/work/odd', pages: 'yes' } };
  const store = { load: () => saved, save: (keys: Record<string, unknown>) => void (saved = { ...keys }) };
  const roots = new PageRoots(store);
  assert.deepEqual(roots.entry('a'.repeat(32)), { root: '/work/earlier', pages: null });
  assert.deepEqual(roots.entry('b'.repeat(32)), { root: '/work/flagged', pages: false });
  assert.equal(roots.entry('c'.repeat(32)), undefined, 'a word that is no yes or no is not taken');
  const project = roots.address('/work/atlas', 'report.html', true);
  const elsewhere = roots.address('/Users/me/Downloads', 'notes.md', false);
  assert.equal(roots.entry(new URL(project).host)?.pages, true);
  assert.equal(roots.entry(new URL(elsewhere).host)?.pages, false);
  // The same folder keeps its key and takes the newest word.
  assert.equal(new URL(roots.address('/Users/me/Downloads', 'other.md', true)).host, new URL(elsewhere).host);
  assert.equal(roots.entry(new URL(elsewhere).host)?.pages, true);
  // Saved: a key in the older format stays a bare folder; a new one carries its pages flag.
  assert.equal(saved['a'.repeat(32)], '/work/earlier');
  assert.deepEqual(saved[new URL(project).host], { root: '/work/atlas', pages: true });
  const next = new PageRoots(store);
  assert.equal(next.entry(new URL(project).host)?.pages, true);
  // A folder outside every project's runs nothing of what it serves.
  assert.match(PASSIVE_PAGE_CSP, /script-src 'none'/);
  assert.doesNotMatch(PASSIVE_PAGE_CSP, /unsafe-inline'[^;]*script|script-src 'self'/);
  assert.equal(PASSIVE_PAGE_CSP.replace("script-src 'none'", "script-src 'self' 'unsafe-inline'"), PAGE_CSP);
});

test('an address names its file again, whatever follows it and under whichever folder’s key', () => {
  const roots = new PageRoots();
  const inProject = roots.address('/work/atlas', path.join('My Notes', 'résumé 1.html'), true);
  assert.equal(roots.fileOf(inProject), '/work/atlas/My Notes/résumé 1.html');
  assert.equal(roots.fileOf(`${inProject}?tab=2#top`), '/work/atlas/My Notes/résumé 1.html');
  // Served from a folder around it: another address, the same file.
  const fromAround = roots.address('/work', path.join('atlas', 'My Notes', 'résumé 1.html'), true);
  assert.notEqual(fromAround, inProject);
  assert.equal(roots.fileOf(fromAround), roots.fileOf(inProject));
  for (const other of [`mozel-page://${'0'.repeat(32)}/report.html`, 'https://example.com/report.html', 'mozel-page://short/report.html', '', `${inProject.slice(0, 46)}%E0%A4%A.html`]) assert.equal(roots.fileOf(other), null, other);
});

test('a page of an agent’s folder goes on to pages of its own folder only; no web page goes to one', () => {
  const a = 'mozel-page://0123456789abcdef0123456789abcdef';
  const b = 'mozel-page://fedcba9876543210fedcba9876543210';
  assert.equal(pageKeyOf(`${a}/report.html`), '0123456789abcdef0123456789abcdef');
  assert.equal(pageKeyOf('https://example.com/'), null);
  // Mozel's own loads name no page that asks: they go anywhere a page may be shown.
  assert.deepEqual(decideNavigation(`${b}/x.html`), { action: 'allow' });
  // A link of the page: its own folder yes, another folder's key no, and a web page never.
  assert.deepEqual(decideNavigation(`${a}/reports/sub.html`, `${a}/report.html`), { action: 'allow' });
  assert.equal(decideNavigation(`${b}/x.html`, `${a}/report.html`).action, 'deny');
  assert.deepEqual(decideNavigation(`${a}/report.html`, 'https://evil.example/'), { action: 'deny', reason: 'a page of another folder' });
  assert.equal(decideNavigation(`${a}/report.html`, 'about:blank').action, 'deny');
  // The web stays the web for such a page.
  assert.deepEqual(decideNavigation('https://example.com/', `${a}/report.html`), { action: 'allow' });
  assert.equal(decideNavigation('file:///etc/passwd', `${a}/report.html`).action, 'deny');
  // A window it opens: the same rule.
  assert.equal(decidePopup(`${a}/sub.html`, `${a}/report.html`), 'adopt');
  assert.equal(decidePopup(`${b}/x.html`, `${a}/report.html`), 'deny');
  assert.equal(decidePopup(`${a}/x.html`, 'https://evil.example/'), 'deny');
});
