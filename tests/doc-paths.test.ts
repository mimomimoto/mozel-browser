// The public documents name repository files (`src/main/door.ts`, short `main/door.ts`, `scripts/build.mjs`,
// `tests/door.test.ts` ...): each one named must exist, so a reader who follows a pointer finds the file. A removed or
// planned file is named without its folder and said to be removed or planned; a file in the user's profile is written
// under `<profile>/`, an example with a placeholder (`tests/<name>.test.ts`). The documents also point at nothing that
// stays out of the public repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
/** The documents published with the code. */
const DOCS = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'docs/ARCHITECTURE.md',
  'docs/SECURITY.md',
  'docs/RELEASE.md',
  'docs/PROTOCOLS.md',
  ...readdirSync(path.join(root, 'docs/release-notes'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/release-notes/${f}`),
];
/** A repository path: an optional top folder, then a src/ folder or a top folder, then a file with its extension. */
const PATH = /(?<![\w./@<>-])((?:src\/|scripts\/|tests\/|packaging\/|assets\/)?(?:main|shared|renderer|preload|keeper|scripts|tests|packaging|assets)\/[\w./-]*[\w-]\.(?:ts|mjs|js|cjs|json|md|swift|html|css|plist|svg|png|txt))(?![\w/])/g;
/** Pointers at things not in the public repository. (`CLAUDE.md` may be named: agents' instruction files are a product fact.) */
const PRIVATE = /docs\/DESIGN|DESIGN\.md|DESIGN §|docs\/concepts|docs\/VISION|VISION\.md|docs\/decisions|context\.md|handover\.md|`archive\/|\barchive\/(src|tests|assets)|\be2e\/|playwright\.config|npm run e2e|§\d/;

/** Every path a document names, with its line. */
function named(file: string): { path: string; line: number }[] {
  const text = readFileSync(path.join(root, file), 'utf8');
  return [...text.matchAll(PATH)].map((m) => ({ path: m[1]!, line: text.slice(0, m.index).split('\n').length }));
}

/** `main/x.ts` is short for `src/main/x.ts`; a path with a top folder is taken as is. */
function exists(p: string): boolean {
  const candidates = /^(src|scripts|tests|packaging|assets)\//.test(p) ? [p] : [`src/${p}`, p];
  return candidates.some((c) => existsSync(path.join(root, c)));
}

test('every file a public document names is in the repository', () => {
  const missing = DOCS.flatMap((doc) => named(doc).filter((n) => !exists(n.path)).map((n) => `${doc}:${n.line}: ${n.path}`));
  assert.deepEqual(missing, []);
});

test('the check reads the forms the documents use', () => {
  // Without this the first test could pass by matching nothing.
  const all = DOCS.flatMap((doc) => named(doc).map((n) => n.path));
  for (const form of ['src/main/door.ts', 'main/door.ts', 'shared/door.ts', 'scripts/package.mjs', 'tests/release.test.ts']) assert.ok(all.includes(form), form);
  assert.ok(all.length > 200, `only ${all.length} paths read`);
});

test('no public document points at what stays private', () => {
  const hits = DOCS.flatMap((doc) =>
    readFileSync(path.join(root, doc), 'utf8')
      .split('\n')
      .flatMap((line, i) => (PRIVATE.test(line) ? [`${doc}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])),
  );
  assert.deepEqual(hits, []);
});
