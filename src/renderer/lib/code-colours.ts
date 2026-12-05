// The colours of code, written to the page as custom properties (--syn-…, shared/syntax-theme.ts): the review's diff
// (components/diff-colours.ts) and the code sample in Settings › Terminal read them. A change of palette, theme or main
// colour repaints them without rebuilding anything.

import type { TerminalPalette } from '../../shared/ipc.ts';
import { LAYERED_FLOOR, SYNTAX_ROLES, syntaxColours, syntaxProperty } from '../../shared/syntax-theme.ts';
import { currentScheme, onSchemeChange } from './scheme.ts';
import { onGlassChange } from './material.ts';
import { codeGrounds } from '../../shared/material.ts';
import { glassLook } from '../../shared/scheme.ts';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

let palette: TerminalPalette = 'muted';

function paint(): void {
  const root = document.documentElement;
  if (palette === 'mono') {
    // No colours to compute: each role takes a text tier of the surface the code sits on. The tier is set in the
    // stylesheet, on the surface itself: set here on the root, a tier would be the chrome's, which is white on Sunny's
    // paper.
    for (const name of SYNTAX_ROLES) root.style.removeProperty(syntaxProperty(name));
    root.dataset['code'] = 'mono';
    return;
  }
  delete root.dataset['code'];
  const dark = darkQuery.matches;
  const scheme = currentScheme();
  // A scheme made from a main colour has its own surfaces in dark mode; in light mode they are the stylesheet's.
  const grounds = scheme && !scheme.paper ? ['--g1', '--g2', '--g3'].map((token) => scheme.chrome[token]!).filter(Boolean) : undefined;
  // Where the window is clear, code sits on a sheet of glass, with the desktop behind it.
  const see = Number(root.style.getPropertyValue('--mat-see'));
  const glass =
    root.dataset['material'] === 'glass' && root.classList.contains('blur') && Number.isFinite(see) && see > 0
      ? codeGrounds(glassLook(scheme, dark ? 'dark' : 'light').surface, see * 100, dark, (dark ? scheme?.chrome['--bg-active'] : scheme?.paper?.['--bg-active']) ?? (dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(18, 53, 65, 0.1)'))
      : undefined;
  const colours = glass ? syntaxColours(palette, dark, glass, LAYERED_FLOOR) : syntaxColours(palette, dark, grounds && grounds.length === 3 ? grounds : undefined);
  for (const name of SYNTAX_ROLES) root.style.setProperty(syntaxProperty(name), colours[name]);
}

let following = false;

/** Writes the code colours for `next` and keeps them right when the appearance or the main colour changes. */
export function setCodePalette(next: TerminalPalette): void {
  palette = next;
  if (!following) {
    following = true;
    darkQuery.addEventListener('change', paint);
    onSchemeChange(paint);
    onGlassChange(paint);
  }
  paint();
}
