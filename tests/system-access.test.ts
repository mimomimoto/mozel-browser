// What macOS lets Mozel use (src/shared/system-access.ts): the pane of System Settings for each, the devices a page's
// request names, and the tests' stand-ins for macOS's answers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devicesOf, privacyPaneOf, standInsFrom } from '../src/shared/system-access.ts';

test('each is allowed in its own pane of System Settings', () => {
  assert.equal(privacyPaneOf('microphone'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  assert.equal(privacyPaneOf('camera'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera');
  assert.equal(privacyPaneOf('screen'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
});

test('a page’s request names its devices as macOS knows them', () => {
  assert.deepEqual(devicesOf(['audio']), ['microphone']);
  assert.deepEqual(devicesOf(['video', 'audio']), ['microphone', 'camera']);
  assert.deepEqual(devicesOf([]), []);
  assert.deepEqual(devicesOf(['screen']), []);
});

test('the tests’ stand-ins: an answer, or a question not asked yet with the answer it would get; anything else is left out', () => {
  const read = standInsFrom('microphone=granted, camera=ask:denied,screen=denied,keyboard=granted,camera2=granted,microphone=');
  assert.deepEqual([...read], [
    ['microphone', { status: 'granted', answer: true }],
    ['camera', { status: 'not-determined', answer: false }],
    ['screen', { status: 'denied', answer: false }],
  ]);
  assert.deepEqual([...standInsFrom('screen=ask:granted')], [['screen', { status: 'not-determined', answer: true }]]);
  assert.equal(standInsFrom(undefined).size, 0);
  assert.equal(standInsFrom('nonsense').size, 0);
});
