// Text from an input method reaches the shell once (components/terminal-ime.ts).
// It is typed as an input method types it: the DevTools protocol composes text in the terminal's
// own field (Input.imeSetComposition), commits it (Input.insertText) and sends the keys an input
// method holds (code 229) or lets through. A real shell runs `cat` into a file, which is what
// the shell was sent. No real input method is driven: what one does on this Mac between a key
// and its text is not in these tests, only the orders of events that xterm.js got wrong.
import { access, mkdtemp, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type CDPSession } from '@playwright/test';
import { launchMozel, menuCommand, type App } from './helpers.ts';

let mozel: App;
let cdp: CDPSession;
let dir = '';
let session = '';

type Bridge = (channel: string, payload?: unknown) => Promise<unknown>;
const bridge: Bridge = (channel, payload) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const write = (data: string): Promise<unknown> => bridge('term:write', { sessionId: session, data });
const field = () => mozel.chrome.locator('.pane .xterm textarea');

/** A key as the page sees it: 229 while the input method has it. */
const key = (type: 'rawKeyDown' | 'keyUp', code = 229, more: Record<string, string | number> = {}): Promise<unknown> =>
  cdp.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...more });
const compose = (text: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (text: string): Promise<unknown> => cdp.send('Input.insertText', { text });
/** A word typed step by step and committed, every key the input method's. */
const word = async (steps: string[], committed: string): Promise<void> => {
  for (const step of steps) {
    await key('rawKeyDown');
    await compose(step);
    await key('keyUp');
  }
  await key('rawKeyDown');
  await commit(committed);
  await key('keyUp');
};
/** The page's timers have run: xterm.js reads its field one turn after an event, the guard empties it after two. */
const turns = (): Promise<void> => mozel.chrome.evaluate(() => new Promise<void>((resolve) => setTimeout(() => setTimeout(() => setTimeout(() => setTimeout(resolve, 0), 0), 0), 0)));

/** What the shell is sent while `type` runs: `cat` writes it into a file. */
const sent = async (name: string, type: () => Promise<void>): Promise<string> => {
  const file = path.join(dir, `${name}.txt`);
  await write(`cat > ${file}\r`);
  // The redirect makes the file before cat reads its first byte.
  await expect.poll(() => access(file).then(() => true, () => false)).toBe(true);
  await mozel.chrome.locator('.pane .xterm').click();
  await expect(field()).toBeFocused();
  await type();
  await turns();
  // The line is ended and the input closed: sent after everything the page sent before it.
  await write('\r\x04');
  await expect.poll(async () => (await readFile(file, 'utf8')).endsWith('\n')).toBe(true);
  return (await readFile(file, 'utf8')).replace(/\n$/, '');
};

test.beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mozel-ime-')));
  mozel = await launchMozel();
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!.keyboard.press('Escape');
  await menuCommand(mozel, 'New Terminal');
  await mozel.chrome.locator('.pane .xterm').waitFor();
  const state = (await bridge('state:get')) as { spaces: Array<{ activeItemId: string }>; items: Record<string, { sessionId?: string }> };
  session = state.items[state.spaces[0]!.activeItemId]!.sessionId!;
  expect(session).not.toBe('');
  cdp = await mozel.chrome.context().newCDPSession(mozel.chrome);
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a word that is composed and committed reaches the shell once: alone, two in a row, and one begun while the last is still open', async () => {
  expect(await sent('word', () => word(['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', 'にほんg', 'にほんご', '日本語'], '日本語'))).toBe('日本語');
  expect(
    await sent('two', async () => {
      await word(['あ', 'あめ'], '雨');
      await word(['か', 'かぜ'], '風');
    }),
  ).toBe('雨風');
  // The input method commits one word and opens the next within one key.
  expect(
    await sent('chained', async () => {
      for (const step of ['あ', 'あい']) {
        await key('rawKeyDown');
        await compose(step);
        await key('keyUp');
      }
      await key('rawKeyDown');
      await commit('愛');
      await compose('う');
      await key('keyUp');
      await key('rawKeyDown');
      await commit('う');
      await key('keyUp');
    }),
  ).toBe('愛う');
  // A candidate chosen with the pointer: the commit comes with no key down.
  expect(
    await sent('pointer', async () => {
      for (const step of ['さ', 'さく', 'さくら']) {
        await key('rawKeyDown');
        await compose(step);
        await key('keyUp');
      }
      await commit('桜');
    }),
  ).toBe('桜');
});

