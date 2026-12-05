// The ready-made icons a space may wear on its disc, beside the user's own
// emoji or characters. A space keeps one of them by its id, or a glyph of its own, never both.
//
// They are kept apart from the chrome's signs (`ICONS` in renderer/lib/dom.ts): those mean
// something in the window (a globe is a page without an icon, a folder a folder of tabs, a star
// a favorite), these mean whatever the user names a space after. Drawn the way the chrome's signs
// are (24 x 24, a stroke of 1.75, round caps and joins, no fill), with few strokes so that they read
// at the disc's size (12 to 14 points); dots are small rings, which a stroke makes solid.
//
// The id is what is kept on disk and validated over IPC; the name is what a screen reader says.
// Ids are never renamed or reused: a file that names one Mozel no longer has reads as none.

/** A small ring a stroke of 1.75 fills: a dot that still shows at 12 points. */
const dot = (x: number, y: number): string => `M${x - 0.9} ${y}a.9 .9 0 1 0 1.8 0 .9 .9 0 1 0-1.8 0z`;

export const SPACE_ICONS = [
  { id: 'home', name: 'House', d: 'M4 10.5 12 4l8 6.5 M6 9v10.5h12V9 M10 19.5V14h4v5.5' },
  { id: 'briefcase', name: 'Briefcase', d: 'M4.5 8h15A1.5 1.5 0 0 1 21 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-9A1.5 1.5 0 0 1 4.5 8z M9 8V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V8 M3 13.5h18' },
  { id: 'code', name: 'Code', d: 'M8 7.5 3.5 12 8 16.5 M16 7.5l4.5 4.5-4.5 4.5 M13.5 5.5l-3 13' },
  { id: 'terminal', name: 'Terminal', d: 'M5 7l5.5 5L5 17 M12.5 17.5H19' },
  { id: 'book', name: 'Book', d: 'M12 7c-1.8-1.6-4.6-2.3-8.5-2v13c3.9-.3 6.7.4 8.5 2 1.8-1.6 4.6-2.3 8.5-2V5c-3.9-.3-6.7.4-8.5 2z M12 7v13' },
  { id: 'cap', name: 'Graduation Cap', d: 'M12 4.5 2.5 9 12 13.5 21.5 9z M6.5 11v4.5c1.5 1.6 3.4 2.4 5.5 2.4s4-.8 5.5-2.4V11 M21.5 9v5' },
  { id: 'pencil', name: 'Pencil', d: 'M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z M13.5 7l3 3' },
  { id: 'palette', name: 'Palette', d: `M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.8-.8 1.8-1.8 0-1.4-1.3-1.7-1.3-3 0-.9.7-1.7 1.7-1.7h2.3a4 4 0 0 0 4-4c0-3.6-3.8-6.5-8.5-6.5z ${dot(8, 11.5)} ${dot(10.5, 7.8)} ${dot(15, 8)}` },
  { id: 'music', name: 'Music', d: 'M9 17.5V5.5l11-2v12 M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z M20 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z' },
  { id: 'film', name: 'Film', d: 'M4 10.5h16v8.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z M3.4 7.3l16-2.9.6 3.2-16 2.9z M8.2 6.4l2.1 3 M13.2 5.5l2.1 3' },
  { id: 'camera', name: 'Camera', d: 'M4.5 7.5h3L9 5h6l1.5 2.5h3A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5z M12 10a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 1 0 0-6.5z' },
  { id: 'gamepad', name: 'Game Controller', d: `M7.5 7.5h9A4.5 4.5 0 0 1 21 12v3a2.5 2.5 0 0 1-4.6 1.4L15 14.5H9l-1.4 1.9A2.5 2.5 0 0 1 3 15v-3a4.5 4.5 0 0 1 4.5-4.5z M7.5 10v4 M5.5 12h4 ${dot(15.5, 11)} ${dot(17.5, 13)}` },
  { id: 'plane', name: 'Plane', d: 'M12 2.8c.9 0 1.5.9 1.5 2.2v4.6l7 4.1v2l-7-2v4.4l2.2 1.6V21L12 20.2 8.3 21v-1.3l2.2-1.6v-4.4l-7 2v-2l7-4.1V5c0-1.3.6-2.2 1.5-2.2z' },
  { id: 'bag', name: 'Shopping Bag', d: 'M5.5 8h13l-1 12h-11z M9 10.5V7a3 3 0 0 1 6 0v3.5' },
  { id: 'cup', name: 'Cup', d: 'M4.5 9.5h12v4a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z M16.5 11h1.5a2.5 2.5 0 0 1 0 5h-1.8 M8.5 3.5V6 M12.5 3.5V6' },
  { id: 'dumbbell', name: 'Dumbbell', d: 'M6.5 7v10 M17.5 7v10 M3.5 9.5v5 M20.5 9.5v5 M6.5 12h11' },
  { id: 'heart', name: 'Heart', d: 'M12 20 4.6 12.6a4.6 4.6 0 0 1 6.5-6.5l.9.9.9-.9a4.6 4.6 0 0 1 6.5 6.5z' },
  { id: 'money', name: 'Money', d: 'M4 6.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z M6.5 10v4 M17.5 10v4' },
  { id: 'chart', name: 'Chart', d: 'M3.5 17l5.5-5.5 4 4 7.5-7.5 M15 8h5.5v5.5' },
  { id: 'news', name: 'Newspaper', d: 'M4 5h12v13.5a1.5 1.5 0 0 0 1.5 1.5H6a2 2 0 0 1-2-2z M16 9h4v9.5a1.5 1.5 0 0 1-3 0 M7.5 8.5h5 M7.5 12h5 M7.5 15.5h3' },
  { id: 'chat', name: 'Speech Bubble', d: 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-9l-5 4v-4A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z' },
  { id: 'mail', name: 'Envelope', d: 'M4.5 5.5h15A1.5 1.5 0 0 1 21 7v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5z M3.5 7l8.5 6 8.5-6' },
  { id: 'people', name: 'People', d: 'M9 11a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5z M3 19.5c.4-3.4 2.8-5.5 6-5.5s5.6 2.1 6 5.5 M15.5 4.8a3.25 3.25 0 0 1 0 6 M17.5 14.3c2 .6 3.2 2.4 3.5 5.2' },
  { id: 'calendar', name: 'Calendar', d: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M4 9.5h16 M8.5 3v4 M15.5 3v4' },
  { id: 'bulb', name: 'Light Bulb', d: 'M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2v1.6h5v-1.6c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z M10 20.5h4' },
  { id: 'flask', name: 'Flask', d: 'M9.5 3.5h5 M10.5 3.5v5.8L5 18.6A1.6 1.6 0 0 0 6.4 21h11.2a1.6 1.6 0 0 0 1.4-2.4l-5.5-9.3V3.5 M7.3 14.5h9.4' },
  { id: 'flag', name: 'Flag', d: 'M5.5 21V4 M5.5 4.5h12l-2.5 4 2.5 4h-12' },
  { id: 'star', name: 'Star', d: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z' },
  { id: 'globe', name: 'Globe', d: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M3 12h18 M12 3a13.8 13.8 0 0 1 3.6 9 13.8 13.8 0 0 1-3.6 9 13.8 13.8 0 0 1-3.6-9A13.8 13.8 0 0 1 12 3z' },
  { id: 'leaf', name: 'Leaf', d: 'M5 19.5C5 11 10 5 19.5 4.5 19.5 13.5 14 19 5 19.5z M3.5 21l9-9' },
  { id: 'sun', name: 'Sun', d: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7z M12 2.5V5 M12 19v2.5 M2.5 12H5 M19 12h2.5 M5.3 5.3l1.8 1.8 M16.9 16.9l1.8 1.8 M5.3 18.7l1.8-1.8 M16.9 7.1l1.8-1.8' },
  { id: 'moon', name: 'Moon', d: 'M20 14a8 8 0 1 1-10-10 6 6 0 0 0 10 10z' },
] as const;

export type SpaceIconId = (typeof SPACE_ICONS)[number]['id'];

/** Every id, in the order the picker shows them (for `v.enum`). */
export const SPACE_ICON_IDS = SPACE_ICONS.map((one) => one.id) as unknown as readonly [SpaceIconId, ...SpaceIconId[]];

const BY_ID: ReadonlyMap<string, (typeof SPACE_ICONS)[number]> = new Map(SPACE_ICONS.map((one) => [one.id, one]));

/** The icon with this id, or undefined for anything else (an id of an older or newer Mozel, a typo in a file). */
export function spaceIcon(id: string): (typeof SPACE_ICONS)[number] | undefined {
  return BY_ID.get(id);
}

/** A value read from a file: one of the ids, or null. */
export function spaceIconId(value: unknown): SpaceIconId | null {
  return typeof value === 'string' ? (BY_ID.get(value)?.id ?? null) : null;
}

/** Longest glyph of one's own that is kept, in UTF-16 units: two of the longest emoji sequences people use. */
export const GLYPH_MAX = 32;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * One's own glyph as it is kept: trimmed, at most two characters as a person counts them (an
 * emoji made of several code points, a flag, a letter with its accent are one each), and no
 * longer than GLYPH_MAX units; null for nothing.
 */
export function ownGlyph(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let out = '';
  let count = 0;
  for (const { segment } of graphemes.segment(value.trim())) {
    if (count === 2 || out.length + segment.length > GLYPH_MAX) break;
    out += segment;
    count += 1;
  }
  out = out.trim();
  return out === '' ? null : out;
}

/** What a space wears on its disc: a ready-made icon, its own glyph, or neither (its first letter). */
export type SpaceMark = { icon: SpaceIconId } | { glyph: string } | null;
