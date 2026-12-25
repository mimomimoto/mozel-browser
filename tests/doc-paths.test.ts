// The documents name files of this repository (`src/main/door.ts`, `scripts/build.mjs`, `tests/door.test.ts` …): each one
// named must be there, so that a reader who follows a pointer finds the file. A file in the user's profile is written under
// `<profile>/`, an example with a placeholder (`tests/<name>.test.ts`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const markdown = (dir: string): string[] => readdirSync(path.join(root, dir)).filter((name) => name.endsWith('.md')).map((name) => path.posix.join(dir, name));
const DOCS = [...markdown('.'), ...markdown('docs'), ...markdown('docs/release-notes')];
/** A path from one of the repository's folders to a file with its extension. */
const PATH = /(?<![\w./@<>-])((?:src|scripts|tests|packaging|assets)\/[\w./-]*[\w-]\.(?:ts|mjs|js|cjs|json|md|html|css|plist|svg|png|txt))(?![\w/])/g;

/** Every path a document names, with its line. */
function named(file: string): { path: string; line: number }[] {
  const text = readFileSync(path.join(root, file), 'utf8');
  return [...text.matchAll(PATH)].map((m) => ({ path: m[1]!, line: text.slice(0, m.index).split('\n').length }));
}

test('every file a document names is in the repository', () => {
  const missing = DOCS.flatMap((doc) => named(doc).filter((one) => !existsSync(path.join(root, one.path))).map((one) => `${doc}:${one.line}: ${one.path}`));
  assert.deepEqual(missing, []);
});

test('the check reads the forms the documents use', () => {
  // Without this the first test could pass by matching nothing.
  const all = DOCS.flatMap((doc) => named(doc).map((one) => one.path));
  for (const form of ['src/main/door.ts', 'src/shared/agent.ts', 'scripts/package.mjs', 'tests/contrast.test.ts']) assert.ok(all.includes(form), form);
  assert.ok(all.length > 100, `only ${all.length} paths read`);
});
