// The links of a start, and what a start that finds Mozel running does with them (src/main/second-start.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HANDED_MAX_URLS, HandedLinks, LaunchLinks, readHandOver, type HandOver, type LaunchLinksDeps } from '../src/main/second-start.ts';

test('a hand-over is an id and an array of web addresses under urls; anything else is none', () => {
  assert.deepEqual(readHandOver({ id: 'a-1', urls: ['https://a.example/x', 'http://b.example/'] }), {
    id: 'a-1',
    links: [
      { index: 0, url: 'https://a.example/x' },
      { index: 1, url: 'http://b.example/' },
    ],
  });
  // Not an object, no id or one that is not a short word, urls not an array: no hand-over.
  const none = [undefined, null, 'https://a.example/', 42, [], ['https://a.example/'], {}, { urls: ['https://a.example/'] }, { id: 7, urls: [] }, { id: '', urls: [] }, { id: 'x'.repeat(65), urls: [] }, { id: '../x', urls: [] }, { id: 'a', urls: 'https://a.example/' }, { id: 'a', urls: { 0: 'https://a.example/' } }];
  for (const data of none) assert.equal(readHandOver(data), null, JSON.stringify(data));
  // Entries that are not strings, or not web addresses, are passed over and keep their places.
  assert.deepEqual(readHandOver({ id: 'a', urls: [1, 'file:///etc/passwd', null, 'https://c.example/', { url: 'https://d.example/' }, 'javascript:alert(1)', 'https://e.example/'] })?.links, [
    { index: 3, url: 'https://c.example/' },
    { index: 6, url: 'https://e.example/' },
  ]);
  // At most HANDED_MAX_URLS are read.
  const many = Array.from({ length: HANDED_MAX_URLS + 10 }, (_, i) => `https://many.example/${i}`);
  const read = readHandOver({ id: 'a', urls: many })!;
  assert.equal(read.links.length, HANDED_MAX_URLS);
  assert.equal(read.links.at(-1)?.url, `https://many.example/${HANDED_MAX_URLS - 1}`);
});

test('Mozel takes each entry of a start list once, however often the list comes and in whatever order its messages arrive', () => {
  const handed = new HandedLinks();
  const argv = ['/Applications/Mozel.app/Contents/MacOS/Mozel', 'https://argv.example/'];
  // The first message was lost (Chromium forwarded a waiting Apple Event instead): the second brings the whole list.
  assert.deepEqual(handed.take(argv, { id: 's1', urls: ['https://one.example/', 'https://three.example/'] }), ['https://one.example/', 'https://three.example/']);
  // The list said again before the start ends: nothing new, nothing to do (not even a window forward).
  assert.equal(handed.take(argv, { id: 's1', urls: ['https://one.example/', 'https://three.example/'] }), null);
  // A link that came later: only it.
  assert.deepEqual(handed.take(argv, { id: 's1', urls: ['https://one.example/', 'https://three.example/', 'https://four.example/'] }), ['https://four.example/']);
  // The same address twice in one list is two clicks: both open.
  assert.deepEqual(handed.take([], { id: 's2', urls: ['https://same.example/', 'https://same.example/'] }), ['https://same.example/', 'https://same.example/']);
  // Another start's list is its own, even with the same addresses.
  assert.deepEqual(handed.take([], { id: 's3', urls: ['https://one.example/'] }), ['https://one.example/']);
  // A start with no link at all still brings a window forward (an empty list, not null), once.
  assert.deepEqual(handed.take([], { id: 's4', urls: [] }), []);
  assert.equal(handed.take([], { id: 's4', urls: [] }), null);
  // A start that hands nothing over (an older build) is read by its command line, every time.
  assert.deepEqual(handed.take(argv, undefined), ['https://argv.example/']);
  assert.deepEqual(handed.take(argv, { urls: ['https://ignored.example/'] }), ['https://argv.example/']);
});

test('Mozel remembers the lists of the last sixteen starts', () => {
  const handed = new HandedLinks();
  handed.take([], { id: 'first', urls: ['https://first.example/'] });
  for (let i = 0; i < 16; i++) handed.take([], { id: `later-${i}`, urls: [] });
  // Forgotten: its list counts as new again.
  assert.deepEqual(handed.take([], { id: 'first', urls: ['https://first.example/'] }), ['https://first.example/']);
  // Still known.
  assert.equal(handed.take([], { id: 'later-15', urls: [] }), null);
});

/** A start whose lock answers as `others` says (true: another start holds it; the last answer repeats), with a timer driven by hand. */
function harness(others: boolean[], options: { quietMs?: number; longestMs?: number; argv?: string[] } = {}) {
  const log: string[] = [];
  const sent: HandOver[] = [];
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  let clock = 0;
  const deps: LaunchLinksDeps = {
    id: 'me',
    argv: options.argv ?? [],
    lock: (handOver) => {
      const held = others.length > 1 ? others.shift()! : others[0]!;
      sent.push(handOver);
      log.push(`lock ${JSON.stringify(handOver.urls)} → ${held ? 'handed' : 'mine'}`);
      return !held;
    },
    primary: () => log.push('primary'),
    open: (url) => log.push(`open ${url}`),
    quit: () => log.push('quit'),
    after: (ms, fn) => {
      const timer = { at: clock + ms, fn, live: true };
      timers.push(timer);
      return () => (timer.live = false);
    },
    now: () => clock,
    settleMs: 100,
    quietMs: options.quietMs ?? 500,
    longestMs: options.longestMs ?? 5000,
    dropped: (url) => log.push(`dropped ${url}`),
  };
  const links = new LaunchLinks(deps);
  const tick = (ms: number): void => {
    const until = clock + ms;
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      clock = next.at;
      next.live = false;
      next.fn();
    }
    clock = until;
  };
  return { links, log, sent, tick };
}

