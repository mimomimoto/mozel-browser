// The glass on the chrome page (shared/material.ts; its rules are styles/material.css;
// docs/decisions/0008-one-glass.md): that it is in force, whether the window is clear behind it,
// how much of the desktop shows through, and the grain that lies under the sidebar's parts.

import { openShare, wantsBlur, DEFAULT_MATERIAL, type MaterialSettings } from '../../shared/material.ts';
import { h } from './dom.ts';
import { IS_MAC } from './platform.ts';
import { onSchemeChange } from './scheme.ts';

const darkLook = window.matchMedia('(prefers-color-scheme: dark)');
const glassListeners = new Set<() => void>();

/** Called after the glass changes: in force or not, clear behind or not, how much shows through, the appearance. */
export function onGlassChange(listener: () => void): void {
  glassListeners.add(listener);
}
const lessGlass = window.matchMedia('(prefers-reduced-transparency: reduce)');
const moreContrast = window.matchMedia('(prefers-contrast: more)');

export class MaterialSurface {
  private readonly layers = h('div', { class: 'mat-layers', attrs: { 'aria-hidden': 'true' } }, h('div', { class: 'mat-grain' }));
  private settings: MaterialSettings = { ...DEFAULT_MATERIAL };
  private mounted = false;

  constructor() {
    for (const query of [darkLook, lessGlass, moreContrast]) query.addEventListener('change', () => this.apply());
    onSchemeChange(() => this.apply());
  }

  /** A sidebar exists: the grain goes under its parts (each of the two sidebars gets layers of its own). */
  mount(sidebar: HTMLElement): void {
    // Asked whether the layers were placed already, not whether they are in the document: both sidebars are mounted
    // before either is in the document, and the second would take the first one's layers away.
    sidebar.prepend(this.mounted ? this.layers.cloneNode(true) : this.layers);
    this.mounted = true;
    this.apply();
  }

  set(settings: MaterialSettings): void {
    this.settings = settings;
    this.apply();
  }

  /**
   * The glass is in force unless the system asks for more contrast: the chrome is then the flat
   * colour it has always been (macOS turns its own glass to plain black or white then).
   */
  get on(): boolean {
    return !moreContrast.matches;
  }

  private apply(): void {
    const root = document.documentElement;
    const on = this.on;
    if (on) root.dataset['material'] = 'glass';
    else delete root.dataset['material'];
    // In the light appearance the glass is pale and carries the ink of paper.
    root.toggleAttribute('data-mat-ink', on && !darkLook.matches);
    root.classList.toggle('blur', on && wantsBlur(IS_MAC ? 'darwin' : 'other', lessGlass.matches));
    // The setting, and how much of the desktop it lets through in this appearance (what the glass's rules use).
    root.style.setProperty('--mat-see', String(this.settings.through / 100));
    root.style.setProperty('--mat-open', String(openShare(this.settings.through, darkLook.matches)));
    for (const listener of glassListeners) listener();
  }
}