test('text that is put in at once reaches the shell once and in order: when its key came up first, and when two arrive before the page has run a timer', async () => {
  // The key comes up before its text arrives (a page that was busy, an input method that answers late).
  expect(
    await sent('late', async () => {
      for (let i = 0; i < 4; i += 1) {
        await key('rawKeyDown');
        await key('keyUp');
        await commit('〜');
      }
    }),
  ).toBe('〜〜〜〜');
  // Two marks, each under its own key, faster than the page's timers.
  expect(
    await sent('marks', async () => {
      for (let i = 0; i < 4; i += 1) {
        await key('rawKeyDown');
        await commit('、');
        await key('keyUp');
        await key('rawKeyDown');
        await commit('。');
        await key('keyUp');
      }
    }),
  ).toBe('、。、。、。、。');
  // And in one burst: nothing waits for the page between the events.
  expect(await sent('burst', () => Promise.all([key('rawKeyDown'), commit('　'), key('keyUp'), key('rawKeyDown'), commit('。'), key('keyUp')]).then(() => undefined))).toBe('　。');
});

test('a key with a code of its own that goes down while a word is composed does not send the word twice', async () => {
  expect(
    await sent('own', async () => {
      for (const step of ['k', 'か', 'かn', 'かん', 'かんj', 'かんじ']) {
        await key('rawKeyDown');
        await compose(step);
        await key('keyUp');
      }
      // The Eisu key of a Japanese keyboard, as a key that is not the input method's.
      await key('rawKeyDown', 0x15, { key: 'Eisu', code: 'Lang2' });
      await commit('かんじ');
      await key('keyUp', 0x15, { key: 'Eisu', code: 'Lang2' });
    }),
  ).toBe('かんじ');
  // Ordinary keys go on working after it: letters, and Return, which ends the line.
  expect(
    await sent('after', async () => {
      await word(['や', 'やま'], '山');
      await turns();
      await mozel.chrome.keyboard.type('ok');
    }),
  ).toBe('山ok');
});

test('a word confirmed with the 英数 key reaches the shell once, whichever comes first: the key or the commit', async () => {
  const eisu = { key: 'Eisu', code: 'Lang2' };
  const typed = async (steps: string[]): Promise<void> => {
    for (const step of steps) {
      await key('rawKeyDown');
      await compose(step);
      await key('keyUp');
    }
  };
  // The commit first, the key (with a code of its own) right behind it, in one burst and step by step.
  expect(
    await sent('eisu-burst', async () => {
      await typed(['え', 'えい', 'えいご']);
      await Promise.all([commit('えいご'), key('rawKeyDown', 0x15, eisu), key('keyUp', 0x15, eisu)]);
    }),
  ).toBe('えいご');
  expect(
    await sent('eisu-steps', async () => {
      await typed(['え', 'えい', 'えいご']);
      await commit('えいご');
      await key('rawKeyDown', 0x15, eisu);
      await key('keyUp', 0x15, eisu);
    }),
  ).toBe('えいご');
  // A commit that arrives twice with no key between (as a composition's end, and as text put in at once) is one word.
  expect(
    await sent('twice-over', async () => {
      await typed(['と', 'とう', 'とうきょう']);
      await key('rawKeyDown');
      await Promise.all([commit('東京'), commit('東京')]);
      await key('keyUp');
    }),
  ).toBe('東京');
  // The same word typed twice is two words, and letters of the keyboard's own after a word are all there.
  expect(
    await sent('same-twice', async () => {
      await word(['は', 'はい'], 'はい');
      await word(['は', 'はい'], 'はい');
      await turns();
      await mozel.chrome.keyboard.type('aa aa');
    }),
  ).toBe('はいはいaa aa');
  // The field loses the keyboard while a word is open: the browser ends the composition as it stands, once.
  expect(
    await sent('left', async () => {
      await typed(['そ', 'そら']);
      await mozel.chrome.evaluate(() => (document.activeElement as HTMLElement).blur());
      await mozel.chrome.locator('.pane .xterm').click();
    }),
  ).toBe('そら');
});

