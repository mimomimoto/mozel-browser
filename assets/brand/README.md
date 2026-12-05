# Mozel brand masters

Two marks make Mozel's brand.

- **The symbol, the planet of sand and sea.** A round ball of square cells (a mosaic) whose lit side, the upper left, is
  sand and whose shaded side, the lower right, is sea (seafoam), the coast between them a stepped arc from the upper right
  to the lower left; each cell keeps the ball's light. It stands in the lockups and in the app's own drawings (the
  Dashboard's banner, the Welcome, the dot language).
- **The wordmark W1**, "mozel" in one thin stroke whose o is a ring with its inside in two halves, the upper left in the
  letters' ink and the lower right in seafoam.

**The app icon is the O on Night**: the wordmark's o as a cream disc whose lower right holds a seafoam half on the
diagonal, on a near-black ground with a thread of teal in it. It is drawn by hand (`o-night/icon.svg`,
`o-night/icon-small.svg`).

All files are plain SVG: no fonts, no scripts, no external references.

## How the files are made

Every file is written by `npm run brand` (`scripts/brand.mjs`) from the one geometry in `src/shared/brand-symbol.ts`,
which the app's own drawing (`mark()`, `symbol()`, `glyph()`, `wordmark()`, `src/renderer/lib/brand.ts`) uses too, so a
change to one number is a change to all of them. The app icon's two files are copies of the hand-drawn masters in
`o-night/`. Then `npm run icon` (`scripts/icon.mjs`) renders the pictures (`assets/icon-1024.png`, `icon-512.png`,
`icon-32.png`, `icon-16.png`) in Electron, in a clear window, each carrying its drawing's SHA-256.
`tests/icon.test.ts` fails when a file here is not what the script writes, or when a picture is older than its drawing.

| File | What | Used |
|---|---|---|
| `symbol.svg` | The symbol in full colour, 100 × 100, for 48 px and up: 13 cells across cut by the planet's circle (145 cells: 71 sand, 74 sea) over a dark disc | The lockups; dark surfaces of a site; the app draws it itself (`lib/brand.ts`, `mark()`) |
| `symbol-small.svg` | The symbol for 16 and 32 px: eight whole cells across (52, rows 4, 6, 8, 8, 8, 8, 6, 4; 27 sand), each one pixel at 16 px and two by two at 32, no gap (a gap of an eighth of a pixel only greys both colours) | Favicons; `mark()` at 48 px and under |
| `symbol-mono.svg` | One colour (`currentColor`): the 145 cells cut by the circle, the sea cells whole tiles, the sand cells their outlines (a stroke 16 % of the cell, inside it): the lit side is less ink, the circle and the grid stay whole and the coast is a clean edge. No disc | Print, engraving, a one-colour favicon, anywhere a single ink is all there is |
| `icon.svg` | The app icon, the O on Night: the macOS grid (an 824 px body on a 1024 px canvas, its corners the continuous curve of Apple's template, the shadow drawn with it), the ground `#0f1415` → `#080b0c` with a thin rim of light inside the edge (so that it stands on a dark Dock), a cream disc of r 236 in the middle and the seafoam half of r 151.04 (the o's inner 32 of its outer 50) on the diagonal from the lower left to the upper right. A copy of `o-night/icon.svg`, and the same file as `assets/icon.svg` | `npm run icon` makes `assets/icon-1024.png` and `icon-512.png` from it; the .icns, Linux and Windows take those; Settings › About shows it |
| `icon-small.svg` | The O for 16 and 32 px: the disc r 256 (eight of the 16 px picture's pixels across) and the seafoam half r 192, so that the cream round it is one pixel wide. A copy of `o-night/icon-small.svg`, the same file as `assets/icon-small.svg` | `npm run icon` makes `assets/icon-32.png` and `icon-16.png`; the .icns's smallest entries (`scripts/package.mjs`) |
| `o-night/icon.svg`, `o-night/icon-small.svg` | The masters of the two above, drawn by hand | Read by `npm run brand` |
| `wordmark.svg` | W1; box 0 −32 488 156 (x-height 100, stroke 18, round caps, tracking 8). The letters one path in `currentColor`; the o its ring (centre 214, 70, r 41 on the stroke's middle, 18 wide) drawn over two halves split on the diagonal from the lower left to the upper right: the upper left in `currentColor`, the lower right seafoam `#7fc8c8` and, when the viewer's look is light (a style in the file), `#277c7c` | The app draws it itself (`lib/brand.ts`, `wordmark()`: Settings › About, the empty tab); a site's head |
| `lockup-horizontal.svg` | The symbol beside the wordmark on the graphite ground (480 × 150): the planet a quarter larger than the x-height and centred on the o, the group centred across the ground | A site, a README, a slide |
| `lockup-stacked.svg` | The symbol over the wordmark on the graphite ground (360 × 276) | A square place: a profile picture, a title slide |

Superseded drafts of these marks are not part of the public repository.

## Colours

| Role | Hex | Where |
|---|---|---|
| Icon ground (Night) | `#0f1415` → `#080b0c` (top to bottom); rim white at 20 % → 6 % → 4 %, 10/1024 wide | The app icon's squircle |
| Icon disc, icon sea | cream `#ece5d8` (14.8 : 1 on the ground's lighter end), seafoam `#7fc8c8` (1.5 : 1 on the cream: the halves read apart by hue, as in the wordmark's o) | The app icon's O |
| Tile ground | `#3a3d44` → `#1a1b1f` (top to bottom); the lockups' flat ground `#1d1f23` | The graphite squircle (`mark()`); the lockups |
| Rim of light | white at 55 % → 16 % → 8 % (top to bottom), 16/1024 wide, inside the tile's edge | The tile |
| Sand | `#e2c79a` (the brand's sand by night) | The planet's lit side |
| Sea | `#7fc8c8` (seafoam, the brand's night accent) | The planet's shaded side |
| A cell | its sand or sea at 0.72 + 0.28 · light over the disc, as one opaque colour; light = 0.12 + 0.88 · max(0, n · L)^1.1 for the ball's normal n at the cell's centre and L = (−0.5, −0.62, 0.6) normalised (upper left, toward the viewer); no variation of a cell's own | The symbol (full and small) |
| Disc | `#15171b`, under the cells inside the circle (the gaps read dark, the outline round) | The full symbol |
| Wordmark | The letters, the o's ring and its ink half `currentColor` (the surface's ink; `#d9d6cf` in the lockups); the o's sea half `#7fc8c8` by night (the brand's seafoam), `#277c7c` by day (the planet glyph's day sea) (`WORD_SEA`) | W1 |

The app draws the planet without its tile in two places, each in the look's values (`PLANET_LOOK`; `styles/app.css`,
`.brand-glyph`, `.brand-symbol`): by night sand `#e2c79a` and sea `#93d8d8` (a step lighter than the seafoam, which falls
to 2.6 : 1 on the glass over a grey desktop), a lit cell up to a quarter white; by day sand `#92652c` and sea `#277c7c`, a
shaded cell up to a quarter of the row's ink. Measured on the Dashboard row: 3.0 to 10.8 : 1.

The wordmark's sea half (`.wordmark .wordmark-sea`, `--wordmark-sea`) is never mixed with the letters' ink, so the empty
tab's quiet tone does not weaken it. Measured in the real window, the lowest against the grounds macOS lays behind the
glass: Settings › About by night 7.0 (and 1.9 against the white ink half beside it, the halves told apart by hue), by
day 3.7 (3.4 against the ink half); the empty tab by night 9.3 (5.3 against its quiet ink half), by day 4.9 (3.3).

## Geometry

The planet's circle: centre (50, 50), r 38.4 (0.48 of its art box). Full symbol: a grid of 13 across, a step of 80/13
(the span is r / 0.48 = 80), cells 88 % of the step (gap 12 %), corners 14 % of the cell, every cell drawn that reaches
into the circle (its nearest point within r − 0.3), the circle cutting the rim's: 145 cells. Small symbol: eight across
of 100/9 (one pixel of a 16 px picture when the symbol stands on the tile at 224 + 5.76 u on 1024, so a cell is 64 canvas
pixels), centred on (50, 50) (a pixel line), whole cells whose centre lies within half the span: 52, on pixels 4 to 11
of 16. The coast, for a cell's centre (u, v) from the planet's centre in radii: sand when (u + v)/√2 < 0.1 − 0.3 ·
((u − v)/√2)², a line a tenth of a radius past the middle that bends round the lit side; on the 13 grid the rows' last
sand cells step left in runs of 3, 2, 1, 1, 1, 1, 2, 3 (a clean pixel arc, its own mirror across the diagonal). The
mono outlines' stroke is 16 % of the cell. The Dashboard row's glyph is the same coast on a round grid (seven across in a
box of 32, 45 cells, 21 sand).

The wordmark's o (`WORDMARK.o`, `oFill`): the ring, centre (214, 70), r 41, stroke 18 (inside 32, outside 50), drawn last.
Under it two fills, each to r 41 so that its round edge lies under the ring's stroke: the sea half, the lower right, from
the diagonal's upper right end (242.991, 41.009) clockwise to its lower left end (185.009, 98.991); the ink half, the
upper left, its chord 8 units past the diagonal toward the sea (`O_SEAM`), under the sea half. So the seam is the sea's
one edge over ink and no line of the ground shows round the inner disc or along the diagonal (halves that only met at
the diagonal left one at every size). The same shapes at every size.

## Licence

The brand files are part of Mozel and released under its MIT License (`LICENSE` at the repository's root).
