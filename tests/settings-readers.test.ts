// Every setting the Settings page writes is read somewhere else: a row whose value nothing reads would be a switch that
// does nothing. The page's own list (`SettingsPatch` in components/settings.ts) is held against the text of src/, leaving
// out the files that only carry the value: the page itself, main's store and its importer, and the type.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = 'src/renderer/components/settings.ts';
/** The page's panes, a module per section, which save what their rows set. */
const PANES = ['about', 'agents', 'appearance', 'extensions', 'general', 'notifications', 'passwords', 'privacy', 'shortcuts', 'terminal'].map((pane) => `src/renderer/components/settings-${pane}.ts`);
const CARRIERS = new Set([PAGE, ...PANES, 'src/main/settings.ts', 'src/main/settings-import.ts', 'src/shared/ipc.ts']);

function sources(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|mts)$/.test(name)) out.set(path.relative(ROOT, full).split(path.sep).join('/'), readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'src'));
  return out;
}

/** The keys the page may write, as its patch type lists them. */
function written(page: string): string[] {
  const block = /type SettingsPatch = Partial<\s*Pick<\s*Settings,([\s\S]*?)>\s*>;/.exec(page);
  assert.ok(block, 'the page names what it writes in SettingsPatch');
  return [...block[1]!.matchAll(/'([A-Za-z0-9]+)'/g)].map((match) => match[1]!);
}

test('every setting the Settings page writes is read outside the page and the store', () => {
  const all = sources();
  const keys = written(all.get(PAGE)!);
  assert.ok(keys.length >= 20, `the page writes ${keys.length} settings`);
  const unread = keys.filter((key) => {
    // Read as a property (settings.get().key, next.key) or taken apart ({ key } = settings.get(), { key: alias }).
    const use = new RegExp(`\\.${key}\\b|[{,]\\s*${key}\\s*[,}:]`);
    return ![...all].some(([file, text]) => !CARRIERS.has(file) && use.test(text));
  });
  assert.deepEqual(unread, []);
});

test('the page writes only settings it has a row for: each key of its patch is saved by the page', () => {
  const page = [PAGE, ...PANES].map((file) => readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
  const keys = written(page);
  const unsaved = keys.filter((key) => !new RegExp(`(?:save|settings:set'?,?)\\(?\\s*\\{\\s*${key}\\b|\\{ ${key}:`).test(page));
  assert.deepEqual(unsaved, []);
});