test('a start that holds the lock opens its command line links and what came before and after the lock, itself', () => {
  const { links, log } = harness([false], { argv: ['/x/Mozel', '--flag', 'https://argv.example/'] });
  links.link('https://one.example/');
  links.link('not a link');
  links.launched();
  links.link('https://two.example/');
  assert.equal(links.state, 'primary');
  assert.deepEqual(log, ['lock ["https://argv.example/","https://one.example/"] → mine', 'primary', 'open https://argv.example/', 'open https://one.example/', 'open https://two.example/']);
  // A second `launched` changes nothing.
  links.launched();
  assert.equal(log.length, 5);
});

test('a second start hands over its whole list once links stop coming, says it once more when none has come for a while, and ends', () => {
  const { links, log, sent, tick } = harness([true]);
  links.link('https://one.example/');
  links.launched();
  assert.equal(links.state, 'handing');
  // The other links of the same launch come about 90 ms after ready (measured), within a few ms of each other: no
  // request while they come (the lock would act on the one waiting), the whole list 100 ms after the last.
  tick(90);
  links.link('https://two.example/');
  tick(2);
  links.link('https://three.example/');
  tick(99);
  assert.equal(log.length, 1);
  tick(1);
  assert.equal(log.length, 2);
  tick(399);
  assert.equal(links.state, 'handing');
  tick(1);
  assert.equal(links.state, 'ended');
  assert.deepEqual(log, [
    'lock ["https://one.example/"] → handed',
    'lock ["https://one.example/","https://two.example/","https://three.example/"] → handed',
    // Once more before it ends: a request answered without being sent is sent now.
    'lock ["https://one.example/","https://two.example/","https://three.example/"] → handed',
    'quit',
  ]);
  // Under its own id each time, so that Mozel takes each entry once.
  assert.deepEqual(new Set(sent.map((s) => s.id)), new Set(['me']));
  // A link that comes while it quits is still handed on; it never makes this start Mozel.
  links.link('https://four.example/');
  assert.equal(log.at(-1), 'lock ["https://one.example/","https://two.example/","https://three.example/","https://four.example/"] → handed');
  assert.equal(links.state, 'ended');
  assert.equal(log.filter((line) => line.startsWith('open') || line === 'primary').length, 0);
});

test('a second start with no link asks once and ends after the wait, without saying an empty list again', () => {
  const { links, log, tick } = harness([true]);
  links.launched();
  tick(499);
  assert.deepEqual(log, ['lock [] → handed']);
  tick(1);
  assert.deepEqual(log, ['lock [] → handed', 'quit']);
});

test('where no link comes later (Windows, Linux), a second start hands its command line over once and ends at once', () => {
  const { links, log } = harness([true], { quietMs: 0, argv: ['C:\\Mozel\\Mozel.exe', 'https://argv.example/'] });
  links.launched();
  assert.deepEqual(log, ['lock ["https://argv.example/"] → handed', 'quit']);
});

test('links that keep coming do not keep a second start up longer than the longest wait', () => {
  const { links, log, tick } = harness([true], { quietMs: 500, longestMs: 2000 });
  links.launched();
  for (let i = 0; i < 10; i++) {
    tick(400);
    if (links.state !== 'handing') break;
    links.link(`https://burst.example/${i}`);
  }
  assert.equal(links.state, 'ended');
  // Links at 400, 800, 1200 and 1600 ms, each list handed on 100 ms later; the wait after the last one is cut at 2000 ms, then the list once more.
  assert.equal(log.filter((line) => line.includes('burst')).length, 5);
  assert.equal(log.at(-1), 'quit');
});

test('a list holds at most HANDED_MAX_URLS links; the rest are said to be dropped', () => {
  const { links, log, sent, tick } = harness([true]);
  links.launched();
  for (let i = 0; i < HANDED_MAX_URLS + 2; i++) links.link(`https://many.example/${i}`);
  tick(100);
  assert.equal(log.filter((line) => line.startsWith('dropped')).length, 2);
  assert.equal(sent.at(-1)?.urls.length, HANDED_MAX_URLS);
});

test('a second start whose Mozel ended meanwhile becomes Mozel and opens every link it was given', () => {
  // The lock was held at ready; when the next link comes it is free.
  const { links, log, tick } = harness([true, false]);
  links.link('https://one.example/');
  links.launched();
  tick(100);
  links.link('https://two.example/');
  tick(100);
  assert.equal(links.state, 'primary');
  tick(10_000);
  assert.deepEqual(log, ['lock ["https://one.example/"] → handed', 'lock ["https://one.example/","https://two.example/"] → mine', 'primary', 'open https://one.example/', 'open https://two.example/']);
  links.link('https://three.example/');
  assert.equal(log.at(-1), 'open https://three.example/');
});

test('the same, when Mozel ended before the list was said once more at the end', () => {
  const { links, log, tick } = harness([true, false]);
  links.link('https://one.example/');
  links.launched();
  tick(500);
  assert.equal(links.state, 'primary');
  assert.deepEqual(log, ['lock ["https://one.example/"] → handed', 'lock ["https://one.example/"] → mine', 'primary', 'open https://one.example/']);
});
