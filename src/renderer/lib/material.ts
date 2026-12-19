// The glass on the chrome page (shared/material.ts, styles/material.css): whether it is on, whether the window is
// clear behind it, how much of the desktop shows through, and the grain under the sidebars' parts.

import { openShare, wantsBlur, DEFAULT_MATERIAL, type MaterialSettings } from '../../shared/material.ts';
import { h } from './dom.ts';
import { IS_MAC } from './platform.ts';
import { onSchemeChange } from './scheme.ts';

const darkLook = window.matchMedia('(prefers-color-scheme: dark)');
const glassListeners = new Set<() => void>();

/** Called after the glass changes (on, clear, how much shows through, appearance). */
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

  /** Puts the grain layers under a sidebar's parts (each sidebar gets its own). */
  mount(sidebar: HTMLElement): void {
    // Tracks whether the layers were placed, not whether they are in the document: both sidebars are mounted before either
    // is attached, and the second would otherwise take the first one's layers.
    sidebar.prepend(this.mounted ? this.layers.cloneNode(true) : this.layers);
    this.mounted = true;
    this.apply();
  }

  set(settings: MaterialSettings): void {
    this.settings = settings;
    this.apply();
  }

  /** The glass is on unless the system asks for more contrast; the chrome is then flat, as macOS's own glass turns plain. */
  get on(): boolean {
    return !moreContrast.matches;
  }

  private apply(): void {
    const root = document.documentElement;
    const on = this.on;
    if (on) root.dataset['material'] = 'glass';
    else delete root.dataset['material'];
    // In the light appearance the glass is pale and uses paper's ink.
    root.toggleAttribute('data-mat-ink', on && !darkLook.matches);
    root.classList.toggle('blur', on && wantsBlur(IS_MAC ? 'darwin' : 'other', lessGlass.matches));
    // The setting, and how much of the desktop it lets through in this appearance.
    root.style.setProperty('--mat-see', String(this.settings.through / 100));
    root.style.setProperty('--mat-open', String(openShare(this.settings.through, darkLook.matches)));
    for (const listener of glassListeners) listener();
  }
}
