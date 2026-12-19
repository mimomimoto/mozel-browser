// While an input method composes a word, Return, Escape and the arrows belong to it. Mozel's fields act on those keys
// (submit, close, move a selection), which would act on a half-converted word.
//
// One window listener in the capture phase, registered before any field's own (this module is imported first), stops
// such key events from propagating. The input method has already had them; nothing is prevented.
//
// Not used in the terminal: xterm.js tracks composition itself (components/terminal-ime.ts).

/** The keyCode of a key event the input method handles. */
const PROCESS_KEY = 229;

export function composingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === PROCESS_KEY;
}

for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(
    type,
    (event) => {
      if (!composingKey(event)) return;
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
      if (target.closest('.xterm')) return;
      event.stopImmediatePropagation();
    },
    true,
  );
}
