// The harness in place (shared/harness-place.ts, renderer/lib/place-layout.ts, main/harness.ts): a file's own list
// items with their lines, a subagent's head, the clusters of a map, the links a check found, and where the picture puts
// things (no cluster over another or over the face, a link's card over no word, the page never wider than its width).
// The reader is run against a home and a project made here.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HarnessDesk, readHarness } from '../src/main/harness.ts';
import { agentPlace, conflictLines, countWords, headOf, linksOf, placeOf, quoteAt, ruleKind, rulesOf, subagentFrom, troubleOf } from '../src/shared/harness-place.ts';
import type { HarnessConflict, HarnessMap } from '../src/shared/harness.ts';
import { boxesOf, bracket, layoutPlace, placeCard, routeWire, rowBox, type Box, type LayoutCluster } from '../src/renderer/lib/place-layout.ts';

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('a file’s own list items: their lines, the heading above, a kind where it is obvious; not in fences or the head', () => {
  const text = [
    '---',
    'name: x',
    '- not an item: the head',
    '---',
    '# Build',
    'Prose is no item.',
    '- `npm run typecheck` before each commit.',
    '* **Never** commit straight to main.',
    '  - a nested item belongs to the one above',
    '- See [the notes](docs/NOTES.md).',
    '',
    '## Style',
    '1. English in code.',
    '2) One idea per commit.',
    '```md',
    '- inside a fence',
    '```',
    '- [ ] a task item',
    '---',
    '* * *',
  ].join('\n');
  const { rules, total } = rulesOf(text);
  assert.equal(total, 6);
  assert.deepEqual(
    rules.map((one) => [one.line, one.kind, one.under, one.text]),
    [
      [7, 'cmd', 'Build', 'npm run typecheck before each commit.'],
      [8, 'rule', 'Build', 'Never commit straight to main.'],
      [10, 'ref', 'Build', 'See the notes.'],
      [13, 'rule', 'Style', 'English in code.'],
      [14, 'rule', 'Style', 'One idea per commit.'],
      [18, 'rule', 'Style', 'a task item'],
    ],
  );
  assert.equal(rules[1]!.source, '* **Never** commit straight to main.');
  // The first ten, and how many there are.
  const many = rulesOf(Array.from({ length: 14 }, (_, index) => `- rule ${index + 1}`).join('\n'));
  assert.deepEqual([many.rules.length, many.total, many.rules.at(-1)!.line], [10, 14, 10]);
  assert.deepEqual([ruleKind('[[wiki link]] and more'), ruleKind('@docs/a.md'), ruleKind('Read `docs/SECURITY.md` first'), ruleKind('Read the whole diff first.'), ruleKind('`git status` is safe')], ['ref', 'ref', 'ref', 'rule', 'cmd']);
});

test('a quote’s line in its file, and a check’s pairs with the lines they begin on', () => {
  const text = '# A\n- Always commit straight to main.\n- Other.\n';
  assert.deepEqual(quoteAt(text, ' Always commit straight to main. '), { line: 2, source: '- Always commit straight to main.' });
  assert.equal(quoteAt(text, 'Never'), null);
  const conflict: HarnessConflict = { fileA: '/a/CLAUDE.md', quoteA: 'Always commit straight to main.', fileB: '/b/CLAUDE.md', quoteB: 'Never commit', why: 'One asks for what the other forbids.' };
  const lined = conflictLines(conflict, new Map([['/a/CLAUDE.md', text], ['/b/CLAUDE.md', 'x\n\nNever commit straight to main.\n']]));
  assert.deepEqual([lined.lineA, lined.sourceA, lined.lineB, lined.sourceB], [2, '- Always commit straight to main.', 3, 'Never commit straight to main.']);
});

