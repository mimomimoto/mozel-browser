// A bot's face in a colour the user chose beyond the four team hues: the ink of its letters, whether
// it needs a hairline to stand out from the glass, and the colours the Custom chooser offers. Pure; used by the renderer
// and the tests.

import { contrast, fromLch, hexColour, parseColour, toHex, type Rgba } from './colour.ts';

/** The two inks a face's letters may take: white, or a near-black that is softer than black where it is enough. */
const LIGHT_INK = '#ffffff';
const DARK_INK = '#14181c';

/**
 * The ink of a face's letters on `colour`: whichever of white and the dark ink stands out more, at 4.5 : 1 at least (where
 * the dark ink falls short, black, which with white always reaches 4.58 : 1 on any colour).
 */
export function faceInk(colour: string): { ink: string; ratio: number } {
  const ground = parseColour(colour);
  const light = contrast(parseColour(LIGHT_INK), ground);
  const dark = contrast(parseColour(DARK_INK), ground);
  if (Math.max(light, dark) >= 4.5) return light >= dark ? { ink: LIGHT_INK, ratio: light } : { ink: DARK_INK, ratio: dark };
  const black = contrast(parseColour('#000000'), ground);
  return light >= black ? { ink: LIGHT_INK, ratio: light } : { ink: '#000000', ratio: black };
}

/**
 * The glass a face stands on, where it is densest, by night and by day (the sidebar's ground as measured: the
 * stage's glass at the default share over a grey window). A face whose colour comes within `NEAR` of it gets a hairline.
 */
export const FACE_GROUNDS: Readonly<Record<'night' | 'day', Rgba>> = { night: [28, 46, 52, 1], day: [214, 199, 180, 1] };
export const NEAR = 1.6;

/** The appearances in which `colour` is too close to the glass to be told from it without a hairline. */
export function nearGround(colour: string): Array<'night' | 'day'> {
  const rgb = parseColour(colour);
  return (['night', 'day'] as const).filter((look) => contrast(rgb, FACE_GROUNDS[look]) < NEAR);
}

/** What a custom face is drawn with: its colour, its letters' ink and where it needs a hairline. */
export function customFace(colour: string): { colour: string; ink: string; ratio: number; near: Array<'night' | 'day'> } {
  const { ink, ratio } = faceInk(colour);
  return { colour, ink, ratio, near: nearGround(colour) };
}

/** A colour typed by hand ("#3a7", "3A77CC", "#3a77cc") as '#rrggbb', or null when it is not one. */
export function typedHex(value: string): string | null {
  const v = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v)) return `#${[...v].map((ch) => ch + ch).join('')}`.toLowerCase();
  return hexColour(`#${v}`);
}

/** A colour of the chooser: its '#rrggbb' and its name, as a screen reader and the tooltip say it. */
export interface ChooserColour {
  hex: string;
  name: string;
}

/** Twelve hues around the circle, by their OKLCH angle, and four tones of each (lightness, chroma), lightest first. */
const HUES: ReadonlyArray<[string, number]> = [
  ['Red', 25],
  ['Orange', 55],
  ['Amber', 80],
  ['Yellow', 105],
  ['Lime', 130],
  ['Green', 150],
  ['Teal', 180],
  ['Cyan', 210],
  ['Blue', 250],
  ['Indigo', 275],
  ['Violet', 305],
  ['Pink', 345],
];
const TONES: ReadonlyArray<[string, number, number]> = [
  ['pale', 0.89, 0.06],
  ['light', 0.77, 0.12],
  ['bright', 0.64, 0.16],
  ['deep', 0.47, 0.13],
];
/** The greys of the last row, lightest first. */
const GREYS: readonly number[] = [0.98, 0.91, 0.84, 0.76, 0.68, 0.6, 0.52, 0.44, 0.36, 0.28, 0.21, 0.15];

/**
 * The chooser's colours, row by row: four tones of twelve hues (made in OKLCH, so that a row is one lightness to the
 * eye whatever the hue), then a row of twelve greys. Twelve columns, five rows.
 */
export const CHOOSER_ROWS: ReadonlyArray<readonly ChooserColour[]> = [
  ...TONES.map(([tone, l, c]) => HUES.map(([name, h]): ChooserColour => ({ hex: toHex(fromLch({ l, c, h })), name: `${name}, ${tone}` }))),
  GREYS.map((l, index): ChooserColour => ({ hex: toHex(fromLch({ l, c: 0, h: 0 })), name: index === 0 ? 'White' : index === GREYS.length - 1 ? 'Black' : `Grey ${index}` })),
];
export const CHOOSER_COLUMNS = HUES.length;
