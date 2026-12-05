// A repository from elsewhere (shared/repos.ts): what may be cloned and the folder it lands in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloneSource, projectName, projectNameFrom, repoName } from '../src/shared/repos.ts';

test('what may be cloned: https, ssh, git, user@host:path and owner/repo; never a local path, a file address or a program', () => {
  assert.deepEqual(cloneSource('https://github.com/acme/atlas.git'), { url: 'https://github.com/acme/atlas.git', name: 'atlas' });
  assert.deepEqual(cloneSource(' https://gitlab.com/acme/sub/atlas/ '), { url: 'https://gitlab.com/acme/sub/atlas/', name: 'atlas' });
  assert.deepEqual(cloneSource('git@github.com:acme/atlas.git'), { url: 'git@github.com:acme/atlas.git', name: 'atlas' });
  assert.deepEqual(cloneSource('ssh://git@host:2222/acme/atlas'), { url: 'ssh://git@host:2222/acme/atlas', name: 'atlas' });
  assert.deepEqual(cloneSource('git://127.0.0.1:9418/atlas.git'), { url: 'git://127.0.0.1:9418/atlas.git', name: 'atlas' });
  assert.deepEqual(cloneSource('acme/atlas'), { url: 'https://github.com/acme/atlas.git', name: 'atlas' });
  assert.deepEqual(cloneSource('acme/atlas.git'), { url: 'https://github.com/acme/atlas.git', name: 'atlas' });
  // A query does no harm over https; the folder is named without it.
  assert.deepEqual(cloneSource('https://host/a?x'), { url: 'https://host/a?x', name: 'a' });
  for (const refused of ['', '/etc', './atlas', '../atlas', 'file:///etc', 'ext::sh -c x', 'ext::git', '--upload-pack=touch', 'http://example.com/a.git', 'ftp://host/a', '.hidden/atlas', 'a b/c', 'https://host/']) {
    assert.equal(typeof cloneSource(refused), 'string', refused);
  }
});

test('the folder a clone lands in, and a repository’s name from a folder, keep to the letters git and hosts take', () => {
  assert.equal((cloneSource('https://host/acme/my%20repo.git') as { name: string }).name, 'my-20repo');
  assert.equal((cloneSource('https://host/acme/..git') as unknown as string).length > 0, true);
  assert.equal(repoName('/Users/me/projects/My App'), 'My-App');
  assert.equal(repoName('/Users/me/projects/atlas/'), 'atlas');
  assert.equal(repoName('/'), 'project');
});

test('a new project’s name: one word a folder can carry, said why not otherwise', () => {
  assert.deepEqual(projectName('  atlas '), { name: 'atlas' });
  assert.deepEqual(projectName('my notes 2'), { name: 'my notes 2' });
  assert.deepEqual(projectName('アトラス'), { name: 'アトラス' });
  assert.equal(projectName(''), 'A project needs a name');
  assert.equal(projectName('.hidden'), 'A name does not begin with a dot or a dash');
  assert.equal(projectName('--upload-pack=x'), 'A name does not begin with a dot or a dash');
  assert.equal(projectName('a/b'), 'Letters, digits, spaces, dots, dashes and underscores only');
  assert.equal(projectName('..'), 'A name does not begin with a dot or a dash');
  assert.equal(projectName('x'.repeat(101)), 'A name of 100 characters at most');
});

test('a quick chat’s project is named from its title: its first words, in lower case, joined by dashes', () => {
  assert.equal(projectNameFrom('Make a landing page for the café!'), 'make-a-landing-page-for-the-café');
  assert.equal(projectNameFrom('献立アプリを作って'), '献立アプリを作って');
  assert.equal(projectNameFrom('A very long title that goes on and on beyond any folder name'), 'a-very-long-title-that-goes-on-and-on');
  assert.equal(projectNameFrom('…?!'), '');
  // What it gives is a name the project's rule takes.
  for (const title of ['Make a landing page for the café!', '献立アプリを作って', 'v2.0 notes']) assert.equal(typeof projectName(projectNameFrom(title)), 'object');
});
