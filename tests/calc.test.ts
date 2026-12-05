import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../src/shared/calc.ts';

test('calculate handles arithmetic, precedence, powers, percent and functions', () => {
  assert.equal(calculate('12*3'), '36');
  assert.equal(calculate('2 + 3 * 4'), '14');
  assert.equal(calculate('(2 + 3) * 4'), '20');
  assert.equal(calculate('2^10'), '1,024');
  assert.equal(calculate('10 / 4'), '2.5');
  assert.equal(calculate('15% of 80'), '12');
  assert.equal(calculate('sqrt 16 + 1'), '5');
  assert.equal(calculate('1,000 * 3'), '3,000');
  assert.equal(calculate('= 7 - 10'), '-3');
});

test('calculate returns null for anything that is not an expression', () => {
  assert.equal(calculate('github'), null);
  assert.equal(calculate('rust traits'), null);
  assert.equal(calculate('12'), null); // a bare number is a search, not a calculation
  assert.equal(calculate('2 +'), null);
  assert.equal(calculate('1/0'), null);
  assert.equal(calculate('alert(1)'), null);
});
