// The shape of what a workflow's task returns (shared/result-shape.ts, decision 0009): the subset of JSON Schema
// Mozel takes, its own checker of values, and a value as the page's small table.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHAPE_MAX_BYTES, resultTable, shapeProblem, valueFaults } from '../src/shared/result-shape.ts';

const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: { file: { type: 'string', minLength: 1 }, line: { type: 'integer', minimum: 1 }, severity: { enum: ['high', 'low'] } },
        required: ['file', 'severity'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string', maxLength: 20 },
  },
  required: ['findings'],
};

test('a shape is taken when Mozel can check all of it, and said wrong by the path of the part that is not', () => {
  assert.equal(shapeProblem(FINDINGS), null);
  assert.match(shapeProblem({ type: 'string', pattern: '^a' })!, /^\$: “pattern” is not taken/);
  assert.equal(shapeProblem({ type: 'object', required: ['x'] }), '$: "x" is required but not among "properties".');
  assert.equal(shapeProblem({ type: 'thing' }), '$: "type" is one of object, array, string, number, integer, boolean, null.');
  assert.equal(shapeProblem({ properties: {} }), '$: a part names its "type" (or an "enum" of values).');
  assert.equal(shapeProblem({ type: 'object', properties: { a: { type: 'array', items: { $ref: '#/x' } } } }), '$.properties.a.items: “$ref” is not taken (only type, properties, required, additionalProperties, items, enum, minimum, maximum, minLength, maxLength, minItems, maxItems, description, title).');
  assert.equal(shapeProblem({ type: 'string', description: 'x'.repeat(SHAPE_MAX_BYTES) }), 'A shape is 64 KiB at most.');
  assert.equal(shapeProblem('a string'), '$: a part of a shape is an object ({"type": …}).');
});

test('a value is checked against its shape: each fault by its path, none when it has the shape', () => {
  assert.deepEqual(valueFaults(FINDINGS, { findings: [{ file: 'a.ts', line: 3, severity: 'high' }], summary: 'ok' }), []);
  assert.deepEqual(valueFaults(FINDINGS, { findings: [{ file: '', line: 0.5, severity: 'mid', extra: 1 }, { line: 2 }], summary: 'x'.repeat(25) }), [
    '$.findings[0].file: is 0 characters, fewer than 1',
    '$.findings[0].line: is a number, not integer',
    '$.findings[0].severity: "mid" is not one of "high", "low"',
    '$.findings[0]: "extra" is not one of its properties',
    '$.findings[1]: "file" is missing',
    '$.findings[1]: "severity" is missing',
    '$.summary: is 25 characters, more than 20',
  ]);
  assert.deepEqual(valueFaults(FINDINGS, []), ['$: is an array, not object']);
  assert.deepEqual(valueFaults(FINDINGS, { findings: [] }), ['$.findings: has 0 items, fewer than 1']);
  assert.deepEqual(valueFaults({ type: 'number', maximum: 5 }, 7), ['$: 7 is over 5']);
  // An integer is a number too.
  assert.deepEqual(valueFaults({ type: 'number' }, 3), []);
  // At most twenty are said.
  assert.equal(valueFaults({ type: 'array', items: { type: 'string' } }, Array.from({ length: 30 }, (_, n) => n)).length, 20);
});

test('a value as the page shows it: a list of records as rows, one record as a row, plain values as one column', () => {
  assert.deepEqual(resultTable([{ file: 'a.ts', line: 3 }, { file: 'b.ts', severity: 'low' }]), { columns: ['file', 'line', 'severity'], rows: [['a.ts', '3', ''], ['b.ts', '', 'low']], more: 0 });
  assert.deepEqual(resultTable(['x', 2]), { columns: ['value'], rows: [['x'], ['2']], more: 0 });
  assert.deepEqual(resultTable({ ok: true }), { columns: ['ok'], rows: [['true']], more: 0 });
  assert.deepEqual(resultTable('plain'), { columns: ['value'], rows: [['plain']], more: 0 });
  assert.deepEqual(resultTable(Array.from({ length: 3 }, (_, n) => ({ n })), 2).more, 1);
});
