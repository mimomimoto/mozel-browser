// The glass Mozel is made of (docs/decisions/0008-one-glass.md): one frosted
// glass in the colour of the space, over the blur macOS draws behind the window, everywhere the
// chrome draws. What a user chooses is how much of the desktop shows through it. Its rules are in
// renderer/styles/material.css. Pure.

import { over, parseColour, toHex, type Rgba } from './colour.ts';

export interface MaterialSettings {
  /** How much of what lies behind the glass shows through it, in percent. */
  through: number;
}

export const THROUGH_MIN = 10;
/** The whole of it. */
export const THROUGH_MAX = 100;
/** One step of the control in Settings. */
export const THROUGH_STEP = 5;
/**
 * A share an older settings file may hold: so little that the glass did not look like one. A file
 * that still says so gets the default.
 */
export const FORMER_THROUGH = 18;
/** The share Mozel starts with. */
export const DEFAULT_MATERIAL: MaterialSettings = { through: 60 };

/**
 * How fast the setting takes the glass's colour away up to the share Mozel starts with, by night and by day: by night
 * the glass keeps 1 - share × 0.6 of its colour; past the default it opens faster (GLASS_TOP). Over the worst desktop
 * (a white one by night, where light words need the glass to darken it: macOS's own material lets nearly half of it
 * through; a black one by day) every word stays at 4.5 to 1 (e2e/material.spec.ts, e2e/conversation.spec.ts).
 * The whole range of the setting opens the glass, so that every step of it is seen.
 */
export const GLASS_REACH = { dark: 0.6, light: 0.65 } as const;

/**
 * How much of the desktop the glass lets through at the whole. Up to the share Mozel starts with the glass opens as
 * above; from there to the whole it opens on to this, and a deeper shade gathers under the words
 * (styles/material.css, --halo) so that every word keeps 4.5 to 1 over the worst desktop.
 */
export const GLASS_TOP = { dark: 0.85, light: 0.85 } as const;

/** How much of the desktop the glass lets through, 0 to 1, for the setting (in percent) and the appearance. */
export function openShare(through: number, dark: boolean): number {
  const reach = dark ? GLASS_REACH.dark : GLASS_REACH.light;
  const knee = DEFAULT_MATERIAL.through;
  if (through <= knee) return (through / 100) * reach;
  const atKnee = (knee / 100) * reach;
  return atKnee + ((through - knee) / (THROUGH_MAX - knee)) * ((dark ? GLASS_TOP.dark : GLASS_TOP.light) - atKnee);
}

/** Settings as read from disk or sent by a page: what is not understood becomes the default. Old keys (a kind, a light) are dropped. */
export function sanitizeMaterial(raw: unknown): MaterialSettings {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const through = typeof value['through'] === 'number' && Number.isFinite(value['through']) ? Math.round(value['through']) : DEFAULT_MATERIAL.through;
  return { through: Math.min(THROUGH_MAX, Math.max(THROUGH_MIN, through)) };
}

/**
 * Whether the window is clear, with the desktop blurred behind it (macOS vibrancy): always where
 * the system can do it, unless it asks for less transparency. Elsewhere, and then, the same glass
 * stands on its solid ground.
 */
export function wantsBlur(platform: string, reducedTransparency: boolean): boolean {
  return platform === 'darwin' && !reducedTransparency;
}

/**
 * What macOS is asked to draw behind the window where the chrome is clear (`BrowserWindow.setVibrancy`).
 *
 * Measured on macOS 26.6: a clear window with one material, over
 * blocks of white, black, red and blue, photographed. How much of the difference between white and
 * black is left behind each material, dark appearance and light:
 *
 *   under-window, sidebar   17 %   10 %
 *   menu                    27 %   22 %
 *   popover                 36 %   35 %
 *   fullscreen-ui           46 %   47 %
 *   hud                     56 %   47 %
 *   window, content, sheet, under-page: nothing
 *
 * `fullscreen-ui` is clear in both appearances and gives the grounds below. `hud` would let more of
 * a bright desktop through in the dark appearance; it is not used (docs/decisions/0008-one-glass.md).
 */
