// Writes the code colours to the page as custom properties (--syn-…, shared/syntax-theme.ts), read by the review's
// diff and the code sample in Settings › Terminal. A change of palette, theme or main colour repaints without a rebuild.

import type { TermPalette } from '../../shared/term-theme.ts';
import { LAYERED_FLOOR, SYNTAX_ROLES, syntaxColours, syntaxProperty } from '../../shared/syntax-theme.ts';
import { currentScheme, onSchemeChange } from './scheme.ts';
import { onGlassChange } from './material.ts';
import { codeGrounds } from '../../shared/material.ts';
import { glassLook } from '../../shared/scheme.ts';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

let palette: TermPalette = 'muted';

function paint(): void {
  const root = document.documentElement;
  if (palette === 'mono') {
    // Mono: each role takes a text tier of the surface the code sits on, set in the stylesheet on that surface. Set on the
    // root it would be the chrome's tier, which is wrong on paper surfaces.
    for (const name of SYNTAX_ROLES) root.style.removeProperty(syntaxProperty(name));
    root.dataset['code'] = 'mono';
    return;
  }
  delete root.dataset['code'];
  const dark = darkQuery.matches;
  const scheme = currentScheme();
  const grounds = scheme ? ['--g1', '--g2', '--g3'].map((token) => (scheme.paper ?? scheme.chrome)[token]!) : undefined;
  // In a clear window, code sits on glass with the desktop behind it.
  const see = Number(root.style.getPropertyValue('--mat-see'));
  const glass =
    root.dataset['material'] === 'glass' && root.classList.contains('blur') && Number.isFinite(see) && see > 0
      ? codeGrounds(glassLook(scheme, dark ? 'dark' : 'light').surface, see * 100, dark, (dark ? scheme?.chrome['--bg-active'] : scheme?.paper?.['--bg-active']) ?? (dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(18, 53, 65, 0.1)'))
      : undefined;
  const colours = glass ? syntaxColours(palette, dark, glass, LAYERED_FLOOR) : syntaxColours(palette, dark, grounds);
  for (const name of SYNTAX_ROLES) root.style.setProperty(syntaxProperty(name), colours[name]);
}

let following = false;

/** Writes the code colours for `next` and repaints them when the appearance or the main colour changes. */
export function setCodePalette(next: TermPalette): void {
  palette = next;
  if (!following) {
    following = true;
    darkQuery.addEventListener('change', paint);
    onSchemeChange(paint);
    onGlassChange(paint);
  }
  paint();
}
