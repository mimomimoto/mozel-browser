// The Custom colour chooser for a bot's face: a small card under the Custom… swatch of the Colour row in New Bot and a
// bot's settings. Sixty colours in twelve columns (shared/face-colour.ts), a hex field, and a preview of the face.
// Arrows move through the colours and preview each; Return, Space or a press chooses; Escape closes without a change.
// The card is attached to the page's body, outside the bot page, so Orca's updates redrawing that page leave it alone.
// Parts are named `obt-cc-*`.

import { CHOOSER_COLUMNS, CHOOSER_ROWS, customFace, typedHex } from '../../shared/face-colour.ts';
import { h } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';

interface ColourChooserOptions {
  /** The Custom… swatch it opens under (focus returns to it, or to its redrawn copy from `again`). */
  anchor: HTMLElement;
  /** Finds the swatch again after the page was redrawn. */
  again: () => HTMLElement | null;
  /** The page it belongs to: the card closes when it is hidden. */
  host: HTMLElement;
  /** The current colour, when it is a custom one. */
  value: string | null;
  /** The face's letters. */
  letters: string;
  choose: (hex: string) => void;
}

let open: { el: HTMLElement; close: (back: boolean) => void } | null = null;

export function colourChooserOpen(): boolean {
  return open !== null;
}

/** Closes the chooser if it is open (the page went or changed target). */
export function closeColourChooser(): void {
  open?.close(false);
}

