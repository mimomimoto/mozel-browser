// What a conversation's pages ask of main is what they may ask (shared/conversation-pane.ts): read from the code each of
// the two pages brings in, so that a part added to a conversation says so here, and one that went takes its call along.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CONVERSATION_CALLS } from '../src/shared/conversation-pane.ts';

const root = path.resolve(import.meta.dirname, '..');

/** The channels called by every file a page's entry brings in. */
function callsOf(...entries: string[]): Set<string> {
  const seen = new Set<string>();
  const calls = new Set<string>();
  const read = (file: string): void => {
    if (seen.has(file) || !file.endsWith('.ts') || !existsSync(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const [, from] of text.matchAll(/^(?:import|export)\s(?!type\b)[^;]*?from\s+'(\.[^']+)'/gms)) read(path.resolve(path.dirname(file), from!));
    for (const [, from] of text.matchAll(/^import\s+'(\.[^']+)'/gm)) read(path.resolve(path.dirname(file), from!));
    for (const [, channel] of text.matchAll(/\binvoke\(\s*'([a-z0-9:-]+)'/g)) calls.add(channel!);
  };
  for (const entry of entries) read(path.join(root, entry));
  assert.ok(seen.size > 40, 'the pages were followed');
  return calls;
}

test('a conversation’s pages may ask for what they call, and for nothing else', () => {
  const calls = callsOf('src/renderer/conversation-view.ts', 'src/renderer/conversation-window.ts');
  assert.deepEqual([...calls].sort(), [...CONVERSATION_CALLS].sort());
});

test('the passwords, the history, the settings and the terminals are not theirs to ask for', () => {
  const kept = [...CONVERSATION_CALLS].filter((channel) => /^(pw|card|fill|history|bookmark|favorite|ext|term|update|sheet|layout|door|site|fido|nav):/.test(channel) || channel === 'settings:set');
  assert.deepEqual(kept, []);
});
