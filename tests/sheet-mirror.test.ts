// What the chrome page sends its sheets: only the parts of its store that changed (shared/sheet-mirror.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storePatch } from '../src/shared/sheet-mirror.ts';

test('the first patch carries everything; then only keys whose value is not the very same', () => {
  const last = new Map<string, unknown>();
  const items = { a: 1 };
  const tasks: unknown[] = [];
  assert.deepEqual(storePatch(last, { items, tasks, panel: null }, false), { items, tasks, panel: null });
  const nextItems = { a: 2 };
  assert.deepEqual(storePatch(last, { items: nextItems, tasks, panel: null }, false), { items: nextItems });
  assert.deepEqual(storePatch(last, { items: nextItems, tasks, panel: null }, false), {});
});

test('a full patch carries every key, changed or not', () => {
  const last = new Map<string, unknown>();
  const tasks: unknown[] = [];
  storePatch(last, { tasks }, false);
  assert.deepEqual(storePatch(last, { tasks }, true), { tasks });
});
