// A terminal's background, text colours, and how much of the desktop shows through (Settings › Terminal and Editor).
// Computed in one place for the terminals and for the preview in Settings.
//
// A terminal is part of the window's glass (docs/decisions/0008-one-glass.md):
//
// - Colour: it uses the sidebar's ground and ink, in the space's colours. The palette's colours are fitted to that
//   ground as to any other (shared/term-theme.ts keeps 4.5 : 1).
// - Show-through: where the window is clear it lets as much of the desktop through as the sidebar does
//   (shared/material.ts, openShare); where it is not, nothing. The palette is then fitted to the worst ground the text
//   can meet: the terminal's own over the lightest (or, for dark text, the darkest) thing macOS draws behind the window
//   (shared/material.ts).

import type { ITheme } from '@xterm/xterm';
import type { TerminalSettings } from '../../shared/ipc.ts';
import { luminance, parseColour, toHex, withAlpha } from '../../shared/colour.ts';
import { BEHIND_GROUNDS, glassGround, openShare } from '../../shared/material.ts';
import { terminalTheme } from '../../shared/term-theme.ts';
import { currentScheme } from './scheme.ts';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

interface Base {
  background: string;
  foreground: string;
}

export interface TerminalLook {
  /** The colours for xterm.js. Its background is clear when the pane's own background shows through. */
  theme: ITheme;
  /** The background of the pane behind xterm.js, with its alpha. */
  pane: string;
  /** The ground as a solid colour, and its opacity (1: nothing shows through). */
  ground: string;
  alpha: number;
}

/**
 * The base a generated colour scheme gives the terminal: in dark mode its deepest surface and
 * its text; in light mode the paper stays white and the text takes the scheme's ink. Undefined
 * while the stylesheet's own palette shows.
 */
function schemeBase(): Base | undefined {
  const scheme = currentScheme();
  if (!scheme) return undefined;
  return scheme.paper ? { background: '#ffffff', foreground: scheme.paper['--fg']! } : { background: scheme.chrome['--g0']!, foreground: scheme.chrome['--fg']! };
}

let probe: HTMLElement | null = null;
let canvas: CanvasRenderingContext2D | null = null;

/** A computed colour as #rrggbb, in whatever form the browser gives it (`rgb()`, `color(srgb …)`, `oklch(…)`). Null when it is not solid. */
function solid(colour: string): string | null {
  canvas ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!canvas) return null;
  canvas.canvas.width = 1;
  canvas.canvas.height = 1;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = colour;
  canvas.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
  return a === 255 ? toHex([r, g, b, 1]) : null;
}

/**
 * The sidebar's ground and ink as the page draws them now. Read from a zero-size element inside the sidebar that takes
 * the sidebar's own tokens: a material gives them different values there (styles/material.css), and only the browser
 * knows the result.
 */
function sidebarBase(): Base | undefined {
  // A terminal in a window of its own has no sidebar: that page marks the element that carries the same tokens.
  const side = document.querySelector<HTMLElement>('.sidebar') ?? document.querySelector<HTMLElement>('[data-term-ground]');
  if (!side) return undefined;
  if (!probe || probe.parentElement !== side) {
    probe = document.createElement('i');
    probe.className = 'term-look-probe';
    probe.setAttribute('aria-hidden', 'true');
    for (const [name, value] of Object.entries({ position: 'absolute', width: '0', height: '0', visibility: 'hidden', 'pointer-events': 'none', transition: 'none', 'background-color': 'var(--bg-sidebar)', color: 'var(--fg)' })) probe.style.setProperty(name, value);
    side.appendChild(probe);
  }
  const style = getComputedStyle(probe);
  const background = solid(style.backgroundColor);
  const foreground = solid(style.color);
  return background && foreground ? { background, foreground } : undefined;
}

/** The glass's opacity where the window is clear, as set in Settings › Appearance › Glass. */
function sidebarAlpha(): number {
  const root = document.documentElement;
  if (!root.classList.contains('blur')) return 1;
  // Computed from the current setting and appearance, not read from the page's --mat-open, which an appearance change
  // may not have reached yet.
  return 1 - openShare(through(), window.matchMedia('(prefers-color-scheme: dark)').matches);
}

/** The setting (Settings › Appearance › Glass), in percent. */
function through(): number {
  const see = Number(document.documentElement.style.getPropertyValue('--mat-see'));
  return (Number.isFinite(see) ? see : 0) * 100;
}

export function terminalLook(settings: TerminalSettings): TerminalLook {
  // The terminal is the same glass as the window (docs/decisions/0008-one-glass.md): it uses the sidebar's ground and
  // ink, in the space's colours, and lets as much of the desktop through.
  const base = sidebarBase() ?? schemeBase();
  // Light text on a dark ground or the reverse: decided by the ground itself (a chrome in a custom colour can be dark
  // in the light appearance too), else by the appearance.
  const dark = base ? luminance(parseColour(base.background)) < luminance(parseColour(base.foreground)) : darkQuery.matches;
  const alpha = sidebarAlpha();
  let fit = base;
  if (base && alpha < 1) {
    // Over the lightest (or darkest) thing behind the window, the glass under the shade (dark) or the veil (light)
    // (shared/material.ts, glassGround). Without the shade the worst ground overall was a middle grey, xterm darkened
    // every colour to meet its minimum against it, and the shade under text gave dark text a white glow.
    const grounds = BEHIND_GROUNDS[darkQuery.matches ? 'dark' : 'light'].map((behind) => glassGround(parseColour(base.background), alpha, parseColour(behind), through(), darkQuery.matches));
    const worst = grounds.reduce((a, b) => ((dark ? luminance(a) > luminance(b) : luminance(a) < luminance(b)) ? a : b));
    fit = { background: toHex(worst), foreground: base.foreground };
  }
  // Terminal output is content and keeps its colours: the tables live in shared/term-theme.ts.
  const palette: ITheme = terminalTheme(settings.palette, dark, fit);
  const ground = base?.background ?? (dark ? '#001b25' : '#ffffff');
  // xterm paints its own background; it is clear where the pane's (with its alpha) should show. Even when clear it
  // carries the colour of the worst ground the text can meet: xterm holds every colour a program prints (including 256
  // colours and true colours, which the palette cannot reach) at its minimum contrast against that colour, not against
  // black (components/terminal.ts, minimumContrastRatio).
  const clear = fit ? parseColour(fit.background) : ([0, 0, 0, 1] as const);
  const theme = alpha < 1 ? { ...palette, background: `rgba(${clear[0]}, ${clear[1]}, ${clear[2]}, 0)` } : base ? { ...palette, background: base.background } : palette;
  return { theme, pane: withAlpha(parseColour(ground), alpha), ground, alpha };
}
