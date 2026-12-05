// The icons a space may wear: a grid of the ready-made ones, the one in use marked; under it the space's letter (none:
// back to the letter) and a field for one's own emoji or characters (the system's emoji panel works there). Shape over
// words: no heading, no labels; each part is named in its tooltip and to a screen reader.
//
// The sidebar owns the popover around it (where it stands, what closes it, where the keyboard goes
// back to); this builds what is in it and says what was chosen.
//
// A project's icons are the same, with the cube for None (Reset) and, beside it, a picture of one's own: a tile that
// asks main for its dialog, and a picture file dropped anywhere on the icons. Why a picture was refused is said under
// them when it was an SVG (`say`).

import type { Space } from '../../shared/ipc.ts';
import type { ProjectMark } from '../../shared/project-icons.ts';
import { GLYPH_MAX, ownGlyph, SPACE_ICONS, type SpaceIconId, type SpaceMark } from '../../shared/space-icons.ts';
import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { h, icon } from '../lib/dom.ts';
import { projectGlyph } from '../lib/kind-icon.ts';
import { projectMark } from '../lib/project-mark.ts';
import { markColours, type MarkColoursOptions } from './mark-colours.ts';
import { spaceIconSvg, spaceLetter } from '../lib/space-mark.ts';

/** A project's side of the icons: what it wears, and what a picture of its own goes to. */
export interface ProjectPicture {
  mark: ProjectMark;
  upload: () => void;
  drop: (file: File) => void;
}

export interface IconPickerOptions {
  /** What wears the icon: a space (None is its letter, in its colour), or a project (None is the cube; a picture besides). */
  space: Pick<Space, 'name' | 'icon' | 'glyph' | 'private' | 'colour'>;
  project?: ProjectPicture | undefined;
  /** The field for one's own glyph; left out when the picker opens from a field that is one already. */
  own: boolean;
  /** What was chosen, at once. `done`: a choice that ends the picker (a tile, the letter, Return in the field). */
  onPick: (mark: SpaceMark, done: boolean) => void;
  /** A project's: the Colour row under the icons. */
  colours?: MarkColoursOptions | undefined;
}

export interface IconPicker {
  el: HTMLElement;
  /** Gives the keyboard to the tile in use (or the first). */
  focusChoice: () => void;
  /** Words under the icons (why a picture was refused), or none. */
  say: (words: string | null) => void;
  /** A project's: a file dropped anywhere on `zone` (the popover around the icons) is its picture. */
  takeDrops: (zone: HTMLElement) => void;
}

const ICON_SIZE = 16;

