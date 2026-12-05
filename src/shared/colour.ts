// Colour arithmetic for the generated colour schemes (shared/scheme.ts) and the contrast policy
// (shared/contrast-policy.ts): sRGB, OKLCH (a perceptual space: equal steps of L look equally
// light whatever the hue), WCAG 2 contrast, and alpha compositing the way a browser does it.
// Pure and dependency-free; used by main, the renderers and the tests.

/** Red, green, blue, 0 to 255 (not rounded), and alpha, 0 to 1. */
export type Rgba = [number, number, number, number];
/** Lightness 0 to 1, chroma (about 0 to 0.37), hue in degrees. */
export interface Lch {
  l: number;
  c: number;
  h: number;
}

export function parseColour(value: string): Rgba {
  const v = value.trim();
  if (v.startsWith('#')) {
    const hex = v.length === 4 ? [...v.slice(1)].map((ch) => ch + ch).join('') : v.slice(1);
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1];
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(v);
  if (!m) throw new Error(`Not a colour: ${value}`);
  const parts = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

/** '#rrggbb' when a colour of exactly that form is given, else null. */
export function hexColour(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : null;
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

export function toHex(colour: Rgba): string {
  return `#${[0, 1, 2].map((i) => byte(colour[i]!).toString(16).padStart(2, '0')).join('')}`;
}

/** 'rgba(r, g, b, a)' with the alpha given here. */
export function withAlpha(colour: Rgba, alpha: number): string {
  return `rgba(${byte(colour[0])}, ${byte(colour[1])}, ${byte(colour[2])}, ${Number(alpha.toFixed(3))})`;
}

/** `top` drawn over `bottom`, in sRGB as browsers composite. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  return [0, 1, 2].map((i) => top[i]! * top[3] + bottom[i]! * (1 - top[3])).concat(1) as Rgba;
}

/**
 * CSS `color-mix(in srgb, a p%, b)`: premultiplied, so a transparent colour gives little of its
 * hue. Returns a colour that may itself be transparent.
 */
export function mix(a: Rgba, share: number, b: Rgba): Rgba {
  const alpha = a[3] * share + b[3] * (1 - share);
  if (alpha === 0) return [0, 0, 0, 0];
  return [...[0, 1, 2].map((i) => (a[i]! * a[3] * share + b[i]! * b[3] * (1 - share)) / alpha), alpha] as Rgba;
}

const linear = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const gamma = (v: number): number => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** WCAG 2 relative luminance (it uses 0.03928 where sRGB says 0.04045; the difference is below rounding). */
export function luminance(colour: Rgba): number {
  const channel = (v: number): number => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channel(colour[0]) + 0.7152 * channel(colour[1]) + 0.0722 * channel(colour[2]);
}

/** WCAG 2 contrast ratio of two opaque colours, 1 to 21. */
export function contrast(a: Rgba, b: Rgba): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function toLch(colour: Rgba): Lch {
  const [r, g, b] = [linear(colour[0]), linear(colour[1]), linear(colour[2])];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

/** Linear sRGB of an OKLCH colour; channels outside 0..1 mean it is out of gamut. */
function toLinear({ l, c, h }: Lch): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3];
}

const inGamut = (rgb: [number, number, number]): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/**
 * The sRGB colour of an OKLCH one. A colour the screen cannot show keeps its lightness and hue
 * and gives up chroma until it fits (lightness is what contrast is made of). With `clip`, each
 * channel is cut to the screen's range instead, as Chromium draws an oklch() colour it cannot show
 * (what a copy of a stylesheet's colour needs: shared/scheme.ts, glassLook).
 */
export function fromLch(lch: Lch, clip = false): Rgba {
  const l = Math.max(0, Math.min(1, lch.l));
  let rgb = toLinear({ ...lch, l });
  if (!clip && !inGamut(rgb)) {
    let low = 0;
    let high = lch.c;
    for (let i = 0; i < 18; i += 1) {
      const middle = (low + high) / 2;
      if (inGamut(toLinear({ l, c: middle, h: lch.h }))) low = middle;
      else high = middle;
    }
    rgb = toLinear({ l, c: low, h: lch.h });
  }
  return [gamma(Math.max(0, Math.min(1, rgb[0]))), gamma(Math.max(0, Math.min(1, rgb[1]))), gamma(Math.max(0, Math.min(1, rgb[2]))), 1];
}

/**
 * `colour` made lighter or darker, by as little as it takes, until it has `ratio` against every
 * one of `surfaces`. Chroma and hue stay. When even white or black falls short, that end is returned.
 */
export function ensureContrast(colour: Lch, surfaces: readonly Rgba[], ratio: number, toward: 'light' | 'dark'): Lch {
  const worst = (l: number): number => {
    const rgb = fromLch({ ...colour, l });
    return surfaces.reduce((least, surface) => Math.min(least, contrast(rgb, surface)), Infinity);
  };
  if (worst(colour.l) >= ratio) return colour;
  let ok = toward === 'light' ? 1 : 0;
  let bad = colour.l;
  if (worst(ok) < ratio) return { ...colour, l: ok };
  for (let i = 0; i < 20; i += 1) {
    const middle = (ok + bad) / 2;
    if (worst(middle) >= ratio) ok = middle;
    else bad = middle;
  }
  return { ...colour, l: ok };
}
