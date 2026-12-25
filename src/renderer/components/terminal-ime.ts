// Input-method text (Japanese, Chinese, Korean; also a full-width space or mark inserted at once) reaches a terminal
// through xterm.js's hidden textarea. xterm.js sends from that field at once for text that arrives with no key down,
// one timer after an input-method key, one timer after a composition ends, and at once when one of its own keys goes
// down during a composition. In several event orders two of those send the same text.
//
// So each text is sent here, once, from the event that brings it:
//
// - a composed word when its composition ends (`compositionend` carries what was committed);
// - text inserted at once, at its `input` event (by xterm.js when it does so itself, by this file otherwise).
//
// The field is emptied in the same step, so xterm.js's timers find nothing, and an input method that reopens the last
// word finds no stale text. No key but the input method's reaches xterm.js during a composition: at any other key
// xterm.js ends the composition and sends the word. It exempts Shift, Control, Option and Caps Lock but not Command,
// which goes down first when Command is set to switch to Eisu or Kana on tap: the word would be sent twice.
//
// Safety net: the same text twice with no key between, within a moment, counts once. No known event order needs it.
//
// In a development build the shape of events (kinds and lengths, never the text) goes to the console, which main
// saves to a file in the profile: a real input method cannot be driven by a test.

import type { Terminal } from '@xterm/xterm';

/** Keys that are only a modifier going down (the trace names which kind of key came during a composition). */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
/**
 * Keys that say nothing about what is typed (those an input method is switched and steered with), logged in the trace
 * by their physical code. Every other key is logged as "own".
 */
const NAMED = new Set(['Lang1', 'Lang2', 'Convert', 'NonConvert', 'KanaMode', 'Enter', 'NumpadEnter', 'Space', 'Escape', 'Backspace', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
/** The keyCode of a key event the input method handles. */
const PROCESS_KEY = 229;
/** The same text again within this time, with no key between, counts as one. */
const TWICE_MS = 80;

interface InputMethodGuard {
  /**
   * Called by the terminal's data listener for everything xterm.js is about to send: false for text an input method's
   * commit has already sent.
   */
  passes(data: string): boolean;
  dispose(): void;
}

/**
 * `next`: the terminal's other key handler (xterm.js takes only one), asked for every key this guard lets through; its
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
  let keys = 0;
  /** Counts every event: a timer empties the field only when nothing came meanwhile. */
  let turn = 0;
  /** Text is being inserted at once; `sent` when xterm.js sent it inside the event. */
  let inserting: { sent: boolean } | null = null;
  /** What was last sent for an input method. */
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

  /** Empties the field once nothing is under way (for text that arrives by a path this file does not handle). */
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
  /** Runs after xterm.js's own listener, which has set its timer by now: the timer finds the field empty. */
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
    // xterm.js sends the text itself when no key is down. While the input method's key is down it leaves the text to that
    // key's timer, so it is sent from here. (A regular key's character is sent by xterm.js on keydown.)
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
    // During a composition xterm.js gets no other key, not even a modifier.
    if (composing && !methodKey) return false;
    return next(event);
  });

  return {
    passes: (data) => {
      if (sending) return true;
      const now = performance.now();
      if (inserting) {
        // xterm.js sends an insertion's text itself.
        inserting.sent = true;
        last = { text: data, keys, at: now };
        return true;
      }
      // Anything else is a key, a paste, or xterm.js reading its own field. Text the input method just committed, again with
      // no key between, is that reading: once is enough.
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
