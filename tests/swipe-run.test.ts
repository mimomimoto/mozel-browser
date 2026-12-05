// main/swipe-run.ts: a page's runs of wheel events, asked about while undecided, shown by the cue, one step each.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { PAGE_SWIPE, PAGE_SWIPE_ASK_MS } from '../src/shared/page-swipe.ts';
import { SWIPE_ARRIVE_MS, SwipeRun } from '../src/main/swipe-run.ts';

/** A stand-in for a page: its script's answer is worked out from the wheel steps the test sends, as the real one does. */
function scene(t: TestContext, history = { back: true, forward: true }) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const said: string[] = [];
  const went: number[] = [];
  let asks = 0;
  let x = 0;
  let y = 0;
  let pending: -1 | 0 | 1 = 0;
  let phase = 0;
  const run = new SwipeRun({
    ask: () => {
      asks += 1;
      const way = pending;
      pending = 0;
      return Promise.resolve([way, x, y, 0, 0, phase]);
    },
    history: () => history,
    go: (way) => went.push(way),
    cue: {
      track: (cue, fresh) => said.push(`track ${cue.side} ${cue.progress.toFixed(2)}${cue.blocked ? ' blocked' : ''}${fresh ? ' fresh' : ''}`),
      armed: (side) => said.push(`armed ${side}`),
      went: () => said.push('went'),
      fall: () => said.push('fall'),
    },
  });
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  };
  return {
    run,
    said,
    went,
    asks: () => asks,
    /** One wheel event of the fingers (dx sideways, page's sign), then 16 ms. */
    async wheel(dx: number, dy = 0): Promise<void> {
      if (phase === 0) {
        x += dx;
        y += dy;
        if (Math.abs(y) >= PAGE_SWIPE.distance / 2 && Math.abs(y) > Math.abs(x)) phase = 1;
        else if (Math.abs(x) >= PAGE_SWIPE.distance && Math.abs(x) >= PAGE_SWIPE.dominance * Math.abs(y)) {
          phase = 2;
          pending = x > 0 ? 1 : -1;
        }
      }
      run.wheel();
      t.mock.timers.tick(16);
      await flush();
    },
    async wait(ms: number): Promise<void> {
      for (let left = ms; left > 0; left -= 16) {
        t.mock.timers.tick(Math.min(16, left));
        await flush();
      }
    },
    /** A pause: the next wheel event begins a new run, in a page whose script starts that run anew. */
    async pause(): Promise<void> {
      await this.wait(PAGE_SWIPE.pause + 40);
      x = y = 0;
      pending = 0;
      phase = 0;
    },
  };
}

test('a slow swipe shows a cue that follows the fingers, arms at the distance, goes back once and leaves when the page has come', async (t) => {
  const s = scene(t);
  for (let i = 0; i < 24; i += 1) await s.wheel(-5);
  const tracks = s.said.filter((line) => line.startsWith('track'));
  assert.ok(tracks.length >= 4, s.said.join('\n'));
  assert.ok(tracks[0]!.endsWith(' fresh') && tracks.slice(1).every((line) => !line.endsWith('fresh')), 'only the first enters');
  const progress = tracks.map((line) => Number(line.split(' ')[2]));
  assert.ok(progress.every((p, i) => i === 0 || p > progress[i - 1]!), `rising: ${progress.join(' ')}`);
  assert.ok(tracks.every((line) => line.startsWith('track back')));
  assert.deepEqual(s.said.slice(tracks.length), ['armed back']);
  assert.deepEqual(s.went, [-1]);
  // The rest of the run goes to the page it led to: nothing more is asked, nothing more goes.
  const asked = s.asks();
  for (let i = 0; i < 30; i += 1) await s.wheel(-5);
  assert.equal(s.asks(), asked);
  assert.deepEqual(s.went, [-1]);
  s.run.arrived();
  assert.deepEqual(s.said.slice(-2), ['armed back', 'went']);
  // A second arrival (the page's own navigation) says nothing more.
  s.run.arrived();
  assert.equal(s.said.at(-1), 'went');
});

test('a swipe that ends short of the distance shows the cue and takes it back, and goes nowhere', async (t) => {
  const s = scene(t);
  for (let i = 0; i < 12; i += 1) await s.wheel(4);
  assert.ok(s.said.every((line) => line.startsWith('track forward')), s.said.join('\n'));
  assert.ok(s.said.length >= 2);
  await s.wait(PAGE_SWIPE.pause + 40);
  assert.equal(s.said.at(-1), 'fall');
  assert.deepEqual(s.went, []);
  // An answer of that run that comes late does not bring the cue back.
  await s.wait(200);
  assert.equal(s.said.at(-1), 'fall');
});

test('a scroll up or down shows nothing and is asked about only until it is decided', async (t) => {
  const s = scene(t);
  for (let i = 0; i < 40; i += 1) await s.wheel(1, 12);
  assert.deepEqual(s.said, []);
  assert.ok(s.asks() <= 4, `asked ${s.asks()} times in a scroll of 40 events`);
});

test('nowhere to go: the cue is blocked, never arms, and goes back at the distance', async (t) => {
  const s = scene(t, { back: false, forward: true });
  for (let i = 0; i < 30; i += 1) await s.wheel(-5);
  assert.ok(s.said.slice(0, -1).every((line) => /^track back .* blocked/.test(line)), s.said.join('\n'));
  assert.equal(s.said.at(-1), 'fall');
  assert.deepEqual(s.went, []);
  assert.ok(!s.said.some((line) => line.startsWith('armed')));
});

test('a flick that goes its distance before it is first asked still shows the cue, armed at once; each run steps once', async (t) => {
  const s = scene(t);
  for (let i = 0; i < 6; i += 1) await s.wheel(60);
  assert.deepEqual(s.said, ['track forward 1.00 fresh', 'armed forward']);
  assert.deepEqual(s.went, [1]);
  s.run.arrived();
  await s.pause();
  for (let i = 0; i < 6; i += 1) await s.wheel(-60);
  assert.deepEqual(s.went, [1, -1]);
  assert.deepEqual(s.said.slice(-2), ['track back 1.00 fresh', 'armed back']);
});

test('a page that does not come in time (it asks to be kept) takes the cue back', async (t) => {
  const s = scene(t);
  for (let i = 0; i < 8; i += 1) await s.wheel(-40);
  assert.equal(s.said.at(-1), 'armed back');
  await s.wait(SWIPE_ARRIVE_MS - 200);
  assert.equal(s.said.at(-1), 'armed back');
  await s.wait(300);
  assert.equal(s.said.at(-1), 'fall');
  s.run.arrived();
  assert.equal(s.said.at(-1), 'fall', 'too late to say it went');
});

test('the first question comes two frames after the first wheel event; a page that is gone is asked nothing more', async (t) => {
  const s = scene(t);
  s.run.wheel();
  t.mock.timers.tick(PAGE_SWIPE_ASK_MS - 1);
  assert.equal(s.asks(), 0);
  t.mock.timers.tick(1);
  assert.equal(s.asks(), 1);
  s.run.dispose();
  await s.wheel(-5);
  await s.wait(100);
  assert.deepEqual(s.said, []);
});
