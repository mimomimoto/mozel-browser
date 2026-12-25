// Drawing that agents set off (renderer/lib/unhurried.ts) keeps to its share of the page's time.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Unhurried } from '../src/renderer/lib/unhurried.ts';

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
});

/** What agents do, `every` ms for `ms` ms, drawn at `cost` ms a time: how often it was drawn. */
function drawn(cost: number, every: number, ms: number): number {
  let times = 0;
  const draw = (): void => {
    if (!pace.may(false)) return;
    times += 1;
    pace.took(cost);
  };
  const pace = new Unhurried(draw);
  for (let at = 0; at < ms; at += every) {
    draw();
    mock.timers.tick(every);
  }
  return times;
}

test('it takes a twentieth of the time at most, however much there is to draw', () => {
  assert.ok(drawn(50, 20, 60_000) <= 61, 'a second between two of 50 ms');
  assert.ok(drawn(50, 20, 60_000) >= 55, 'and no longer than that');
  // Little to draw: a few times a second. Very much: every five seconds.
  assert.ok(drawn(2, 20, 10_000) <= 40);
  assert.ok(drawn(2_000, 100, 60_000) <= 13);
});

test('put off, it is done once it may; what the user does is not put off', () => {
  let again = 0;
  const pace = new Unhurried(() => (again += 1));
  assert.equal(pace.may(false), true);
  pace.took(50);
  assert.equal(pace.may(false), false);
  assert.equal(pace.may(false), false);
  assert.equal(pace.may(true), true);
  // (Done for the user meanwhile: nothing is left to do again.)
  mock.timers.tick(5_000);
  assert.equal(again, 0);
  pace.took(50);
  assert.equal(pace.may(false), false);
  mock.timers.tick(1_000);
  assert.equal(again, 1);
});
