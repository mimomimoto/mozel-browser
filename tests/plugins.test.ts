// Claude Code's plugins and skills (shared/plugins.ts), read from what Claude Code 2.1.319 printed
// (tests/fixtures/claude-plugin-*) and from a skill's own frontmatter.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pluginsFrom, skillFrom } from '../src/shared/plugins.ts';

const fixture = (name: string): string => readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

test('the list keeps every user install, and a project or local install only for its own project', () => {
  const list = fixture('claude-plugin-list.json');
  assert.deepEqual(
    pluginsFrom(list, null).map((plugin) => [plugin.id, plugin.scope, plugin.enabled]),
    [
      ['clangd-lsp@claude-plugins-official', 'user', true],
      ['swift-lsp@claude-plugins-official', 'user', true],
    ],
  );
  const there = pluginsFrom(list, '/Users/me/work');
  assert.deepEqual(
    there.map((plugin) => plugin.id),
    ['clangd-lsp@claude-plugins-official', 'swift-lsp@claude-plugins-official', 'impeccable@impeccable', 'superpowers@claude-plugins-official', 'taste-skill@taste-skill'],
  );
  assert.deepEqual(there.find((plugin) => plugin.name === 'superpowers'), { id: 'superpowers@claude-plugins-official', name: 'superpowers', marketplace: 'claude-plugins-official', version: '7.0.0', scope: 'project', enabled: false, project: '/Users/me/work' });
  assert.deepEqual(pluginsFrom('not json', null), []);
  assert.deepEqual(pluginsFrom('[{"id":"no at sign","scope":"user"}]', null), []);
});

test('a skill’s frontmatter is read as written', () => {
  assert.deepEqual(skillFrom('---\nname: ui-craft\ndescription: "Design quality pass:  contrast,\n  spacing"\n---\nbody', 'folder'), { name: 'ui-craft', description: 'Design quality pass: contrast,' });
  assert.deepEqual(skillFrom('no frontmatter', 'release-check'), { name: 'release-check', description: '' });
});