test('a subagent’s head: its name, what it is for, the tools and skills it names, its prompt', () => {
  const text = '---\nname: reviewer\ndescription: Reviews a diff\n  and changes nothing\ntools: Read, Grep, Glob\nskills:\n  - release-check\n  - "ui-craft"\nmodel: sonnet\n---\nYou review.\n- Never edit a file.\n';
  assert.deepEqual(headOf(text).fields.get('skills'), ['release-check', 'ui-craft']);
  const agent = subagentFrom(text, { id: '/p/.claude/agents/reviewer.md', name: 'reviewer-file', origin: 'project', path: '/p/.claude/agents/reviewer.md', bytes: text.length });
  assert.deepEqual([agent.name, agent.description, agent.tools, agent.skills, agent.model, agent.ruleTotal], ['reviewer', 'Reviews a diff and changes nothing', ['Read', 'Grep', 'Glob'], ['release-check', 'ui-craft'], 'sonnet', 1]);
  assert.ok(agent.tokens > 0);
  // Without a head: its file's name, and nothing named.
  const plain = subagentFrom('Run the tests.\n', { id: 'f', name: 'tester', origin: 'user', path: 'f', bytes: 15 });
  assert.deepEqual([plain.name, plain.tools, plain.skills, plain.model], ['tester', [], [], null]);
});

function sampleMap(): HarnessMap {
  const part = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, origin: 'project' as const, path: id, bytes: 100, detail: id, editable: true, mark: null, ...extra });
  return {
    threadId: 't',
    driver: 'claude',
    cwd: '/p',
    root: '/p',
    known: true,
    canAsk: true,
    readAt: 1,
    layers: [
      { kind: 'memory', when: 'always', sum: '', parts: [part('/h/MEMORY.md', 'auto memory · 2 notes', { tokens: 30 })] },
      { kind: 'instructions', when: 'start', sum: '', parts: [part('/h/CLAUDE.md', '.claude/CLAUDE.md', { tokens: 20, rules: [{ line: 2, text: 'Always commit straight to main.', kind: 'rule', under: '', source: '- Always commit straight to main.' }], ruleTotal: 1 }), part('/p/CLAUDE.md', 'p/CLAUDE.md', { tokens: 50, rules: [{ line: 3, text: 'Typecheck.', kind: 'rule', under: 'Build', source: '- Typecheck.' }], ruleTotal: 14 })] },
      { kind: 'skills', when: 'used', sum: '', parts: [part('/p/.claude/skills/demo/SKILL.md', 'demo', { tokens: 12 })] },
      { kind: 'mcp', when: 'start', sum: '', parts: [part('/p/.mcp.json#mcp:docs', 'docs · HTTP', { editable: false })] },
      { kind: 'hooks', when: 'event', sum: '', parts: [part('s#a', 'guard.sh', { editable: false, events: ['PreToolUse (Bash)'] }), part('s#b', 'gone.sh', { editable: false, broken: true })] },
      { kind: 'leaves', when: 'always', sum: '', parts: [part('mozel-access', 'Ask first', { editable: false, path: null }), part('/p/.claude/settings.json', 'settings.json · 1 allow', { editable: false, counts: { allow: 1, ask: 0, deny: 0 } }), part('subagents', 'subagents · 1', { editable: false, path: null })] },
    ],
    subagents: [{ id: '/p/.claude/agents/reviewer.md', name: 'reviewer', origin: 'project', path: '/p/.claude/agents/reviewer.md', bytes: 50, description: 'Reviews', tools: ['Read', 'Grep'], skills: ['demo', 'elsewhere'], model: null, tokens: 9, rules: [], ruleTotal: 0 }],
    commands: [part('/p/.claude/commands/ship.md', '/ship', { editable: false })],
  };
}

