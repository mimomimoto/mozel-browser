// What plays (src/shared/now-playing.ts): the scripts that read and command a page's media,
// run against a stand-in document; which tab the strip follows; what of the reader's answer is taken; the words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { MEDIA_READ_SCRIPT, mediaCommandScript, nowPlayingOf, playingTarget, readMediaLook, sameNowPlaying, siteName } from '../src/shared/now-playing.ts';

class FakeMedia {
  paused = true;
  volume = 1;
  currentTime = 0;
  duration = 120;
  seekable = { length: 1 };
  plays = 0;
  play(): Promise<void> {
    this.paused = false;
    this.plays += 1;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
}
class FakeVideo extends FakeMedia {}

function page(elements: FakeMedia[], metadata: { title?: string; artist?: string } | null = null) {
  return vm.createContext({
    document: { querySelectorAll: () => elements },
    navigator: { mediaSession: { metadata } },
    HTMLVideoElement: FakeVideo,
  });
}

test('the reader names what plays: the playing element, the session metadata, video or not', () => {
  const quiet = new FakeMedia();
  const playing = new FakeVideo();
  playing.paused = false;
  playing.volume = 0.4;
  const look = readMediaLook(vm.runInContext(MEDIA_READ_SCRIPT, page([quiet, playing], { title: 'Song', artist: 'Band' })));
  assert.deepEqual(look, { has: true, paused: false, volume: 0.4, seekable: true, video: true, title: 'Song', artist: 'Band' });
});

test('with nothing playing the reader takes the element that played furthest, and a page without media says so', () => {
  const a = new FakeMedia();
  const b = new FakeMedia();
  b.currentTime = 30;
  b.volume = 0.2;
  assert.equal(readMediaLook(vm.runInContext(MEDIA_READ_SCRIPT, page([a, b])))?.volume, 0.2);
  assert.deepEqual(readMediaLook(vm.runInContext(MEDIA_READ_SCRIPT, page([]))), { has: false, paused: true, volume: 1, seekable: false, video: false, title: '', artist: '' });
});

test('a live stream without a range cannot be moved in time', () => {
  const live = new FakeMedia();
  live.duration = Infinity;
  live.seekable = { length: 0 };
  assert.equal(readMediaLook(vm.runInContext(MEDIA_READ_SCRIPT, page([live])))?.seekable, false);
});

test('commands play, pause, move within the length and set every element’s volume', () => {
  const a = new FakeMedia();
  const b = new FakeMedia();
  const ctx = page([a, b]);
  assert.equal(vm.runInContext(mediaCommandScript({ kind: 'play' }), ctx), true);
  assert.equal(a.paused, false);
  a.currentTime = 5;
  vm.runInContext(mediaCommandScript({ kind: 'seek', by: -10 }), ctx);
  assert.equal(a.currentTime, 0);
  vm.runInContext(mediaCommandScript({ kind: 'seek', by: 500 }), ctx);
  assert.equal(a.currentTime, 120);
  vm.runInContext(mediaCommandScript({ kind: 'volume', value: 0.25 }), ctx);
  assert.deepEqual([a.volume, b.volume], [0.25, 0.25]);
  vm.runInContext(mediaCommandScript({ kind: 'pause' }), ctx);
  assert.equal(a.paused, true);
  assert.equal(vm.runInContext(mediaCommandScript({ kind: 'play' }), page([])), false);
});

test('only clamped numbers go into a command script', () => {
  assert.match(mediaCommandScript({ kind: 'volume', value: 7 }), /m\.volume = 1;/);
  assert.match(mediaCommandScript({ kind: 'volume', value: Number.NaN }), /m\.volume = 0;/);
  assert.match(mediaCommandScript({ kind: 'seek', by: -1e9 }), /currentTime \+ -3600;/);
});

test('the reader’s answer is checked: wrong shapes are none, the volume is kept between 0 and 1, long words are cut', () => {
  assert.equal(readMediaLook(null), null);
  assert.equal(readMediaLook({ has: true, paused: 'no', volume: 1 }), null);
  assert.equal(readMediaLook({ has: true, paused: false, volume: Number.NaN }), null);
  const look = readMediaLook({ has: true, paused: false, volume: 3, title: 'x'.repeat(900), artist: 4 });
  assert.equal(look?.volume, 1);
  assert.equal(look?.title.length, 300);
  assert.equal(look?.artist, '');
});

test('the strip follows its tab while it is there, else a tab that sounds, else none', () => {
  const items = [
    { id: 'a', kind: 'web', audible: false },
    { id: 'b', kind: 'web', audible: true },
    { id: 't', kind: 'terminal' },
  ];
  assert.equal(playingTarget('a', items), 'a');
  assert.equal(playingTarget('gone', items), 'b');
  assert.equal(playingTarget(null, items), 'b');
  assert.equal(playingTarget('t', items), 'b');
  assert.equal(playingTarget(null, [{ id: 'a', kind: 'web', audible: false }]), null);
});

test('the words: the session’s title and artist, else the tab’s title and the site', () => {
  const item = { id: 'x', title: 'Video - Site', customTitle: null, url: 'https://www.example.com/watch', favicon: null, muted: false };
  const bare = { has: true, paused: true, volume: 0.5, seekable: true, video: true, title: '', artist: '' };
  assert.deepEqual(nowPlayingOf(item, bare), { itemId: 'x', title: 'Video - Site', subtitle: 'example.com', favicon: null, paused: true, volume: 0.5, muted: false, seekable: true, controllable: true });
  assert.equal(nowPlayingOf({ ...item, customTitle: 'Mine' }, bare).title, 'Mine');
  const named = nowPlayingOf(item, { ...bare, title: 'Song', artist: 'Band' });
  assert.deepEqual([named.title, named.subtitle], ['Song', 'Band']);
  // Sound from where the reader cannot reach (a frame of another site): named, not controlled, not shown as paused.
  const away = nowPlayingOf(item, { ...bare, has: false, paused: true });
  assert.deepEqual([away.controllable, away.paused, away.seekable], [false, false, false]);
  assert.equal(siteName('not a url'), 'not a url');
});

test('the same answer is not sent twice', () => {
  const item = { id: 'x', title: 'T', url: 'https://a.example/', favicon: null, muted: false };
  const look = { has: true, paused: false, volume: 1, seekable: true, video: false, title: '', artist: '' };
  assert.equal(sameNowPlaying(nowPlayingOf(item, look), nowPlayingOf(item, look)), true);
  assert.equal(sameNowPlaying(nowPlayingOf(item, look), nowPlayingOf(item, { ...look, paused: true })), false);
  assert.equal(sameNowPlaying(null, null), true);
  assert.equal(sameNowPlaying(null, nowPlayingOf(item, look)), false);
});
