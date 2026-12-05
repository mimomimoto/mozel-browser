// Stands in for macOS's LaunchServices when a test launches Mozel (NODE_OPTIONS=--require, never in a packaged build):
// links that another app hands the default browser arrive as `open-url` events, not in argv. Timing as with a real
// launch: the first one after `will-finish-launching` and before `ready` (MOZEL_TEST_OPEN_URL_BEFORE), the others of
// the same launch about 90 ms after `ready` (MOZEL_TEST_OPEN_URL_AFTER).
// MOZEL_TEST_LOCK_EATS_FIRST=1: the first request for the lock answers "handed over" and sends nothing, as Chromium's
// process singleton does on the Mac when an Apple Event is waiting at that moment (it forwards the event instead).
// 'electron' resolves only once Electron's own start has run, after NODE_OPTIONS' modules: the listeners go on when
// Mozel's main script is compiled, before its first line runs.
const Module = require('node:module');

const before = process.env.MOZEL_TEST_OPEN_URL_BEFORE;
const after = process.env.MOZEL_TEST_OPEN_URL_AFTER;
const eatsFirst = process.env.MOZEL_TEST_LOCK_EATS_FIRST === '1';
const compile = Module.prototype._compile;
let armed = false;
Module.prototype._compile = function (content, filename) {
  if (!armed && filename.endsWith('/dist/main/index.cjs')) {
    armed = true;
    const { app } = require('electron');
    const fire = (url) => app.emit('open-url', { preventDefault() {} }, url);
    if (before) app.once('will-finish-launching', () => fire(before));
    if (after) app.once('ready', () => setTimeout(() => fire(after), 90));
    if (eatsFirst) {
      const lock = app.requestSingleInstanceLock.bind(app);
      let calls = 0;
      app.requestSingleInstanceLock = (data) => (calls++ === 0 ? false : lock(data));
    }
  }
  return compile.call(this, content, filename);
};
