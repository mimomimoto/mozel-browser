// The plan's limits of a host's provider (T3's `usageLimits`, contracts' ServerProviderUsageLimits): what the ring beside
// Plan shows (the week's, its number in the middle) and what its menu lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitsOfT3 } from '../src/shared/agent-hosts.ts';

test('T3: the windows that apply to the model in use, with how much is used and when each resets', () => {
  const limits = limitsOfT3(
    {
      checkedAt: '2026-11-27T10:00:00.000Z',
      windows: [
        { id: 's', kind: 'session', label: 'Current session', usedPercent: 23.4, resetsAt: '2026-11-27T15:00:00.000Z' },
        { id: 'w', kind: 'weekly', label: 'Weekly limit', usedPercent: 37 },
        { id: 'f', kind: 'weekly', label: 'Fable weekly', usedPercent: 80, modelIds: ['claude-fable-5-1'] },
        { id: 'x', kind: 'yearly', label: 'Something new', usedPercent: 140 },
      ],
    },
    'claude-opus-5-5',
  )!;
  assert.deepEqual(
    limits.windows.map((one) => [one.kind, one.label, one.usedPercent, one.resetsAt]),
    [
      ['session', 'Current session', 23.4, Date.parse('2026-11-27T15:00:00.000Z')],
      ['weekly', 'Weekly limit', 37, null],
      ['other', 'Something new', 100],
    ].map((one) => (one.length === 3 ? [...one, null] : one)),
  );
  assert.equal(limits.checkedAt, Date.parse('2026-11-27T10:00:00.000Z'));
  // The model's own window is there for that model.
  assert.ok(limitsOfT3({ windows: [{ kind: 'weekly', label: 'Fable weekly', usedPercent: 80, modelIds: ['claude-fable-5-1'] }] }, 'claude-fable-5-1'));
});

test('T3: none when the host says they cannot be read, or has none', () => {
  assert.equal(limitsOfT3({ windows: [{ kind: 'weekly', label: 'W', usedPercent: 10 }], unavailable: { reason: 'unsupported' } }, null), null);
  assert.equal(limitsOfT3({ windows: [] }, null), null);
  assert.equal(limitsOfT3(undefined, null), null);
  assert.equal(limitsOfT3({ windows: [{ kind: 'weekly', label: 'W' }] }, null), null);
});
