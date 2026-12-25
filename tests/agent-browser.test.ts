// A tool at work in a lent tab when the user takes the tab over, or back (main/agent-browser.ts): it stops where it is,
// and what the page shows from then on is not told. A stand-in for the page answers the tools' calls.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebContents } from 'electron';
import { AgentBrowser } from '../src/main/agent-browser.ts';

interface Scene {
  browser: AgentBrowser;
  /** What reached the page: words typed, keys and presses. */
  typed: string[];
  events: string[];
  /** The addresses it was sent to. */
  loaded: string[];
  /** Pictures of a step that were kept. */
  kept: string[];
  /** The user has the tab now; it is not lent any more. */
  taken: boolean;
  back: boolean;
  /** What a field of the page holds, told in every reading of it. */
  field: string;
  /** Runs before the page answers this operation. */
  at: (op: string) => void;
}

function scene(): Scene {
  const s: Scene = { typed: [], events: [], loaded: [], kept: [], taken: false, back: false, field: '', at: () => undefined, browser: undefined as unknown as AgentBrowser };
  const answer = (code: string): unknown => {
    const op = /"op":"([a-z]+)"/.exec(code.slice(code.lastIndexOf('{"op"')))?.[1] ?? '';
    s.at(op);
    if (op === 'kind') return { tag: 'input', type: 'text', role: 'textbox', checked: false, editable: true, line: 'textbox "Name"' };
    if (op === 'focus') return 'focused';
    if (op === 'rect' || op === 'place' || op === 'active') return { x: 10, y: 10, w: 100, h: 20, line: 'button "Send"' };
    if (op === 'snapshot') return { title: 'Sign in', url: 'http://127.0.0.1/in', doc: 'd1', nodes: [{ d: 0, t: `textbox "Name" [ref=e1] value="${s.field}"`, k: 'act' }], next: 1, scroll: { y: 0, height: 100, view: 100 }, password: false };
    return null;
  };
  const picture = { isEmpty: () => false, getSize: () => ({ width: 10, height: 10 }), toJPEG: () => Buffer.from('jpeg'), toPNG: () => Buffer.from('png') };
  const contents = {
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    getZoomFactor: () => 1,
    getURL: () => 'http://127.0.0.1/in',
    navigationHistory: { canGoBack: () => true },
    // No protocol here: the tools go on without it.
    debugger: { isAttached: () => false, attach: () => assert.fail('no protocol'), removeListener: () => undefined },
    executeJavaScriptInIsolatedWorld: (_world: number, [script]: [{ code: string }]) => Promise.resolve().then(() => answer(script.code)),
    insertText: (words: string) => Promise.resolve(s.typed.push(words)).then(() => s.at('typed')),
    sendInputEvent: (event: { type: string }) => s.events.push(event.type),
    capturePage: () => Promise.resolve(picture),
  } as unknown as WebContents;
  s.browser = new AgentBrowser({
    lent: () => (s.back ? [] : [{ id: 'tab', title: 'Sign in', url: 'http://127.0.0.1/in' }]),
    contents: () => contents,
    wake: () => contents,
    load: (_tab, url) => {
      s.loaded.push(url);
      s.at('load');
      return Promise.resolve();
    },
    back: () => s.loaded.push('back'),
    askingToLeave: () => false,
    recorded: (_thread, _tab, words) => s.kept.push(words),
    // The cursor's glide to where it presses, the moment a user presses Take Over in.
    show: (_thread, _tab, step) => Promise.resolve(s.at(`show ${step.kind}`)),
    takenOver: () => s.taken,
  });
  return s;
}

const FIELDS = ['e1', 'e2', 'e3', 'e4', 'e5'].map((ref) => ({ ref, value: `words for ${ref}` }));

test('a form that is being filled stops when the user takes the tab over, or takes it back', async () => {
  for (const how of ['taken', 'back'] as const) {
    const s = scene();
    s.at = (what) => {
      if (what === 'typed' && s.typed.length === 2) s[how] = true;
    };
    await assert.rejects(s.browser.fill('t3-a', 'tab', FIELDS), how === 'taken' ? /took over this tab .* while this was under way/ : /not lent to you/);
    assert.deepEqual(s.typed, ['words for e1', 'words for e2'], how);
    assert.deepEqual(s.kept, [], how);
  }
});

test('a press, a key, words, a scroll and an address do not land after Take Over, however late in the tool it came', async () => {
  const acts: Array<[string, string, (s: Scene) => Promise<unknown>]> = [
    ['click', 'show move', (s) => s.browser.click('t3-a', 'tab', 'e1')],
    ['hover', 'show move', (s) => s.browser.hover('t3-a', 'tab', 'e1')],
    ['press', 'show focus', (s) => s.browser.press('t3-a', 'tab', 'Enter')],
    ['type', 'show focus', (s) => s.browser.type('t3-a', 'tab', 'late words')],
    ['scroll', 'show scroll', (s) => s.browser.scroll('t3-a', 'tab', 'down', 1)],
    ['navigate', 'show read', (s) => s.browser.navigate('t3-a', 'tab', 'http://127.0.0.1/next')],
  ];
  for (const [name, moment, act] of acts) {
    const s = scene();
    s.at = (what) => {
      if (what === moment) s.taken = true;
    };
    await assert.rejects(act(s), /took over this tab/, name);
    assert.deepEqual([s.events, s.typed, s.loaded, s.kept], [[], [], [], []], name);
  }
});

test('what the page shows once the user has it is not told: not by a tool that was waiting for it', async () => {
  // The page an address led to is read after it has settled: the user pressed Take Over meanwhile and typed a name.
  const s = scene();
  s.at = (what) => {
    if (what !== 'quiet') return;
    s.taken = true;
    s.field = 'the user’s own name';
  };
  for (const act of [() => s.browser.navigate('t3-a', 'tab', 'http://127.0.0.1/in'), () => s.browser.click('t3-a', 'tab', 'e1')]) {
    s.taken = false;
    await assert.rejects(act(), (error: Error) => /took over this tab/.test(error.message) && !error.message.includes('own name'));
  }
  assert.deepEqual(s.kept, []);
  // Waiting for words: it ends with Take Over, not with the words that come after it, nor 15 s later.
  const w = scene();
  setTimeout(() => (w.taken = true), 100);
  const began = Date.now();
  await assert.rejects(w.browser.wait('t3-a', 'tab', 'Welcome'), /took over this tab/);
  assert.ok(Date.now() - began < 3_000);
});
