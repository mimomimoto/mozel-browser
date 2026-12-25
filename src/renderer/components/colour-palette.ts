// The choice of a colour: one row of discs, a theme each (shared/scheme.ts), and at its end a colour of the user's own.
// A disc is the theme's accent, as a moon, over its night. The name under the row is the chosen one's, or that of the
// disc the pointer or the keyboard is on. In Settings › Appearance it colours the whole of Mozel, from a space's menu that
// space alone.

import { hexColour } from '../../shared/colour.ts';
import { COLOUR_THEMES, themeFace, themeFor, type ColourTheme } from '../../shared/scheme.ts';
import { h, icon } from '../lib/dom.ts';
import { previewScheme } from '../lib/scheme.ts';

interface ColourPaletteOptions {
  /** The colour in force ('#rrggbb'); null: Shore, the app's own. */
  value: string | null;
  onPick: (seed: string | null) => void;
}

/** A theme's disc, without a name or a press of its own (the first start draws them too). */
export function themeDisc(theme: ColourTheme | null): HTMLElement {
  const face = themeFace(theme);
  const el = h('span', { class: 'theme-disc', attrs: { 'aria-hidden': 'true' } });
  el.style.setProperty('--disc-moon', face.accent);
  el.style.setProperty('--disc-night', face.night);
  return el;
}

/** The app's own colours under their name, then every theme of the palette. */
export const THEME_CHOICES: ReadonlyArray<{ seed: string | null; name: string; theme: ColourTheme | null }> = [{ seed: null, name: 'Shore', theme: null }, ...COLOUR_THEMES.map((theme) => ({ seed: theme.seed, name: theme.name, theme }))];

export function colourPalette(options: ColourPaletteOptions): HTMLElement {
  const value = hexColour(options.value);
  const own = value !== null && !COLOUR_THEMES.some((theme) => theme.seed === value);
  const pick = (name: string, disc: HTMLElement, selected: boolean, press: () => void): HTMLButtonElement =>
    h('button', { class: `theme-pick${selected ? ' selected' : ''}`, type: 'button', title: name, dataset: { name }, attrs: { role: 'radio', 'aria-checked': String(selected), 'aria-label': name }, on: { click: press } }, disc);

  // Any colour, from the system picker. Moving in it shows the colour; closing it keeps it.
  const input = h('input', { type: 'color', attrs: { 'aria-label': 'Your own colour', tabindex: '-1' } });
  input.value = value ?? COLOUR_THEMES[0]!.seed;
  input.addEventListener('input', () => previewScheme(input.value));
  input.addEventListener('change', () => options.onPick(input.value));
  const custom = pick('Your own…', own ? themeDisc(themeFor(value)) : h('span', { class: 'theme-disc any', attrs: { 'aria-hidden': 'true' } }, icon('plus', 11)), own, () => input.click());
  custom.appendChild(input);

  const picks = [...THEME_CHOICES.map((one) => pick(one.name, themeDisc(one.theme), one.seed === value, () => options.onPick(one.seed))), custom];
  const chosen = picks.find((one) => one.classList.contains('selected'));
  const name = h('span', { class: 'theme-name', attrs: { 'aria-hidden': 'true' } });
  const say = (of: HTMLElement | undefined): void => {
    name.textContent = of?.dataset['name'] ?? '';
    name.classList.toggle('asked', of !== undefined && of !== chosen);
  };
  say(chosen);
  const row = h('div', { class: 'theme-picks', attrs: { role: 'radiogroup', 'aria-label': 'Colour' } }, ...picks);
  row.addEventListener('pointerover', (event) => say((event.target as Element).closest<HTMLElement>('.theme-pick') ?? chosen));
  row.addEventListener('pointerleave', () => say(chosen));
  row.addEventListener('focusin', (event) => say((event.target as Element).closest<HTMLElement>('.theme-pick') ?? chosen));
  row.addEventListener('focusout', () => say(chosen));
  // One Tab stop (the colour in force); the arrow keys move between discs, Enter or Space picks. Moving does not pick: a
  // pick recolours the whole window.
  for (const one of picks) one.tabIndex = one === chosen ? 0 : -1;
  row.addEventListener('keydown', (event) => {
    const at = picks.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const to = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? picks.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    picks[(to + picks.length) % picks.length]!.focus();
  });
  return h('div', { class: 'colour-palette' }, row, name);
}

/**
 * A pick redraws the palette (its owner renders again), so focus returns to the picked disc. Pass what
 * `paletteHasFocus` returned before the redraw.
 */
export function refocusPalette(container: ParentNode, hadFocus: boolean): void {
  if (hadFocus) container.querySelector<HTMLElement>('.colour-palette .theme-pick.selected')?.focus();
}

export function paletteHasFocus(): boolean {
  return document.activeElement instanceof HTMLElement && document.activeElement.closest('.colour-palette') !== null;
}
