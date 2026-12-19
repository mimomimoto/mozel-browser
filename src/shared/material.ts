// Mozel's glass: one frosted layer in the space's colour over the blur macOS draws behind the window, wherever the
// chrome draws. The user chooses how much of the desktop shows through. The rules are in renderer/styles/material.css.
// Pure.

import { over, parseColour, toHex, type Rgba } from './colour.ts';

export interface MaterialSettings {
  /** How much of what lies behind the glass shows through it, in percent. */
  through: number;
}

export const THROUGH_MIN = 10;
export const THROUGH_MAX = 100;
/** One step of the Settings control. */
export const THROUGH_STEP = 5;
/** A value older settings files may hold, too low to look like glass. A file with this value gets the default. */
export const FORMER_THROUGH = 18;
/** The default share. */
export const DEFAULT_MATERIAL: MaterialSettings = { through: 60 };

/**
 * How fast the setting removes the glass's colour up to the default share, in dark and light. In dark the glass keeps
 * 1 - share × 0.6 of its colour; past the default it opens faster (GLASS_TOP). Over the worst desktop (white in dark,
 * where light text needs the glass to darken it and macOS's own material lets nearly half through; black in light)
 * every word stays at 4.5:1 (measured end to end). The whole range of the setting changes the glass, so every step shows.
 */
export const GLASS_REACH = { dark: 0.6, light: 0.65 } as const;

/**
 * How much of the desktop the glass lets through at 100 %. Past the default share the glass opens towards this, and a
 * deeper shade gathers under the text (styles/material.css, --halo) so every word keeps 4.5:1 over the worst desktop.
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

/** Settings read from disk or sent by a page: anything not understood becomes the default; unknown keys are dropped. */
export function sanitizeMaterial(raw: unknown): MaterialSettings {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const through = typeof value['through'] === 'number' && Number.isFinite(value['through']) ? Math.round(value['through']) : DEFAULT_MATERIAL.through;
  return { through: Math.min(THROUGH_MAX, Math.max(THROUGH_MIN, through)) };
}

/**
 * Whether the window is clear with the desktop blurred behind it (macOS vibrancy): on macOS unless the system asks for
 * reduced transparency. Otherwise the same glass stands on its solid ground.
 */
export function wantsBlur(platform: string, reducedTransparency: boolean): boolean {
  return platform === 'darwin' && !reducedTransparency;
}

/**
 * What macOS draws behind the window where the chrome is clear (`BrowserWindow.setVibrancy`).
 *
 * Measured on macOS 26.6 with a clear window over white, black, red and blue blocks: how much of the white/black
 * difference each material leaves, dark and light appearance:
 *
 *   under-window, sidebar   17 %   10 %
 *   menu                    27 %   22 %
 *   popover                 36 %   35 %
 *   fullscreen-ui           46 %   47 %
 *   hud                     56 %   47 %
 *   window, content, sheet, under-page: nothing
 *
 * `fullscreen-ui` is clear in both appearances and gives the grounds below. `hud` lets more of a bright desktop
 * through in the dark appearance, so it is not used.
 */
export const BEHIND_WINDOW = 'fullscreen-ui';

/**
 * What shows behind the glass with that material over a black and a white desktop, as photographed: the darkest and
 * lightest ground text can meet. The contrast measurements lay the glass over them.
 */
export const BEHIND_GROUNDS = { dark: ['#191a1a', '#8f9090'], light: ['#ebecec', '#737373'] } as const;

/**
 * The one flat layer over the glass (styles/material.css, --mat-metal): the dark shade (and its increase past the
 * default share) and the light veil past the default. The stylesheet holds the same numbers (tests/material.test.ts
 * reads them there).
 */
export const GLASS_SHADE = { wash: 0.2, washOpen: 0.03, veil: 0.14 } as const;

/**
 * The colour text on the glass stands on over one backdrop: the glass (`glass` at `alpha`) over it, under the shade in
 * dark or the veil in light. Flat, the same everywhere on the sheet. The terminal fits its colours to it
 * (lib/term-look.ts; xterm keeps its minimum contrast against this).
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

/** The opacity of the editor's sheet over a pane's glass (styles/material.css, --mat-code). */
export const CODE_SHEET = 0.78;

/**
 * The grounds code colours meet in the editor while the window is clear (styles/material.css, .editor): the space's
 * glass at its densest (`surface`, shared/scheme.ts glassLook) opened by the setting, over the darkest and lightest
 * backdrop macOS draws; the editor's sheet over that; the text well and the cursor line over the sheet (--mat-well,
 * --mat-well-hover, which thin in dark as the glass opens); and, for git-coloured names in the tree, the sheet and a
 * selected row under the `selection` fill (--bg-active). components/editor-theme.ts fits code colours to these.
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