test('the clusters of a map: context, skills, commands, the plugins that are on, servers, permissions, hooks; subagents as characters', () => {
  const view = placeOf(sampleMap(), [
    { id: 'web-qa@x', name: 'web-qa', version: '1.0.0', scope: 'user', enabled: true },
    { id: 'off@x', name: 'off', version: '1', scope: 'user', enabled: false },
  ]);
  assert.deepEqual(
    view.clusters.map((one) => [one.id, one.parts.map((part) => part.label), one.tokens]),
    [
      ['context', ['auto memory', '.claude/CLAUDE.md', 'p/CLAUDE.md'], 100],
      ['skills', ['demo'], 12],
      ['commands', ['/ship'], null],
      ['plugins', ['web-qa'], null],
      ['servers', ['docs'], null],
      ['permissions', ['Ask first', 'settings.json'], null],
      ['hooks', ['guard.sh', 'gone.sh'], null],
    ],
  );
  assert.equal(view.tokens, 112);
  assert.deepEqual(view.agents.map((one) => one.name), ['reviewer']);
  assert.equal(countWords(view), '3 files · 1 skill · 1 command · 1 plugin · 1 server · 2 permission sets · 2 hooks · 1 sub-agent');
  // A subagent at the centre: its own prompt, the skills it names (its file where the map has one), the tools it names.
  const centred = agentPlace(sampleMap(), sampleMap().subagents![0]!);
  assert.deepEqual(centred.clusters.map((one) => [one.id, one.parts.map((part) => [part.label, part.path])]), [
    ['prompt', [['reviewer', '/p/.claude/agents/reviewer.md']]],
    ['skills', [['demo', '/p/.claude/skills/demo/SKILL.md'], ['elsewhere', null]]],
    ['tools', [['Read', null], ['Grep', null]]],
  ]);
  assert.deepEqual([centred.tokens, centred.agents.length], [9, 0]);
});

test('a check’s pairs become links between two lines, a line past the first ten joins its part’s rows, and both parts carry a red dot', () => {
  const view = placeOf(sampleMap());
  const found: HarnessConflict[] = [
    { fileA: '/h/CLAUDE.md', quoteA: 'Always', fileB: '/p/CLAUDE.md', quoteB: 'Never', why: 'One forbids the other.', lineA: 2, sourceA: '- Always commit straight to main.', lineB: 12, sourceB: '- **Never** commit straight to main.' },
    // A file that is not in view, and a pair without lines: left out of the picture.
    { fileA: '/elsewhere.md', quoteA: 'x', fileB: '/p/CLAUDE.md', quoteB: 'y', why: '', lineA: 1, lineB: 3 },
    { fileA: '/h/CLAUDE.md', quoteA: 'x', fileB: '/p/CLAUDE.md', quoteB: 'y', why: '' },
  ];
  const { links, rows } = linksOf(view, found);
  assert.deepEqual(links, [{ a: { part: '/h/CLAUDE.md', line: 2 }, b: { part: '/p/CLAUDE.md', line: 12 }, kind: 'conflicts-with', why: 'One forbids the other.' }]);
  assert.deepEqual(rows.get('/p/CLAUDE.md')!.map((one) => [one.line, one.text]), [[3, 'Typecheck.'], [12, 'Never commit straight to main.']]);
  assert.deepEqual([...troubleOf(view, links)].sort(), ['/h/CLAUDE.md', '/p/CLAUDE.md', 's#b']);
});

const clusters = (open = false): LayoutCluster[] => [
  { id: 'context', head: 'context ≈1.9k', items: [{ key: 'a', d: 20 }, { key: 'b', d: 26 }, { key: 'c', d: 32 }], open: open ? { key: 'c', rows: 10, more: true } : null },
  { id: 'skills', head: 'skills ≈400', items: Array.from({ length: 6 }, (_, index) => ({ key: `s${index}`, d: 18 })), open: null },
  { id: 'commands', head: 'commands', items: [{ key: 'm', d: 18 }], open: null },
  { id: 'plugins', head: 'plugins', items: [{ key: 'p', d: 18 }], open: null },
  { id: 'servers', head: 'MCP servers', items: [{ key: 'v1', d: 18 }, { key: 'v2', d: 18 }, { key: 'v3', d: 18 }, { key: 'v4', d: 18 }], open: null },
  { id: 'permissions', head: 'permissions', items: [{ key: 'x', d: 18 }, { key: 'y', d: 18 }], open: null },
  { id: 'hooks', head: 'hooks', items: [{ key: 'h1', d: 18 }, { key: 'h2', d: 18 }], open: null },
  { id: 'agents', head: 'sub-agents', items: [{ key: 'agent:r', d: 30 }, { key: 'agent:t', d: 30 }], open: null },
];

