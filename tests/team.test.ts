// A lead's team (shared/team.ts, main/team-log.ts, the door's two tools): the limits that hold its agents' talk, the
// header that marks a teammate's words, the record as kept and read back, and the tools only a child is given.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { HOPS_MAX, noteFrom, TEAM_NOTES_MAX, teamStanding, type TeamNote } from '../src/shared/team.ts';
import { TeamLog } from '../src/main/team-log.ts';

const HOUR = 60 * 60_000;
const NOW = 10 * HOUR;
let n = 0;
const note = (kind: TeamNote['kind'], from: string, to: string[], at: number, text = `words ${(n += 1)}`): TeamNote => ({ id: `n${n}-${at}`, at, lead: 'lead', from, to, kind, text });
const peers = (count: number, from: string, to: string, at: number): TeamNote[] => Array.from({ length: count }, () => note('peer', from, [to], at));

test('where a team stands: its agents’ messages this hour, and a run of them without the user that pauses them', () => {
  assert.deepEqual(teamStanding([], NOW), { thisHour: 0, paused: false });
  // A message to two counts twice; one older than an hour does not count for the hour, but does for the run.
  const notes = [note('peer', 'a', ['b', 'c'], NOW - 2 * HOUR), note('peer', 'a', ['b', 'c'], NOW - 10), note('tell', 'lead', ['a'], NOW - 5), note('report', 'a', ['lead'], NOW - 4)];
  assert.deepEqual(teamStanding(notes, NOW), { thisHour: 2, paused: false });
  // The user's words, or a press of Continue, begin the run anew; asks, tells and reports neither count nor end it.
  assert.equal(teamStanding([...peers(HOPS_MAX - 1, 'a', 'b', NOW - 100)], NOW).paused, false);
  assert.equal(teamStanding([...peers(HOPS_MAX, 'a', 'b', NOW - 100)], NOW).paused, true);
  assert.equal(teamStanding([...peers(HOPS_MAX, 'a', 'b', NOW - 100), note('user', 'user', ['a'], NOW - 50)], NOW).paused, false);
  assert.equal(teamStanding([...peers(HOPS_MAX, 'a', 'b', NOW - 100), note('resume', 'user', [], NOW - 50)], NOW).paused, false);
  // In the order they happened, whatever order the list is in.
  assert.equal(teamStanding([note('user', 'user', ['a'], NOW - 50), ...peers(HOPS_MAX, 'a', 'b', NOW - 100)], NOW).paused, false);
});

test('a note is read back only whole: ids, a kind, a time; the user may be its sender', () => {
  const good = { id: 'n1', at: 5, lead: 'lead-1', from: 'user', to: ['t-1', 'bad id', 7], kind: 'user', text: 'Hello' };
  assert.deepEqual(noteFrom(good), { id: 'n1', at: 5, lead: 'lead-1', from: 'user', to: ['t-1'], kind: 'user', text: 'Hello' });
  for (const broken of [null, [], { ...good, id: 'a b' }, { ...good, lead: '' }, { ...good, kind: 'shout' }, { ...good, at: 0 }, { ...good, at: 'now' }, { ...good, from: 'x'.repeat(65) }]) assert.equal(noteFrom(broken), null);
  assert.equal(noteFrom({ ...good, text: 7 })?.text, '');
});

test('the team’s record: kept a few hundred notes a team, read back, and gone with its lead', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-team-')));
  const file = path.join(dir, 'team-log.json');
  const told: string[] = [];
  let now = 1000;
  const log = new TeamLog({ file, changed: (lead) => told.push(lead), now: () => (now += 1) });
  await log.load();
  const first = log.add({ lead: 'lead-a', from: 'user', to: ['t1'], kind: 'user', text: '  Hello\r\nteam  ' });
  assert.equal(first.text, 'Hello\nteam');
  log.add({ lead: 'lead-b', from: 't2', to: ['t3'], kind: 'peer', text: 'x' });
  assert.deepEqual(told, ['lead-a', 'lead-b']);
  // A full team gives its oldest notes way; another team keeps its own.
  for (let index = 0; index < TEAM_NOTES_MAX + 5; index += 1) log.add({ lead: 'lead-a', from: 't1', to: ['t4'], kind: 'peer', text: `m${index}` });
  assert.equal(log.of('lead-a').length, TEAM_NOTES_MAX);
  assert.equal(log.of('lead-a')[0]!.text, 'm5');
  assert.equal(log.of('lead-b').length, 1);
  log.of('lead-b')[0]!.to.push('t9');
  assert.deepEqual(log.of('lead-b')[0]!.to, ['t3']);
  await log.shutdown();
  const again = new TeamLog({ file, changed: () => undefined });
  await again.load();
  assert.equal(again.of('lead-a').length, TEAM_NOTES_MAX);
  assert.equal(again.of('lead-b')[0]!.text, 'x');
  again.forget('lead-a');
  await again.shutdown();
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { notes: TeamNote[] };
  assert.deepEqual(kept.notes.map((one) => one.lead), ['lead-b']);
});
