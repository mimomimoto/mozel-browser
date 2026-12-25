// Picture in picture (src/main/pip.ts): what a page says about its videos is read as data, and
// which frame's video goes out is decided here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { bestFrame, hasPlayingVideo, MIN_AUTO_AREA, PIP_LEAVE, PIP_LOOK, pipEnter, pipEnterAt, readLook, type FrameLook } from '../src/main/pip.ts';

const look = (over: Partial<FrameLook>): FrameLook => ({ area: 640 * 360, playing: true, sound: true, inPip: false, ...over });

test('what a frame answers is taken only when it is four values of the right kind', () => {
  assert.deepEqual(readLook([230400, 1, 0, 0]), { area: 230400, playing: true, sound: false, inPip: false });
  assert.deepEqual(readLook([0, 0, 0, 1]), { area: 0, playing: false, sound: false, inPip: true });
  // A page can make the script answer anything.
  for (const bad of [null, undefined, 'x', 7, {}, [], [1, 1, 1], [1, 1, 1, 1, 1], ['1', 1, 0, 0], [-5, 1, 0, 0], [Infinity, 1, 0, 0], [NaN, 0, 0, 0], [10, 2, 0, 0], [10, true, 0, 0], [10, 1, 0, null]]) {
    assert.equal(readLook(bad), null, JSON.stringify(bad));
  }
});

test('asked for by the user: the largest video that plays, else the largest there is', () => {
  const looks = [
    { frame: 'top', look: look({ area: 100, playing: false }) },
    { frame: 'player', look: look({ area: 5000 }) },
    { frame: 'advert', look: look({ area: 300 }) },
    { frame: 'paused-large', look: look({ area: 90000, playing: false }) },
  ];
  assert.equal(bestFrame(looks, false), 'player');
  assert.equal(bestFrame(looks.filter((entry) => !entry.look.playing), false), 'paused-large');
  assert.equal(bestFrame([{ frame: 'none', look: look({ area: 0, playing: false }) }], false), null);
  assert.equal(bestFrame([], false), null);
});

test('by itself: only a video that plays with sound and is large enough to be what the page is about', () => {
  const big = MIN_AUTO_AREA;
  assert.equal(bestFrame([{ frame: 'a', look: look({ area: big }) }], true), 'a');
  assert.equal(bestFrame([{ frame: 'small', look: look({ area: big - 1 }) }], true), null, 'a preview in a corner stays');
  assert.equal(bestFrame([{ frame: 'muted', look: look({ area: big, sound: false }) }], true), null, 'a muted video (an advert, a hero clip) stays');
  assert.equal(bestFrame([{ frame: 'paused', look: look({ area: big, playing: false }) }], true), null);
  assert.equal(bestFrame([{ frame: 'muted', look: look({ area: big * 4, sound: false }) }, { frame: 'talk', look: look({ area: big }) }], true), 'talk');
});

test('the control shows while a video plays', () => {
  assert.equal(hasPlayingVideo([{ look: look({}) }]), true);
  assert.equal(hasPlayingVideo([{ look: look({ playing: false }) }, { look: look({ area: 0 }) }]), false);
  assert.equal(hasPlayingVideo([]), false);
});

test('the scripts are fixed text: a place in the page goes in as two whole numbers and nothing else', () => {
  assert.match(pipEnterAt(12.7, 40.2), /elementsFromPoint\(13, 40\)/);
  assert.match(pipEnterAt(Number('1); alert(1'), 2), /elementsFromPoint\(NaN, 2\)/);
  // A page's wish that its video stay is kept when the video would leave by itself, passed over when its leave is asked for by hand.
  assert.match(pipEnter(false), /if \(!false\) return false;/);
  assert.match(pipEnter(true), /if \(!true\) return false;/);
  // Each is one expression that parses (compiled here, never run).
  for (const script of [PIP_LOOK, PIP_LEAVE, pipEnter(true), pipEnter(false), pipEnterAt(1, 2)]) assert.doesNotThrow(() => new vm.Script(`(${script})`), script.slice(0, 40));
});
