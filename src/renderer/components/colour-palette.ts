// The colour palette: a row of colours for a chrome with white text, a row of pale ones for a chrome with ink, and any
// colour from the system's picker. A swatch is the picked colour; the strip under the rows previews the result of the
// current one (shared/scheme.ts): its sidebar with the three text tiers and the accent, and how they read.
// Used in Settings › Appearance and per space.

import { contrast, hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { buildScheme, glassLook, SCHEME_PRESETS, type ColourLook, type Scheme } from '../../shared/scheme.ts';
import { h, icon } from '../lib/dom.ts';
import { previewScheme } from '../lib/scheme.ts';

export interface ColourPaletteOptions {
  /** The current main colour ('#rrggbb'), or null when none is set. */
  value: string | null;
  /** The label for no colour of its own: "Default" for the app, "Same as app" for a space. */
  noneLabel: string;
  /** The colour that no colour falls back to (the app's, for a space); null: the built-in palettes. */
  noneSeed: string | null;
  onPick: (seed: string | null) => void;
}

const dark = window.matchMedia('(prefers-color-scheme: dark)');
/** The swatch colours for the built-in palettes: the light mode's sand, the dark mode's teal. */
const BUILT_IN_SEED = { dark: '#2e6e84', light: '#f2c79b' };
/** Their sidebar, text tiers and accent (styles/tokens.css), for the strip when no colour is set. */
const BUILT_IN_LOOK = {
  dark: { surface: '#002431', fg: '#f5e9d5', muted: '#cbbba5', faint: '#ae9d87', accent: '#7fc8c8' },
  light: { surface: '#f5d2ab', fg: '#123541', muted: '#2f4d59', faint: '#375561', accent: '#0a576b' },
};

/**
 * There are two built-in palettes (Midnight for dark, Sunny for light), and their swatch shows both, halved: in only
 * the current appearance's colour it would look like the Cerulean preset beside it in dark mode.
 */
function defaultSwatch(el: HTMLButtonElement): HTMLButtonElement {
  el.style.setProperty('--sw-night', BUILT_IN_SEED.dark);
  el.style.setProperty('--sw-day', BUILT_IN_SEED.light);
  return el;
}

function swatch(colour: string, name: string, selected: boolean, onPick: () => void, extra = ''): HTMLButtonElement {
  const el = h('button', { class: `colour-swatch${selected ? ' selected' : ''}${extra}`, title: name, attrs: { role: 'radio', 'aria-checked': String(selected), 'aria-label': name }, on: { click: onPick } }, selected ? icon('check', 14) : null);
  el.style.setProperty('--sw', colour);
  // The check mark is white or ink, whichever stands out on the colour (a mark, not text: 3:1).
  el.style.setProperty('--sw-mark', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
  return el;
}

/**
 * A colour's chrome in miniature: its sidebar, the three text tiers on it, its accent. Where the window is glass (it
 * always is, unless the system asks for more contrast) that is the glass the colour gives where it is densest;
 * otherwise the flat colour.
 */
function sample(seed: string | null): HTMLElement {
  const mode = dark.matches ? 'dark' : 'light';
  const scheme: Scheme | null = buildScheme(seed, mode);
  const look: ColourLook =
    document.documentElement.dataset['material'] === 'glass'
      ? glassLook(scheme, mode)
      : scheme
        ? { surface: scheme.chrome['--g1']!, fg: scheme.chrome['--fg']!, muted: scheme.chrome['--fg-muted']!, faint: scheme.chrome['--fg-faint']!, accent: scheme.chrome['--accent']! }
        : BUILT_IN_LOOK[mode];
  const ratio = (text: string): string => `${contrast(parseColour(text), parseColour(look.surface)).toFixed(1)} : 1`;
  const tier = (label: string, colour: string): HTMLElement => {
    const el = h('span', { class: 'tier' }, h('b', {}, label), h('span', { class: 'ratio' }, ratio(colour)));
    el.style.color = colour;
    return el;
  };
  const el = h('div', { class: 'colour-sample', attrs: { role: 'group', 'aria-label': 'What this colour gives: text, secondary text and hints on its sidebar, with their contrast' } }, tier('Text', look.fg), tier('Secondary', look.muted), tier('Hint', look.faint), h('i', { class: 'accent', title: 'Accent' }));
  el.style.background = look.surface;
  el.style.setProperty('--sample-accent', look.accent);
  return el;
}

export function colourPalette(options: ColourPaletteOptions): HTMLElement {
  const value = hexColour(options.value);
  const known = SCHEME_PRESETS.some((preset) => preset.seed === value);
  const vivid = SCHEME_PRESETS.filter((preset) => buildScheme(preset.seed, 'light')!.ink === 'light');
  const pale = SCHEME_PRESETS.filter((preset) => buildScheme(preset.seed, 'light')!.ink === 'dark');
  const own = value !== null && !known;
  const BUILT_IN = dark.matches ? BUILT_IN_SEED.dark : BUILT_IN_SEED.light;

  // Any colour: the system's picker. Moving in it previews; closing it keeps the colour.
  const input = h('input', { type: 'color', attrs: { 'aria-label': 'Any colour', tabindex: '-1' } });
  input.value = value ?? options.noneSeed ?? BUILT_IN;
  input.addEventListener('input', () => previewScheme(input.value));
  input.addEventListener('change', () => options.onPick(input.value));
  const custom = swatch(own ? value : BUILT_IN, own ? `Your colour ${value}` : 'Any colour…', own, () => input.click(), own ? ' custom' : ' custom wheel');
  custom.appendChild(input);

  const row = (label: string, swatches: HTMLElement[]): HTMLElement => h('div', { class: 'colour-row' }, h('span', { class: 'colour-row-label' }, label), h('div', { class: 'colour-swatches' }, swatches));
  const el = h(
    'div',
    { class: 'colour-palette', attrs: { role: 'radiogroup', 'aria-label': 'Main colour' } },
    row('Colour', [
      defaultSwatch(swatch(options.noneSeed ?? BUILT_IN, options.noneLabel, value === null, () => options.onPick(null), ' none')),
      ...vivid.map((preset) => swatch(preset.seed, preset.name, preset.seed === value, () => options.onPick(preset.seed))),
    ]),
    row('Pale', [...pale.map((preset) => swatch(preset.seed, preset.name, preset.seed === value, () => options.onPick(preset.seed))), custom]),
    h('div', { class: 'colour-row' }, h('span', { class: 'colour-row-label' }, 'Gives'), sample(value ?? options.noneSeed)),
  );
  // One Tab stop (the current colour); the arrow keys move between swatches, Enter or Space picks one. Moving does not
  // pick: a pick recolours the whole window.
  const swatches = [...el.querySelectorAll<HTMLButtonElement>('.colour-swatch')];
  for (const s of swatches) s.tabIndex = s.classList.contains('selected') ? 0 : -1;
  el.addEventListener('keydown', (event) => {
    const at = swatches.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const to = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? swatches.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    swatches[(to + swatches.length) % swatches.length]!.focus();
  });
  return el;
}

/**
 * A pick redraws the palette (its owner renders again): focus returns to the picked swatch. Pass what
 * `paletteHasFocus` returned before the redraw.
 */
export function refocusPalette(container: ParentNode, hadFocus: boolean): void {
  if (hadFocus) container.querySelector<HTMLElement>('.colour-palette .colour-swatch.selected')?.focus();
}

export function paletteHasFocus(): boolean {
  return document.activeElement instanceof HTMLElement && document.activeElement.closest('.colour-palette') !== null;
}