export function iconPicker(options: IconPickerOptions): IconPicker {
  const { space } = options;
  // What the space wore when the picker opened: an emptied field of one's own gives it back if it was an icon.
  const opened: SpaceIconId | null = space.icon;

  const tiles = SPACE_ICONS.map((one) =>
    h(
      'button',
      {
        class: 'sip-tile',
        type: 'button',
        title: one.name,
        dataset: { icon: one.id },
        attrs: { role: 'radio', 'aria-checked': 'false', tabindex: '-1' },
        on: { click: () => options.onPick({ icon: one.id }, true) },
      },
      spaceIconSvg(one.id, ICON_SIZE),
    ),
  );
  const grid = h('div', { class: 'sip-grid', attrs: { role: 'radiogroup', 'aria-label': 'Icons' } }, tiles);

  const project = options.project;
  // None: the disc as it is without an icon, its letter (or a private space's mask), in the space's colour. A project's
  // is the cube it wears without one: Reset.
  const letter = project ? projectGlyph(16) : h('span', { class: 'sip-letter' }, space.private ? icon('mask', 12) : spaceLetter(space.name));
  const colour = project ? null : hexColour(space.colour);
  if (colour) {
    letter.style.setProperty('--space-colour', colour);
    letter.style.setProperty('--space-ink', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
  }
  const none = project
    ? h('button', { class: 'sip-tile sip-none', type: 'button', title: 'Reset: the cube', attrs: { 'aria-label': 'Reset', 'aria-pressed': 'false' }, on: { click: () => options.onPick(null, true) } }, letter)
    : h('button', { class: 'sip-tile sip-none', type: 'button', title: space.private ? 'None: the mask' : 'None: the first letter of the name', attrs: { 'aria-label': 'None', 'aria-pressed': 'false' }, on: { click: () => options.onPick(null, true) } }, letter);
  // A picture of one's own: the one worn, or the sign of a picture, and a press asks for a file.
  const wornPicture = project?.mark && 'image' in project.mark ? project.mark : null;
  const picture = project
    ? h(
        'button',
        { class: `sip-tile sip-pic${wornPicture ? ' in-use' : ''}`, type: 'button', title: 'Upload Image…', attrs: { 'aria-label': wornPicture ? 'Upload Image… (a picture is in use)' : 'Upload Image…' }, on: { click: () => project.upload() } },
        wornPicture ? projectMark(wornPicture, 20) : icon('image', 16),
      )
    : null;
  const hint = h('p', { class: 'sip-hint', hidden: true, attrs: { 'aria-live': 'polite' } });

  const own = options.own
    ? h('input', {
        class: 'sip-own',
        value: space.glyph ?? '',
        placeholder: '☺',
        title: 'Your own: an emoji or up to two characters',
        spellcheck: false,
        attrs: { 'aria-label': 'Your own icon: an emoji or up to two characters', autocomplete: 'off', name: 'space-own-icon', maxlength: String(GLYPH_MAX) },
      })
    : null;

  let shown: SpaceMark = space.icon ? { icon: space.icon } : space.glyph ? { glyph: space.glyph } : null;
  // Worn picture: neither a tile nor the letter is in use, until another choice is made.
  let pictured = wornPicture !== null;
  /** Marks what is in use: the tile (checked), the letter (pressed), or the field. */
  const reflect = (mark: SpaceMark): void => {
    shown = mark;
    const on = mark && 'icon' in mark ? mark.icon : null;
    for (const tile of tiles) {
      const checked = tile.dataset['icon'] === on;
      tile.setAttribute('aria-checked', String(checked));
      tile.classList.toggle('in-use', checked);
    }
    // One stop for Tab in the grid: the tile in use, else the first.
    const stop = tiles.find((tile) => tile.dataset['icon'] === on) ?? tiles[0]!;
    for (const tile of tiles) tile.tabIndex = tile === stop ? 0 : -1;
    none.setAttribute('aria-pressed', String(mark === null && !pictured));
    none.classList.toggle('in-use', mark === null && !pictured);
    if (picture && mark !== null) {
      pictured = false;
      picture.classList.remove('in-use');
    }
    own?.classList.toggle('in-use', mark !== null && 'glyph' in mark);
  };
  reflect(shown);

  if (own) {
    // What is typed shows on the disc as it is typed; a word being composed (an input method) once it is ended.
    const typed = (done: boolean): void => {
      const glyph = ownGlyph(own.value);
      const mark: SpaceMark = glyph ? { glyph } : opened ? { icon: opened } : null;
      const same = JSON.stringify(mark) === JSON.stringify(shown);
      reflect(mark);
      if (!same || done) options.onPick(mark, done);
    };
    own.addEventListener('input', (event) => {
      if (!(event as InputEvent).isComposing) typed(false);
    });
    own.addEventListener('compositionend', () => typed(false));
    own.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        typed(true);
      }
    });
  }

  // The arrow keys walk the grid as it is laid out (its columns follow the sidebar's width); walking does not choose.
  grid.addEventListener('keydown', (event) => {
    const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const top = tiles[0]!.offsetTop;
    const columns = Math.max(1, tiles.filter((tile) => tile.offsetTop === top).length);
    const last = tiles.length - 1;
    const to =
      event.key === 'ArrowRight' ? Math.min(last, at + 1)
      : event.key === 'ArrowLeft' ? Math.max(0, at - 1)
      : event.key === 'ArrowDown' ? (at + columns <= last ? at + columns : at)
      : event.key === 'ArrowUp' ? (at - columns >= 0 ? at - columns : at)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null;
    if (to === null) return;
    event.preventDefault();
    for (const tile of tiles) tile.tabIndex = -1;
    tiles[to]!.tabIndex = 0;
    tiles[to]!.focus();
  });

  const colours = options.colours ? markColours(options.colours) : null;
  const el = h('div', { class: 'sip-body' }, grid, h('div', { class: 'sip-foot' }, none, picture, own), colours ? h('div', { class: 'sip-colours' }, colours.el) : null, hint);
  /** A file dragged over the zone rings it; dropped, its first file is the picture. Nothing else dragged is taken. */
  const takeDrops = (zone: HTMLElement): void => {
    if (!project) return;
    const files = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') === true;
    let over = 0;
    zone.addEventListener('dragenter', (event) => {
      if (!files(event)) return;
      event.preventDefault();
      over += 1;
      zone.classList.add('dropping');
    });
    zone.addEventListener('dragover', (event) => {
      if (!files(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
      over = Math.max(0, over - 1);
      if (over === 0) zone.classList.remove('dropping');
    });
    zone.addEventListener('drop', (event) => {
      if (!files(event)) return;
      event.preventDefault();
      event.stopPropagation();
      over = 0;
      zone.classList.remove('dropping');
      const file = event.dataTransfer?.files[0];
      if (file) project.drop(file);
    });
  };
  return {
    el,
    takeDrops,
    say: (words) => {
      hint.textContent = words ?? '';
      hint.hidden = words === null;
    },
    // The keyboard goes to what is in use: the tile, the picture, or the field when the space wears its own glyph.
    focusChoice: () => {
      if (picture && pictured) picture.focus();
      else if (own && shown && 'glyph' in shown) {
        own.focus();
        own.select();
      } else (tiles.find((tile) => tile.tabIndex === 0) ?? tiles[0]!).focus();
    },
  };
}
