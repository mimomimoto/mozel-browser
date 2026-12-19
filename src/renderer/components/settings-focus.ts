// Keeping the keyboard where it was when part of a Settings page is drawn again: a key for the focused control (its tag,
// classes, name and, for a button, its words), and the control that matches it in the new drawing.

/** A key for the focused control inside `root`, to find the same control again after a redraw. */
interface FocusKey {
  tag: string;
  cls: string;
  label: string;
  words: string;
}
const classKey = (el: Element): string => [...el.classList].filter((one) => one !== 'on').sort().join(' ');
export function focusKey(root: HTMLElement): FocusKey | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el) || el === root) return null;
  // A field's accessible name changes with its content (a select's options): its class and name identify it.
  const words = el.matches('button') ? (el.textContent ?? '').trim().slice(0, 120) : '';
  return { tag: el.tagName, cls: classKey(el), label: el.getAttribute('aria-label') ?? '', words };
}
/** Focuses the redrawn control for `key` when exactly one matches. */
export function refocus(root: HTMLElement, key: FocusKey): void {
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && root.contains(document.activeElement)) return;
  const found = [...root.getElementsByTagName(key.tag)].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && classKey(el) === key.cls && (el.getAttribute('aria-label') ?? '') === key.label && (key.words === '' || (el.textContent ?? '').trim().slice(0, 120) === key.words),
  );
  if (found.length === 1) found[0]!.focus({ preventScroll: true });
}
