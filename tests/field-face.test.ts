// The typeface of what is typed: the engine gives a field one of its own (Arial), so the palette's field and a question's
// spoke another face than the words around them. The rule stands in the sheet every page of Mozel's begins with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const renderer = new URL('../src/renderer/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, renderer), 'utf8');

test('a field is set in the face of the page it stands on, on every page with a stylesheet', () => {
  assert.match(read('styles/tokens.css'), /^input, textarea, select \{ font-family: inherit; \}$/m);
  const pages = readdirSync(renderer).filter((name) => name.endsWith('.ts'));
  const sheets = new Set(pages.flatMap((name) => [...read(name).matchAll(/^import '\.\/styles\/([\w-]+\.css)';$/gm)].map((found) => found[1]!)));
  assert.ok(sheets.has('overlay.css') && sheets.has('ask.css') && sheets.has('app.css'), [...sheets].join(', '));
  for (const sheet of sheets) assert.match(read(`styles/${sheet}`), /@import '\.\/tokens\.css';/, sheet);
});
