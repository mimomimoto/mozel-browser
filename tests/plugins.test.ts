// Claude Code's plugins and the skills (shared/plugins.ts), read from what Claude Code 2.1.319
// printed on this Mac (tests/fixtures/claude-plugin-*: its list, and the details of a plugin with skills and of one with
// a language server), and from a skill's own frontmatter.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pluginDetailsFrom, pluginsFrom, skillFrom, tokensFrom } from '../src/shared/plugins.ts';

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

test('a plugin’s details: its parts with their notes, what it adds to every session, and each part’s cost', () => {
  const read = pluginDetailsFrom(fixture('claude-plugin-details-skills.txt'));
  assert.ok(read.description.startsWith('Superpowers teaches Claude brainstorming'));
  assert.deepEqual(read.parts.map((part) => [part.kind, part.count]), [['Skills', 15], ['Agents', 0], ['Hooks', 1], ['MCP servers', 0], ['LSP servers', 0]]);
  assert.deepEqual(read.parts[2], { kind: 'Hooks', count: 1, names: 'SessionStart', note: 'harness-only — no model context cost' });
  assert.ok(read.parts[0]!.names.startsWith('brainstorming, diagnosing-superpowers'));
  assert.equal(read.alwaysOn, 848);
  assert.equal(read.each.length, 15);
  assert.deepEqual(read.each.find((part) => part.name === 'subagent-driven-development'), { name: 'subagent-driven-development', alwaysOn: 40, onInvoke: 11_800 });
  assert.deepEqual(read.each.find((part) => part.name === 'requesting-code-review'), { name: 'requesting-code-review', alwaysOn: 40, onInvoke: 1000 });
  const lsp = pluginDetailsFrom(fixture('claude-plugin-details-lsp.txt'));
  assert.equal(lsp.alwaysOn, 0);
  assert.deepEqual(lsp.parts.at(-1), { kind: 'LSP servers', count: 1, names: 'clangd', note: 'out-of-process tooling; no model context cost' });
  assert.deepEqual(lsp.each, []);
});

test('tokens and a skill’s frontmatter are read as written', () => {
  assert.equal(tokensFrom('~848 tok'), 848);
  assert.equal(tokensFrom('~2.4k'), 2400);
  assert.equal(tokensFrom('—'), null);
  assert.deepEqual(skillFrom('---\nname: ui-craft\ndescription: "Design quality pass:  contrast,\n  spacing"\n---\nbody', 'folder'), { name: 'ui-craft', description: 'Design quality pass: contrast,' });
  assert.deepEqual(skillFrom('no frontmatter', 'release-check'), { name: 'release-check', description: '' });
});
