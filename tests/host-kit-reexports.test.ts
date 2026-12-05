// The host kit's pieces that T3's files still re-export (docs/decisions/0016-host-kit.md, step 0): each is the kit's
// own, not a copy, and each is listed here so that none is forgotten when T3's turn removes them (step T7).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as ids from '../src/shared/host-kit/ids.ts';
import * as rows from '../src/shared/host-kit/rows.ts';
import * as t3Wire from '../src/shared/t3-wire.ts';
import * as t3Shell from '../src/shared/t3-shell.ts';

test("T3's files re-export the kit's ids and rows, the same functions", () => {
  assert.equal(t3Wire.shortId, ids.shortId);
  assert.equal(t3Wire.fitsMozelId, ids.fitsMozelId);
  assert.equal(t3Shell.driverOfInstance, rows.driverOfInstance);
  assert.equal(t3Shell.summaryOfLine, rows.summaryOfLine);
  assert.equal(t3Shell.taskOfLine, rows.taskOfLine);
});

test('the kit keeps the ids as they were named', () => {
  assert.equal(ids.shortId('q', 'a:b:c'), ids.shortId('q', 'a:b:c'));
  assert.match(ids.shortId('q', 'a:b:c'), /^q[0-9a-f]{16}$/);
  assert.equal(ids.fitsMozelId('abc-1'), true);
  assert.equal(ids.fitsMozelId('a:b'), false);
  assert.equal(ids.fitsMozelId('x'.repeat(61)), false);
});