test('the picture’s layout: a ring round the face at a width, a column below 600, nothing over anything, nothing past the edge', () => {
  for (const width of [1100, 760, 620, 560, 420, 320]) {
    for (const open of [false, true]) {
      const L = layoutPlace(clusters(open), width);
      assert.equal(L.column, width < 600, `column at ${width}`);
      const boxes = L.clusters.map((one) => one.box);
      for (const [index, one] of boxes.entries()) {
        assert.ok(one.x >= 0 && one.x + one.w <= L.W + 0.5, `inside the width at ${width}: ${JSON.stringify(one)}`);
        assert.ok(!overlaps(one, L.face.box), `clear of the face at ${width}`);
        for (const other of boxes.slice(index + 1)) assert.ok(!overlaps(one, other), `apart at ${width}${open ? ', open' : ''}`);
        assert.ok(one.y + one.h <= L.H, 'within the height');
      }
      // Every pebble and its name inside its cluster.
      for (const one of L.clusters) for (const item of one.items) assert.ok(item.label.x >= one.box.x - 0.5 && item.label.x + item.label.w <= one.box.x + one.box.w + 0.5 && item.y > one.box.y, `${item.key} in ${one.id} at ${width}`);
      if (open) {
        const context = L.clusters.find((one) => one.id === 'context')!;
        assert.ok(context.list && context.list.y >= Math.max(...context.items.map((item) => item.label.y + item.label.h)), 'the list under the pebbles');
        assert.ok(context.list.y + context.list.h <= context.box.y + context.box.h, 'the list inside its cluster');
      }
    }
  }
  // Room for links' cards above the list when asked for: the list moves down by it.
  const plain = layoutPlace(clusters(true), 900).clusters.find((one) => one.id === 'context')!;
  const withBand = layoutPlace(clusters(true).map((one) => (one.open ? { ...one, open: { ...one.open, band: 2 } } : one)), 900).clusters.find((one) => one.id === 'context')!;
  assert.equal(withBand.list!.y - plain.list!.y, 96);
  assert.ok(withBand.band && withBand.band.y + withBand.band.h <= withBand.list!.y);
});

test('a link’s card covers no word; its line takes the way across the fewest words; a bracket stays in the gutter', () => {
  const L = layoutPlace(clusters(true), 900);
  const { hard, soft } = boxesOf(L);
  const anchor = L.clusters.find((one) => one.id === 'context')!.items[0]!;
  const card = placeCard({ x: anchor.x, y: anchor.y, r: anchor.d / 2 }, { w: 200, h: 40 }, hard, soft, [], { W: L.W, H: L.H });
  for (const one of hard) assert.ok(!overlaps(card, one), `the card covers no word: ${JSON.stringify(one)}`);
  // Nowhere free in a box full of words: none, when only a free place will do.
  assert.equal(placeCard({ x: 50, y: 50, r: 5 }, { w: 80, h: 40 }, [{ x: 0, y: 0, w: 100, h: 100 }], [], [], { W: 100, H: 100 }, true), null);
  // A word straight between a row and its card: the line goes round it.
  const row = { x: 10, y: 100, w: 100, h: 26 };
  const to = { x: 300, y: 100, w: 100, h: 26 };
  const word = { x: 160, y: 104, w: 60, h: 18 };
  const route = routeWire(row, to, [word], { x: 10, y: 90, w: 100, h: 200 });
  assert.deepEqual(route.crossed, []);
  const list = { x: 20, y: 40, w: 300, h: 300 };
  const b = bracket(rowBox(list, 0), rowBox(list, 3), list, 600, { w: 90, h: 18 });
  assert.match(b.d, /^M320 59 H330 V149 H320$/);
  assert.ok(b.at.x >= 330 && b.at.x + b.at.w <= 600);
});

