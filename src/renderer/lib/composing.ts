// While an input method composes a word in a text field, the keys belong to the input method: Return confirms the
// conversion, Escape cancels it, the arrows walk the candidates. Mozel's fields act on those keys themselves (Return
// goes to the address, ends a rename, runs a command; Escape closes; the arrows move a selection), which would submit
// a half-converted word or close its field mid-composition.
//
// One listener per page, registered before any field's own (this module is imported first, and listens on the window
// in the capture phase): a key event that belongs to an open composition is not passed on. The input method has
// already had it; nothing is prevented.
//
// Not in the terminal, where xterm.js tracks a composition by its keys (components/terminal-ime.ts).

/** The keyCode a key event carries while an input method handles the key. */
const PROCESS_KEY = 229;

/** True for a key event an input method is using for the word it composes. */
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
