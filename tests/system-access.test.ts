// What macOS lets Mozel use (src/shared/system-access.ts): the pane of System Settings for each, and the devices a
// page's request names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devicesOf, privacyPaneOf } from '../src/shared/system-access.ts';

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
