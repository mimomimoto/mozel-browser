// The colour scheme of a chrome page, built from what main reports (the active space's colour, shared/scheme.ts) and
// written to the root as custom properties. Without a colour nothing is written and the stylesheet's own palettes show.

import type { SchemeChoice } from '../../shared/ipc.ts';
import { buildScheme, schemeProperties, SCHEME_PROPERTIES, type Scheme } from '../../shared/scheme.ts';
import { api } from './api.ts';

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const moreContrast = window.matchMedia('(prefers-contrast: more)');
const listeners = new Set<(scheme: Scheme | null) => void>();
let choice: SchemeChoice = api.boot?.scheme ?? { seed: null };
let current: Scheme | null = null;
let settling = 0;

function apply(): void {
  const root = document.documentElement;
  current = buildScheme(choice.seed, dark.matches ? 'dark' : 'light', moreContrast.matches);
  // Switch in one step: with transitions on, text, fills and lines would ease at their own pace, and light text would
  // briefly sit on an already light surface. Transitions stay off until the new colours are painted (two frames).
  root.classList.add('retint');
  cancelAnimationFrame(settling);
  settling = requestAnimationFrame(() => {
    settling = requestAnimationFrame(() => root.classList.remove('retint'));
  });
  for (const name of SCHEME_PROPERTIES) root.style.removeProperty(name);
  if (current) for (const [name, value] of Object.entries(schemeProperties(current))) root.style.setProperty(name, value);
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

/** Shows a colour without keeping it (while the system colour picker moves). The next scheme from main replaces it. */
export function previewScheme(seed: string): void {
  choice = { seed };
  apply();
}

/** The generated scheme in force; null while the stylesheet's own palette shows. */
export function currentScheme(): Scheme | null {
  return current;
}

/** Called whenever the scheme changes (terminals repaint with it). */
export function onSchemeChange(listener: (scheme: Scheme | null) => void): void {
  listeners.add(listener);
}
