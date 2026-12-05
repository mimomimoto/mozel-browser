// What a project shows as its sign: the cube, one of the spaces' ready-made icons, a custom glyph, or its picture.
// Every place that stands for one project draws this (the sidebar's head, a focus lock, the overview's head, the send
// picker, the home's and the desk's choices, the rail); a place that means "projects" in general keeps the cube.
// Always decorative: the project's name is shown beside it.

import '../styles/project-mark.css';
import type { ProjectIcons, ProjectMark } from '../../shared/project-icons.ts';
import { h } from './dom.ts';
import { projectGlyph } from './kind-icon.ts';
import { spaceIconSvg } from './space-mark.ts';
import { markTint, type MarkColour } from '../../shared/mark-colour.ts';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * A sign drawn in a custom colour (shared/mark-colour.ts): its dark and light inks (project-mark.css picks the one for
 * the current appearance); a picture keeps its colours and wears the colour as its ring.
 */
export function tintMark(el: HTMLElement | SVGElement, colour: MarkColour | null | undefined): void {
  if (!colour) {
    delete el.dataset['tint'];
    el.style.removeProperty('--tint-night');
    el.style.removeProperty('--tint-day');
    return;
  }
  const tint = markTint(colour);
  el.dataset['tint'] = colour;
  el.style.setProperty('--tint-night', tint.night);
  el.style.setProperty('--tint-day', tint.day);
}

/** A project's mark at `size` points (the cube's size where it stood). */
export function projectMark(mark: ProjectMark | undefined, size = 14): Element {
  const el = drawMark(mark, size);
  if (mark?.colour) tintMark(el as HTMLElement | SVGElement, mark.colour);
  return el;
}

function drawMark(mark: ProjectMark | undefined, size: number): Element {
  if (!mark || 'cube' in mark) {
    const cube = projectGlyph(size);
    cube.dataset['projectMark'] = 'cube';
    return cube;
  }
  if ('icon' in mark) {
    const svg = spaceIconSvg(mark.icon, size);
    svg.classList.add('pmark-icon');
    svg.dataset['projectMark'] = `icon:${mark.icon}`;
    return svg;
  }
  if ('glyph' in mark) {
    // One character fills the cube's place; two share it, a little smaller (they may reach past it).
    const two = [...graphemes.segment(mark.glyph)].length > 1;
    const el = h('span', { class: `pmark-glyph${two ? ' two' : ''}`, attrs: { 'aria-hidden': 'true' }, dataset: { projectMark: 'glyph' } }, mark.glyph);
    el.style.minWidth = `${size}px`;
    el.style.height = `${size}px`;
    el.style.fontSize = `${Math.round(size * (two ? 0.72 : 0.92) * 10) / 10}px`;
    return el;
  }
  const img = h('img', { attrs: { alt: '', width: String(size), height: String(size), draggable: 'false' } });
  img.src = mark.image;
  const el = h('span', { class: 'pmark-pic', attrs: { 'aria-hidden': 'true' }, dataset: { projectMark: 'picture' } }, img);
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  return el;
}

/** The mark of the project at this folder, from main's last report (null folder: no project, the cube). */
export function projectMarkOf(icons: ProjectIcons, root: string | null, size = 14): Element {
  return projectMark(root === null ? null : icons[root], size);
}
