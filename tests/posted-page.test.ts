// Whether a page was requested by a posted form (src/main/posted-page.ts), read from records Chromium wrote itself:
// tests/fixtures/page-states.json, taken from Electron 45.8.2 with a server on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { requestedByForm } from '../src/main/posted-page.ts';

const states = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'fixtures/page-states.json'), 'utf8')) as Record<string, string>;

test('a page a form was posted to is told from one that was fetched, whatever its frames or its fields hold', () => {
  const said = Object.fromEntries(Object.entries(states).map(([name, state]) => [name, requestedByForm(state)]));
  assert.deepEqual(said, {
    fetched: false,
    'fetched, typed in, scrolled, with a state of its own': false,
    'a frame posted to': false,
    'fetched by a link': false,
    'back to the page whose frame was posted to': false,
    posted: true,
    'posted, and a frame posted to': true,
    'posted as multipart': true,
    'an empty form posted': true,
  });
});

test('a record of another shape is searched for a form’s type; nothing is no form', () => {
  const record = Buffer.from(states['posted']!, 'base64');
  const other = Buffer.concat([Buffer.from([1, 2, 3, 4]), record]);
  assert.equal(requestedByForm(other.toString('base64')), true);
  assert.equal(requestedByForm(Buffer.concat([Buffer.from([1, 2, 3, 4]), Buffer.from(states['fetched']!, 'base64')]).toString('base64')), false);
  for (const cut of [0, 3, 11, 30, 60, 130]) assert.equal(requestedByForm(record.subarray(0, cut).toString('base64')), false, `cut after ${cut} bytes`);
  assert.equal(requestedByForm(undefined), false);
  assert.equal(requestedByForm('not base64 at all !'), false);
});
