// DevTools on Mozel's own pages are off in a packaged build (docs/SECURITY.md).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { devToolsFor } from '../src/main/devtools-rule.ts';

test('own pages: none when packaged, kept in development; web pages always keep theirs', () => {
  assert.equal(devToolsFor(true, true), false);
  assert.equal(devToolsFor(false, true), true);
  assert.equal(devToolsFor(true, false), true);
  assert.equal(devToolsFor(false, false), true);
});

test('every web preference Mozel makes asks the rule with the chrome session, or a page that says it is own, as "own"', () => {
  const source = readFileSync('src/main/security.ts', 'utf8');
  assert.match(source, /devTools: devToolsFor\(app\.isPackaged, options\.ownPage === true \|\| options\.session === chromeSession\(\)\)/);
  assert.doesNotMatch(source, /devTools: true/);
});

test('the diagram window, a page of Mozel on a session of its own, says it is own', () => {
  const source = readFileSync('src/main/diagrams.ts', 'utf8');
  assert.match(source, /secureWebPreferences\(\{ session: ses, ownPage: true \}\)/);
});

test('every view and window in main takes its web preferences from the one helper', () => {
  // A hand-made set (the page check's view had one) misses whatever the helper adds later: DevTools, spelling, dialogs.
  for (const file of readdirSync('src/main', { recursive: true }) as string[]) {
    if (!file.endsWith('.ts') || file === 'security.ts') continue;
    const source = readFileSync(path.join('src/main', file), 'utf8');
    for (const match of source.matchAll(/webPreferences:\s*(\{\s*\.\.\.)?([A-Za-z]+)?/g)) assert.equal(match[2], 'secureWebPreferences', `${file}: ${match[0]}`);
  }
});
