// Text that comes through an input method (Japanese, Chinese, Korean; also a full-width space or mark inserted at
// once) reaches a terminal through xterm.js's hidden textarea. xterm.js decides what to send from that field: at once
// for text that arrives with no key down, one timer after an input-method key ("what the field gained"), one timer
// after a composition ends, and at once when one of its own keys goes down while a composition is open. In several
// event orders two of those send the same text (e2e/ime.spec.ts).
//
// So xterm.js is not left to decide. Each text is sent here, once, from the event that brings it:
//
// - a composed word, when its composition ends (`compositionend` carries what was committed);
// - text inserted at once, at its `input` event (by xterm.js when it does so itself, by this file otherwise).
//
// The field is emptied in the same step, so none of xterm.js's timers finds anything in it, and an input method that
// reopens the last word finds no stale text there. No key but the input method's own reaches xterm.js while a
// composition is open: at any other key xterm.js ends the composition itself and sends the word as it stands. It
// exempts Shift, Control, Option and Caps Lock, but not Command, which is the key that goes down first when Command is
// set up to switch to Eisu or Kana when tapped: the word would be sent at that key and again at the commit.
//
// One safety net under all of it: the same text twice with no key between, within a moment, is one text. No known
// event order needs it; a real input method may produce one.
//
// In a development build the shape of what happens (event kinds and lengths, never the text) goes to the console,
// where main keeps it in a file in the profile: what an input method really does cannot be driven by a test.

import type { Terminal } from '@xterm/xterm';

/** Keys that are only a modifier going down (for the trace: which kind of key came during a composition). */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
/**
 * Keys that say nothing about what is typed, named in the trace by their physical code: the keys an input method is
 * switched and steered with. Every other key is logged only as "own".
 */
const NAMED = new Set(['Lang1', 'Lang2', 'Convert', 'NonConvert', 'KanaMode', 'Enter', 'NumpadEnter', 'Space', 'Escape', 'Backspace', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
/** The keyCode a key event carries while an input method handles the key. */
const PROCESS_KEY = 229;
/** The same text again within this time, with no key between, counts as one. */
const TWICE_MS = 80;

export interface InputMethodGuard {
  /**
   * Called by the terminal's own data listener for everything xterm.js is about to send to the shell: false for text an
   * input method's commit has already sent.
   */
  passes(data: string): boolean;
  dispose(): void;
}

/**
 * `next`: the terminal's other key handler (xterm.js takes one): asked for every key this guard lets through, and its
 * false keeps the key from xterm.js too.
 */
export function guardInputMethod(term: Terminal, next: (event: KeyboardEvent) => boolean = () => true): InputMethodGuard {
  const field = term.textarea;
  if (!field) {
    term.attachCustomKeyEventHandler(next);
    return { passes: () => true, dispose: () => undefined };
  }
  let composing = false;
  /** The last key down belonged to the input method. */
  let methodKey = false;
  /** Counts key downs. */
  let keys = 0;
  /** Counts every event: a timer empties the field only when nothing came in the meantime. */
  let turn = 0;
  /** Text is being inserted at once: whether xterm.js sent it from inside the event. */
  let inserting: { sent: boolean } | null = null;
  /** What was last sent on an input method's behalf. */
  let last: { text: string; keys: number; at: number } | null = null;
  /** This file is sending: the terminal's data listener sees it like any data. */
  let sending = false;

  const note = (line: string): void => console.debug(`[ime] ${line}`);

  const send = (text: string, by: string): void => {
    if (text === '') return;
    const now = performance.now();
    const twice = last !== null && last.text === text && last.keys === keys && now - last.at < TWICE_MS;
    note(`${by} ${text.length}${twice ? ' twice' : ''}`);
    last = { text, keys, at: now };
    if (twice) return;
    sending = true;
    try {
      term.input(text, true);
    } finally {
      sending = false;
    }
  };

  /** Empties the field once nothing is under way (for text that reaches it by a path this file does not handle). */
  const settle = (): void => {
    const mine = ++turn;
    window.setTimeout(() => window.setTimeout(() => {
      if (mine === turn && !composing && field.value !== '') field.value = '';
    }, 0), 0);
  };

  const onStart = (): void => {
    composing = true;
    turn += 1;
    note('start');
  };
  /** Runs after xterm.js's own listener, which has set its timer by now: the timer will find the field empty. */
  const onEnd = (event: CompositionEvent): void => {
    composing = false;
    turn += 1;
    send(event.data ?? '', 'commit');
    field.value = '';
  };
  const onBeforeInput = (event: InputEvent): void => {
    if (!composing && event.inputType === 'insertText') inserting = { sent: false };
  };
  /** Runs after xterm.js's own listener for the same event (registered first, at `open`, in the capture phase). */
  const onInput = (event: Event): void => {
    const now = inserting;
    inserting = null;
    turn += 1;
    if (!now) {
      if (!composing) settle();
      return;
    }
    const data = (event as InputEvent).data ?? '';
    // xterm.js sends the text itself when no key is down. While the input method's key is down it leaves the text to
    // that key's timer, so it is sent from here instead. (A regular key is xterm.js's business: it sends the character
    // on keydown.)
    if (now.sent) note(`insert ${data.length} by xterm`);
    else if (methodKey) send(data, 'insert');
    if (now.sent || methodKey) field.value = '';
    else settle();
  };
  field.addEventListener('compositionstart', onStart, true);
  field.addEventListener('compositionend', onEnd);
  field.addEventListener('beforeinput', onBeforeInput, true);
  field.addEventListener('input', onInput);

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return next(event);
    keys += 1;
    turn += 1;
    methodKey = event.keyCode === PROCESS_KEY;
    const own = !methodKey && !MODIFIERS.has(event.key);
    if (methodKey || composing) note(`key ${methodKey ? 'method' : own ? `own${NAMED.has(event.code) ? ` ${event.code}` : ''}` : `modifier ${event.key}`}${composing ? ' composing' : ''}`);
    // The word belongs to the input method until it ends the composition: xterm.js gets no other key, not even a modifier.
    if (composing && !methodKey) return false;
    return next(event);
  });

  return {
    passes: (data) => {
      if (sending) return true;
      const now = performance.now();
      if (inserting) {
        // xterm.js sends the text of an insertion by itself.
        inserting.sent = true;
        last = { text: data, keys, at: now };
        return true;
      }
      // Anything else is a key, a paste, or xterm.js reading its own field. The text an input method has just committed,
      // again, with no key between, is that reading: once is enough.
      if (last !== null && last.text === data && last.keys === keys && now - last.at < TWICE_MS) {
        note(`xterm ${data.length} twice`);
        return false;
      }
      return true;
    },
    dispose: () => {
      field.removeEventListener('compositionstart', onStart, true);
      field.removeEventListener('compositionend', onEnd);
      field.removeEventListener('beforeinput', onBeforeInput, true);
      field.removeEventListener('input', onInput);
    },
  };
}
