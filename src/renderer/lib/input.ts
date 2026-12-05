// Which input drove the last change: keyboard or pointer. Motion rules differ: a keyboard-driven change (⌃Tab, ⌥⌘→,
// ⇧⌘A) repeats hundreds of times a day and gets no animation; the same change by mouse may glide.

let lastKeyAt = 0;
let lastPointerAt = 0;

window.addEventListener('keydown', () => (lastKeyAt = performance.now()), true);
window.addEventListener('pointerdown', () => (lastPointerAt = performance.now()), true);

/** True when a key press was the most recent input and happened within the last second. */
export function keyboardDriven(): boolean {
  return lastKeyAt > lastPointerAt && performance.now() - lastKeyAt < 1000;
}

/**
 * True when a press in this page was the most recent input, within the last second. Not the negation of
 * `keyboardDriven`: a command that comes through IPC (a menu shortcut, the palette) is a key this page never saw, so a
 * change it makes counts as neither and gets no motion.
 */
export function pointerDriven(): boolean {
  return lastPointerAt > lastKeyAt && performance.now() - lastPointerAt < 1000;
}

/**
 * True while focus is somewhere a stage item must not take it back from: a chrome text field (a rename, the address, a
 * filter), anything in a drawer beside the stage (a session card, a list row), or anything in a chrome popover (a
 * space's icons or colours; otherwise a terminal in front would take focus from an icon tile while the folded sidebar
 * slides out). `own` is the item's own editing surface ('.xterm', '.board'): a field inside it belongs to the item.
 */
export function keyboardElsewhere(own: string): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el.closest(own)) return false;
  // The strip of a tab's shells: arrows move between its names, and a redraw must not move focus to the shell.
  if (el.closest('.drawer, [role="dialog"], .shs')) return true;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable;
}
