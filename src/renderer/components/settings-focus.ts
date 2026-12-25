// Keeping the keyboard where it was when part of a Settings page is drawn again: a key for the focused control (its tag,
// classes, name and, for a button, its words), and the control that matches it in the new drawing. Where none or several
// match (its words changed with the choice, or two rows have the same control), its place is taken: the row it stood in,
// and which of the row's controls it was.

/** A key for the focused control inside `root`, to find the same control again after a redraw. */
interface FocusKey {
  tag: string;
  cls: string;
  label: string;
  words: string;
  row: string;
  /** Its number among the controls of its row, and how many the row had. */
  at: number;
  of: number;
  /** A field's selection. */
  from: number | null;
  to: number | null;
}
/** Classes that say how a control stands, not which it is. */
const STATES = new Set(['on', 'selected']);
const classKey = (el: Element): string => [...el.classList].filter((one) => !STATES.has(one)).sort().join(' ');

const ROWS = '.setting-row, .perm-row, .ext-row, section';
const CONTROLS = 'button, input, select, textarea';
/** A row's name: its label, its site, its extension; for a control outside a row, its group's heading. */
const rowName = (row: Element): string => (row.querySelector('.label, .origin, .name, h3')?.textContent ?? '').trim();
export function focusKey(root: HTMLElement): FocusKey | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el) || el === root) return null;
  // A field's accessible name changes with its content (a select's options): its class and name identify it.
  const words = el.matches('button') ? (el.textContent ?? '').trim().slice(0, 120) : '';
  const row = el.closest(ROWS);
  const controls = row ? [...row.querySelectorAll(CONTROLS)] : [];
  return { tag: el.tagName, cls: classKey(el), label: el.getAttribute('aria-label') ?? '', words, row: row ? rowName(row) : '', at: controls.indexOf(el), of: controls.length, ...(el instanceof HTMLInputElement ? { from: el.selectionStart, to: el.selectionEnd } : { from: null, to: null }) };
}
/** Focuses the redrawn control for `key`: the only one that matches, else the one in its place. */
export function refocus(root: HTMLElement, key: FocusKey): void {
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && root.contains(document.activeElement)) return;
  const found = [...root.getElementsByTagName(key.tag)].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && classKey(el) === key.cls && (el.getAttribute('aria-label') ?? '') === key.label && (key.words === '' || (el.textContent ?? '').trim().slice(0, 120) === key.words),
  );
  const same = found.length === 1 ? found[0]! : key.at >= 0 && key.row !== '' ? inPlace(root, key) : null;
  // At its limit a stepper's button is off: the keyboard goes to what still answers in its row.
  const target = same?.matches(':disabled') ? same.closest(ROWS)?.querySelector<HTMLElement>(':is(button, input, select, textarea):not(:disabled)') : same;
  target?.focus({ preventScroll: true });
  if (key.from !== null && target instanceof HTMLInputElement && target.selectionStart !== null) target.setSelectionRange(key.from, key.to);
}

/**
 * The control in `key`'s place in its row as drawn now (the last one, when the row has fewer); null when the row is gone,
 * or when a whole group, whose rows come and go, has not as many controls as it had.
 */
function inPlace(root: HTMLElement, key: FocusKey): HTMLElement | null {
  const rows = [...root.querySelectorAll(ROWS)].filter((row) => rowName(row) === key.row);
  if (rows.length !== 1) return null;
  const controls = rows[0]!.querySelectorAll<HTMLElement>(CONTROLS);
  if (rows[0]!.matches('section') && controls.length !== key.of) return null;
  return controls[Math.min(key.at, controls.length - 1)] ?? null;
}