test('a ⌘ key that goes down while a word is open sends nothing: the word reaches the shell once, when the input method commits it', async () => {
  // What a real input method does, as a trace of kinds of events and lengths records it: the keys of a word; then
  // "key modifier composing", "key own composing"; then "commit 2". A ⌘ key tapped for Eisu is that order: ⌘ goes down,
  // the Eisu key follows, the word is committed. xterm.js takes Shift, Control and Option for modifiers while a word is
  // open, and not ⌘: at ⌘ it would end the composition by itself and send the word as it stood, and the commit would
  // send it again.
  const meta = { key: 'Meta', code: 'MetaLeft', modifiers: 4 };
  const eisu = { key: 'Eisu', code: 'Lang2' };
  const typed = async (steps: string[]): Promise<void> => {
    for (const step of steps) {
      await key('rawKeyDown');
      await compose(step);
      await key('keyUp');
    }
  };
  const tap = async (): Promise<void> => {
    await key('rawKeyDown', 0x5b, meta);
    await key('keyUp', 0x5b, { key: 'Meta', code: 'MetaLeft' });
  };
  expect(
    await sent('meta-eisu', async () => {
      await typed(['あ', 'あい']);
      await tap();
      await key('rawKeyDown', 0x15, eisu);
      await commit('あい');
      await key('keyUp', 0x15, eisu);
    }),
  ).toBe('あい');
  // The second word of the trace: twice a modifier and a key of its own while the word stays open, more of the
  // word, then both again and the commit.
  expect(
    await sent('meta-twice', async () => {
      await typed(['に', 'にほ']);
      for (let round = 0; round < 2; round += 1) {
        await tap();
        await key('rawKeyDown', 0x15, eisu);
        await key('keyUp', 0x15, eisu);
      }
      await typed(['にほん', 'にほんご']);
      await tap();
      await key('rawKeyDown', 0x15, eisu);
      await commit('日本語');
      await key('keyUp', 0x15, eisu);
    }),
  ).toBe('日本語');
  // ⌘ by itself, with no word open, is still the terminal's: what is typed after it arrives.
  expect(
    await sent('meta-alone', async () => {
      await tap();
      await mozel.chrome.keyboard.type('ok');
    }),
  ).toBe('ok');
});

test('the terminal\'s field is empty between words: an input method finds no old word in it to open again', async () => {
  await write(`cat > ${path.join(dir, 'field.txt')}\r`);
  await mozel.chrome.locator('.pane .xterm').click();
  await expect(field()).toBeFocused();
  await word(['に', 'にほ', 'にほん'], '日本');
  await expect.poll(() => field().inputValue()).toBe('');
  await key('rawKeyDown');
  await commit('、');
  await key('keyUp');
  await expect.poll(() => field().inputValue()).toBe('');
  // While a word is open it is in the field, where the input method needs it.
  await key('rawKeyDown');
  await compose('ご');
  await key('keyUp');
  await turns();
  expect(await field().inputValue()).toBe('ご');
  await key('rawKeyDown');
  await commit('語');
  await key('keyUp');
  await expect.poll(() => field().inputValue()).toBe('');
  await write('\r\x04');
  await expect.poll(async () => readFile(path.join(dir, 'field.txt'), 'utf8').catch(() => '')).toBe('日本、語\n');
});

test('in a field of the chrome the keys of an open composition are the input method\'s: Return confirms the word and does not end the rename, Escape does not close it', async () => {
  const { chrome } = mozel;
  const name = chrome.locator('.spaces .space input.name');
  await chrome.locator('.spaces .space.active').dblclick();
  await expect(name).toBeFocused();
  await name.fill('');
  for (const step of ['し', 'しご', 'しごと']) {
    await key('rawKeyDown');
    await compose(step);
    await key('keyUp');
  }
  const spaceName = async (): Promise<string> => ((await bridge('state:get')) as { spaces: Array<{ name: string }> }).spaces[0]!.name;
  const before = await spaceName();
  // Return while the word is open: the input method's (it converts, or confirms). Nothing is renamed
  // (asked of main after the key: a rename sent by that key would have arrived before the question), and the field stays.
  await key('rawKeyDown', 229, { key: 'Enter', code: 'Enter' });
  await key('keyUp', 229, { key: 'Enter', code: 'Enter' });
  expect(await spaceName()).toBe(before);
  await expect(name).toBeFocused();
  // Escape while the word is open takes the conversion back, not the rename.
  await key('rawKeyDown', 229, { key: 'Escape', code: 'Escape' });
  await key('keyUp', 229, { key: 'Escape', code: 'Escape' });
  await expect(name).toBeFocused();
  await key('rawKeyDown');
  await commit('仕事');
  await key('keyUp');
  await expect(name).toHaveValue('仕事');
  // With no word open, Return is the field's again.
  await chrome.keyboard.press('Enter');
  await expect(name).toHaveCount(0);
  await expect(chrome.locator('.spaces .space.active .name')).toHaveText('仕事');
  expect(await spaceName()).toBe('仕事');
});
