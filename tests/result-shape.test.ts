// The shape of an answer Mozel asks an agent for (shared/result-shape.ts): its own checker of values against the subset of
// JSON Schema its asks are written in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { valueFaults } from '../src/shared/result-shape.ts';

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
  assert.deepEqual(valueFaults({ type: 'number' }, 3), []);
  // At most twenty are said.
  assert.equal(valueFaults({ type: 'array', items: { type: 'string' } }, Array.from({ length: 30 }, (_, n) => n)).length, 20);
});
