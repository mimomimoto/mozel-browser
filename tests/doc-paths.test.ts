// The public documents name files of the repository (`src/main/door.ts`, `main/door.ts` for short, `scripts/build.mjs`,
// `e2e/keeper.spec.ts` …): each one named must be there, so that a reader who follows a pointer finds the file. A file
// that is gone, or was only planned, is named without its folder (`paseo-agent.ts`) and said to be removed or planned;
// a file of the user's profile is written under `<profile>/`, an example with a placeholder (`tests/<name>.test.ts`).
// The documents also point at nothing that stays out of the public repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
/** The documents published with the code (the design log and the product notes are not). */
const DOCS = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'docs/ARCHITECTURE.md',
  'docs/SECURITY.md',
  'docs/RELEASE.md',
  'docs/PROTOCOLS.md',
  ...readdirSync(path.join(root, 'docs/decisions'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/decisions/${f}`),
];
/** A path of the repository: an optional top folder, then a folder of src/ or a top folder, then a file with its extension. */
const PATH = /(?<![\w./@<>-])((?:src\/|scripts\/|tests\/|e2e\/|packaging\/|assets\/)?(?:main|shared|renderer|preload|keeper|scripts|tests|e2e|packaging|assets)\/[\w./-]*[\w-]\.(?:ts|mjs|js|cjs|json|md|swift|html|css|plist|svg|png|txt))(?![\w/])/g;
/**
 * Pointers at what stays private. (`CLAUDE.md` may be named: agents' instruction files are a product fact in the
 * decisions about agents.)
 */
const PRIVATE = /docs\/DESIGN|DESIGN\.md|DESIGN §|docs\/concepts|docs\/VISION|VISION\.md|context\.md|handover\.md|`archive\/|\barchive\/(src|tests|e2e|assets)|§\d/;

/** Every path a document names, with its line. */
function named(file: string): { path: string; line: number }[] {
  const text = readFileSync(path.join(root, file), 'utf8');
  return [...text.matchAll(PATH)].map((m) => ({ path: m[1]!, line: text.slice(0, m.index).split('\n').length }));
}

/** `main/x.ts` is short for `src/main/x.ts`; a path with a top folder is read as it stands. */
function exists(p: string): boolean {
  const candidates = /^(src|scripts|tests|e2e|packaging|assets)\//.test(p) ? [p] : [`src/${p}`, p];
  return candidates.some((c) => existsSync(path.join(root, c)));
}

test('every file a public document names is in the repository', () => {
  const missing = DOCS.flatMap((doc) => named(doc).filter((n) => !exists(n.path)).map((n) => `${doc}:${n.line}: ${n.path}`));
  assert.deepEqual(missing, []);
});

test('the check reads the forms the documents use', () => {
  // Without this the first test could pass by matching nothing.
  const all = DOCS.flatMap((doc) => named(doc).map((n) => n.path));
  for (const form of ['src/main/door.ts', 'main/door.ts', 'shared/door.ts', 'scripts/package.mjs', 'e2e/guard.spec.ts']) assert.ok(all.includes(form), form);
  assert.ok(all.length > 300, `only ${all.length} paths read`);
});

test('no public document points at what stays private', () => {
  const hits = DOCS.flatMap((doc) =>
    readFileSync(path.join(root, doc), 'utf8')
      .split('\n')
      .flatMap((line, i) => (PRIVATE.test(line) ? [`${doc}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])),
  );
  assert.deepEqual(hits, []);
});