test('the reader: subagents and commands from their files, list items of each file of words, a hook whose script is gone, permission counts', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-place-')));
  const home = path.join(base, 'home');
  const proj = path.join(base, 'proj');
  mkdirSync(path.join(proj, '.git'), { recursive: true });
  write(path.join(proj, 'CLAUDE.md'), '# Build\n- Typecheck.\n- Never commit straight to main.\n');
  write(path.join(home, '.claude', 'CLAUDE.md'), '- Always commit straight to main.\n');
  write(path.join(proj, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\n- Step one.\n');
  write(path.join(proj, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews\ntools: Read, Grep\n---\n- Never edit.\n');
  write(path.join(home, '.claude', 'agents', 'helper.md'), 'Helps.\n');
  write(path.join(proj, '.claude', 'commands', 'ship.md'), '- Push it.\n');
  write(path.join(proj, '.claude', 'hooks', 'guard.sh'), '#!/bin/sh\n');
  write(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.sh' }] }], Stop: [{ hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/gone.sh' }, { type: 'command', command: 'bash .claude/hooks/relative.sh' }] }] }, permissions: { allow: ['Bash(npm test)', 'Read'], ask: ['Bash(git push)'], deny: ['Read(./.env)'] } }));
  const map = await readHarness({ threadId: 't1', driver: 'claude', cwd: proj, home, access: 'Ask first' });
  const part = (kind: string, name: string) => map.layers.find((layer) => layer.kind === kind)!.parts.find((one) => one.name === name)!;
  assert.deepEqual(part('instructions', 'proj/CLAUDE.md').rules!.map((one) => [one.line, one.text, one.under]), [[2, 'Typecheck.', 'Build'], [3, 'Never commit straight to main.', 'Build']]);
  assert.equal(part('skills', 'demo').ruleTotal, 1);
  // Only a script named by a whole path that is not there is broken; a relative one is not judged.
  assert.deepEqual(map.layers.find((layer) => layer.kind === 'hooks')!.parts.map((one) => [one.name, one.broken ?? false]), [['guard.sh', false], ['gone.sh', true], ['relative.sh', false]]);
  assert.deepEqual(part('leaves', 'settings.json · 2 allow · 1 ask · 1 refuse').counts, { allow: 2, ask: 1, deny: 1 });
  assert.deepEqual(map.subagents!.map((one) => [one.name, one.origin, one.tools, one.ruleTotal]), [['reviewer', 'project', ['Read', 'Grep'], 1], ['helper', 'user', [], 0]]);
  assert.deepEqual(map.commands!.map((one) => [one.name, one.origin, one.ruleTotal]), [['/ship', 'project', 1]]);
  // A check's pairs come back with the line each quote begins on.
  const desk = new HarnessDesk({
    home,
    map: () => Promise.resolve(map),
    // The model for small jobs through its host (`via`), never a program.
    program: () => Promise.resolve({ driver: 'claude' as const, model: null, via: () => Promise.resolve({ conflicts: [{ fileA: path.join(home, '.claude', 'CLAUDE.md'), quoteA: 'Always commit straight to main.', fileB: path.join(proj, 'CLAUDE.md'), quoteB: 'Never commit straight to main.', why: 'One forbids the other.' }] }) }),
  });
  const found = await desk.audit('t1');
  assert.deepEqual(found.map((one) => [one.lineA, one.lineB, one.sourceB]), [[1, 3, '- Never commit straight to main.']]);
});
