// The window moves from its top row: the sidebars' rows and the stage's bar above the panes (styles/app.css). The bar's
// controls are no drag region; the room the address leaves free is, so the bar can be held in every shape of the window.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const css = readFileSync(path.join(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'app.css'), 'utf8');

/** The declarations of the one rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  assert.notEqual(at, -1, `a rule for ${selector}`);
  assert.equal(css.indexOf(`\n${selector} {`, at + 1), -1, `one rule for ${selector}`);
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

test('the sidebars’ rows, the content’s top and the stage’s bar move the window', () => {
  for (const selector of ['.titlebar', '.content::before', '.stage-bar']) assert.match(rule(selector), /-webkit-app-region: drag;/, selector);
});

test('every control in the stage’s bar is no drag region: buttons, fields, the address, find, chips and the split’s map', () => {
  const noDrag = rule('.pane-header :is(button, input, .pane-address, .pane-find, .chip), .split-map');
  assert.match(noDrag, /-webkit-app-region: no-drag;/);
});

test('the address does not fill the bar: it takes its words’ room (a page’s up to 560 pt) and stands in its middle', () => {
  const address = rule('.pane-address');
  assert.match(address, /flex: 0 1 auto;/, 'it never grows');
  assert.match(address, /margin: 0 auto;/, 'the free room is on its two sides');
  assert.match(rule('.pane-site'), /margin: 0 -30px 0 auto;/, 'the site button over its start carries the free room before it');
  assert.match(rule(".pane-header[data-kind='web'] .pane-address"), /flex: 0 1 560px;/);
  // Nothing else in the bar grows into the free room.
  for (const selector of ['.pane-chips, .pane-tools', '.pane-header .pane-title']) assert.doesNotMatch(rule(selector), /flex: 1/, selector);
});