export const BEHIND_WINDOW = 'fullscreen-ui';

/**
 * What stands behind the glass with that material, as photographed: over a black desktop and over a
 * white one. The darkest and the lightest ground a word can meet (the contrast tests lay the glass
 * over them: e2e/material.spec.ts).
 */
export const BEHIND_GROUNDS = { dark: ['#191a1a', '#8f9090'], light: ['#ebecec', '#737373'] } as const;

/**
 * The one flat layer over the glass (styles/material.css, --mat-metal), as numbers: the shade by night (and how much more
 * past the share Mozel starts with) and the white veil by day past the default. The ground is the plain glass, and the
 * setting is its alpha. The stylesheet holds the same numbers
 * (tests/material.test.ts reads them there).
 */
export const GLASS_SHADE = { wash: 0.2, washOpen: 0.03, veil: 0.14 } as const;

/**
 * What a word on the glass stands on, over one thing behind the window: the glass (`glass`, with `alpha` of it there)
 * over it, under the shade by night or the veil by day. Flat: it is the same everywhere on the sheet. What a terminal
 * fits its colours to (lib/term-look.ts): words that need no shade of their own (xterm keeps them at its minimum
 * contrast against this) and no glow.
 */
export function glassGround(glass: Rgba, alpha: number, behind: Rgba, through: number, dark: boolean): Rgba {
  const sheet = over([glass[0], glass[1], glass[2], alpha], behind);
  if (dark) {
    const lift = Math.min(1, Math.max(0, (openShare(through, true) - 0.36) / 0.24));
    return over([0, 0, 0, GLASS_SHADE.wash + lift * GLASS_SHADE.washOpen], sheet);
  }
  const halo = Math.min(1, Math.max(0, (through / 100 - 0.6) / 0.4));
  return over([255, 255, 255, halo * GLASS_SHADE.veil], sheet);
}

/** How much of the glass the editor's sheet lays over a pane's own (styles/material.css, --mat-code). */
export const CODE_SHEET = 0.78;

/**
 * The grounds code's colours meet in the editor while the window is clear (styles/material.css, .editor): the glass of
 * the space's colour where it is densest (`surface`, shared/scheme.ts glassLook) with what the setting opens of it let
 * through, over the darkest and the lightest thing macOS draws behind the window; the editor's sheet over that; the
 * text's well over the sheet, and the line the cursor is on over the well (--mat-well, --mat-well-hover, which thin by
 * night as the glass opens); and for the names the tree colours for git, the sheet itself and a chosen row under the
 * `selection` fill (--bg-active). What the colours of code are fitted to (components/editor-theme.ts), as the
 * terminal's are to its own ground (lib/term-look.ts). e2e/editor.spec.ts reads the words on it.
 */
export function codeGrounds(surface: string, through: number, dark: boolean, selection: string): string[] {
  const open = openShare(through, dark);
  const lift = dark ? Math.min(1, Math.max(0, (open - 0.36) / 0.24)) : 0;
  const [well, line] = dark ? [0.065 - lift * 0.02, 0.1 - lift * 0.03] : [0.46, 0.64];
  const solid = parseColour(surface);
  const glassOf = (alpha: number): Rgba => [solid[0], solid[1], solid[2], alpha];
  const white = (alpha: number): Rgba => [255, 255, 255, alpha];
  return BEHIND_GROUNDS[dark ? 'dark' : 'light'].flatMap((behind) => {
    const sheet = over(glassOf(CODE_SHEET), over(glassOf(1 - open), parseColour(behind)));
    const ground = over(white(well), sheet);
    return [toHex(ground), toHex(over(white(line), ground)), toHex(sheet), toHex(over(parseColour(selection), sheet))];
  });
}
