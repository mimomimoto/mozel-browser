// The colour scheme of a chrome page: built from what main says it is made of (the active
// space's main colour or the Appearance one, shared/scheme.ts) and written to the root element
// as custom properties. Without a main colour nothing is written and the stylesheet's own
// palettes (Midnight, Sunny) show. Used by the chrome page, the palette overlay and little windows.

import type { SchemeChoice } from '../../shared/ipc.ts';
import { buildScheme, builtinAttention, builtinDestroy, schemeProperties, SCHEME_PROPERTIES, type Scheme } from '../../shared/scheme.ts';
import { api } from './api.ts';

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const moreContrast = window.matchMedia('(prefers-contrast: more)');
const listeners = new Set<(scheme: Scheme | null) => void>();
let choice: SchemeChoice = api.boot?.scheme ?? { seed: null, accent: 'mono', attention: 'auto', destroy: 'auto' };
let current: Scheme | null = null;
let settling = 0;

function apply(): void {
  const root = document.documentElement;
  const mode = dark.matches ? 'dark' : 'light';
  current = buildScheme(choice.seed, mode, choice.accent, moreContrast.matches, choice.attention, choice.destroy);
  // One step, not a wave: with transitions on, text, fills and lines would each ease to the new
  // scheme at their own pace, and for a moment light text would sit on a surface that is
  // already light. Transitions are off until the new colours have been painted (two frames).
  root.classList.add('retint');
  cancelAnimationFrame(settling);
  settling = requestAnimationFrame(() => {
    settling = requestAnimationFrame(() => root.classList.remove('retint'));
  });
  for (const name of SCHEME_PROPERTIES) root.style.removeProperty(name);
  // A scheme made from a main colour, or the stylesheet's own palettes with only the mark of what waits recoloured.
  const builtin = { ...(builtinAttention(choice.attention, mode, choice.accent) ?? {}), ...(builtinDestroy(choice.destroy, mode) ?? {}) };
  for (const [name, value] of Object.entries(current ? schemeProperties(current) : builtin)) root.style.setProperty(name, value);
  root.dataset['accent'] = choice.accent;
  for (const listener of listeners) listener(current);
}

/** Applies the scheme now (before the first paint when called at module start) and keeps following it. */
export function followScheme(): void {
  apply();
  api.on('scheme:changed', (next) => {
    choice = next;
    apply();
  });
  dark.addEventListener('change', apply);
  moreContrast.addEventListener('change', apply);
}

/**
 * Shows a colour without keeping it (the system's colour picker while it is being moved in).
 * The next word from main about the scheme, or a pick, replaces it.
 */
export function previewScheme(seed: string): void {
  choice = { ...choice, seed };
  apply();
}

/** The generated scheme in force; null while the stylesheet's own palette shows. */
export function currentScheme(): Scheme | null {
  return current;
}

/** What the scheme is made from right now. */
export function currentChoice(): SchemeChoice {
  return choice;
}

/** Called whenever the scheme changes (terminals repaint with it). */
export function onSchemeChange(listener: (scheme: Scheme | null) => void): void {
  listeners.add(listener);
}