/** A face drawn in a custom colour (components/orca-bots.ts `tileFace` draws the same for a bot). */
export function customTile(colour: string, letters: string, size: number): HTMLElement {
  const look = customFace(colour);
  const scale = letters.length > 1 ? 0.42 : 0.5;
  const el = h('span', { class: `obt-face tile custom${look.near.map((one) => ` near-${one}`).join('')}`, style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(8, Math.round(size * scale))}px`, borderRadius: `${Math.max(4, Math.round(size * 0.28))}px` }, dataset: { letters, colour, ink: look.ink }, attrs: { 'aria-hidden': 'true' } }, letters);
  el.style.setProperty('--h', colour);
  el.style.setProperty('--ink', look.ink);
  return el;
}

export function openColourChooser(options: ColourChooserOptions): void {
  closeColourChooser();
  const all = CHOOSER_ROWS.flat();
  let shown = options.value ?? all[Math.floor(CHOOSER_COLUMNS * 2 + 8)]!.hex;
  const preview = h('span', { class: 'obt-cc-face' });
  const said = h('span', { class: 'obt-cc-said', attrs: { 'aria-live': 'polite' } });
  const hex = h('input', { class: 'field obt-cc-hex', value: shown, attrs: { 'aria-label': 'Hex colour', maxlength: '7', spellcheck: 'false', autocomplete: 'off', placeholder: '#rrggbb' } });
  const chooseBtn = h('button', { class: 'btn sm obt-cc-choose', type: 'button' }, 'Choose');
  const nameOf = (colour: string): string => all.find((one) => one.hex === colour)?.name ?? 'Your colour';
  const show = (colour: string, fromField = false): void => {
    shown = colour;
    preview.replaceChildren(customTile(colour, options.letters, 32));
    said.textContent = `${nameOf(colour)} · ${colour}`;
    if (!fromField) hex.value = colour;
    hex.removeAttribute('aria-invalid');
    chooseBtn.disabled = false;
    for (const cell of cells) cell.classList.toggle('on', cell.dataset['hex'] === colour);
  };
  const cells: HTMLButtonElement[] = [];
  const grid = h('div', { class: 'obt-cc-grid', style: { gridTemplateColumns: `repeat(${CHOOSER_COLUMNS}, 1fr)` }, attrs: { role: 'group', 'aria-label': 'Colours' } });
  CHOOSER_ROWS.forEach((row, r) =>
    row.forEach((one, c) => {
      const cell = h('button', { class: 'obt-cc-cell', type: 'button', title: `${one.name} · ${one.hex}`, dataset: { hex: one.hex, row: String(r), col: String(c) }, attrs: { 'aria-label': `${one.name}, ${one.hex}`, tabindex: '-1' } });
      cell.style.setProperty('--c', one.hex);
      cells.push(cell);
      grid.append(cell);
    }),
  );
  // One Tab stop in the grid: the current colour, else the first.
  const start = cells.find((cell) => cell.dataset['hex'] === shown) ?? cells[0]!;
  start.tabIndex = 0;
  const el = h(
    'div',
    { class: `obt-cc${keyboardDriven() ? ' instant' : ''}`, attrs: { role: 'dialog', 'aria-label': 'Custom colour' } },
    grid,
    h('div', { class: 'obt-cc-foot' }, preview, h('div', { class: 'obt-cc-words' }, said, h('div', { class: 'obt-cc-entry' }, hex, chooseBtn))),
  );

  const choose = (colour: string): void => {
    finish(true);
    options.choose(colour);
  };
  grid.addEventListener('click', (event) => {
    const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('.obt-cc-cell');
    if (cell) choose(cell.dataset['hex']!);
  });
  grid.addEventListener('keydown', (event) => {
    const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('.obt-cc-cell');
    if (!cell) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(cell.dataset['hex']!);
      return;
    }
    const r = Number(cell.dataset['row']);
    const c = Number(cell.dataset['col']);
    const rows = CHOOSER_ROWS.length;
    const to = event.key === 'ArrowRight' ? [r, (c + 1) % CHOOSER_COLUMNS] : event.key === 'ArrowLeft' ? [r, (c - 1 + CHOOSER_COLUMNS) % CHOOSER_COLUMNS] : event.key === 'ArrowDown' ? [(r + 1) % rows, c] : event.key === 'ArrowUp' ? [(r - 1 + rows) % rows, c] : event.key === 'Home' ? [r, 0] : event.key === 'End' ? [r, CHOOSER_COLUMNS - 1] : null;
    if (!to) return;
    event.preventDefault();
    const next = cells[to[0]! * CHOOSER_COLUMNS + to[1]!]!;
    for (const one of cells) one.tabIndex = one === next ? 0 : -1;
    next.focus();
    // Moving previews the colour on the face; only Return, Space or a press chooses it.
    show(next.dataset['hex']!);
  });
  hex.addEventListener('input', () => {
    const typed = typedHex(hex.value);
    if (typed) show(typed, true);
    else {
      hex.setAttribute('aria-invalid', 'true');
      chooseBtn.disabled = true;
    }
  });
  hex.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const typed = typedHex(hex.value);
    if (typed) choose(typed);
  });
  chooseBtn.addEventListener('click', () => {
    const typed = typedHex(hex.value);
    if (typed) choose(typed);
  });
  // The card handles Escape, so the page under it stays (a covering page closes on any Escape that reaches the document).
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(true);
  });
  // A press anywhere else closes it unchanged (the swatch's own press toggles it).
  const outside = (event: PointerEvent): void => {
    if (event.target instanceof Node && el.contains(event.target)) return;
    if (event.target instanceof Node && options.anchor.contains(event.target)) return;
    finish(false);
  };
  const gone = new MutationObserver(() => {
    if (options.host.hidden || !options.host.isConnected) finish(false);
  });
  const finish = (back: boolean): void => {
    if (open?.el !== el) return;
    open = null;
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', onResize);
    gone.disconnect();
    el.remove();
    options.anchor.setAttribute('aria-expanded', 'false');
    options.again()?.setAttribute('aria-expanded', 'false');
    if (back) (options.anchor.isConnected ? options.anchor : options.again())?.focus({ preventScroll: true });
  };
  const place = (): void => {
    const at = (options.anchor.isConnected ? options.anchor : options.again())?.getBoundingClientRect();
    if (!at) return;
    // Under the swatch, left-aligned with it, kept inside the window (layout size, not a scaled one).
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    const left = Math.max(8, Math.min(at.left, window.innerWidth - w - 8));
    const below = at.bottom + 6;
    const top = below + hgt + 8 > window.innerHeight ? Math.max(8, at.top - hgt - 6) : below;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  };
  const onResize = (): void => place();
  open = { el, close: finish };
  document.body.append(el);
  place();
  show(shown);
  options.anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('resize', onResize);
  gone.observe(options.host, { attributes: true, attributeFilter: ['hidden'] });
  requestAnimationFrame(() => {
    el.classList.add('shown');
    start.focus({ preventScroll: true });
  });
}
