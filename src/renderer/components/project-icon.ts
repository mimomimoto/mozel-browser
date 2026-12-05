// A project's icons in a popover: the spaces' picker (components/icon-picker.ts) with the cube for Reset and a custom
// picture. Opened from the project's menu (Change Icon…, under its folder's head in the sidebar) and from the sign at
// the head of its overview. One is open at a time.
//
// A tile or Reset chooses and closes; a typed glyph is sent with Return, or when the popover closes (Escape drops it),
// so a project with a picture does not lose it to a half-typed word. Upload Image… asks main for its dialog; a picture
// file dropped anywhere on the popover goes through the preload, which asks Electron for its path, so the page never
// handles a path. A refused picture says why: an SVG under the icons, anything else in a toast.

import type { PictureOutcome } from '../../shared/project-icons.ts';
import type { SpaceMark } from '../../shared/space-icons.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import type { Store } from '../store.ts';
import { iconPicker } from './icon-picker.ts';
import { closeColourChooser } from './bot-colour.ts';
import { markColours } from './mark-colours.ts';

export interface ProjectIconOptions {
  groupId: string;
  store: Store;
  /** The positioned element the icons go in. */
  host: HTMLElement;
  /** Across the sidebar (10 pt from each side, under the head or above it), or under the sign on a page. */
  fit: 'across' | 'under';
  /** The element it opens under, looked up again (it may have been redrawn since). */
  anchor: () => HTMLElement | null;
  /** Where focus returns after a choice or Escape, looked up the same way. */
  back: () => HTMLElement | null;
  /** Called once it has closed. */
  closed?: () => void;
  /** Shows a failure or refusal in a toast. */
  report: (error: unknown) => void;
}

let open: { pop: HTMLElement; close: (refocus: boolean) => void } | null = null;

/** Closes the popover if open (`refocus`: focus returns where it was). */
export function closeProjectIcon(refocus = false): void {
  open?.close(refocus);
}

/** Opens a project's icons; false when the folder is not a project, or is in a private space (which keeps nothing). */
export function openProjectIcon(options: ProjectIconOptions): boolean {
  closeProjectIcon(false);
  const { groupId, store } = options;
  const found = store.state.snapshot?.spaces.flatMap((space) => space.groups.map((group) => ({ space, group }))).find((one) => one.group.id === groupId);
  const root = found?.group.root ?? null;
  if (!found || root === null || found.space.private) return false;
  const name = found.group.name;
  // Only an icon chosen in Mozel counts; what a T3 Code project wears from T3 Code (its letters, its icon) is not one.
  const worn = store.state.projectIcons[root] ?? null;
  const mark = worn?.from === 't3' ? null : worn;
  /** A glyph typed and not yet sent. */
  let pending: string | null = null;
  let asking = false;

  const choose = (next: SpaceMark): void => {
    void api.invoke('project-icon:set', { groupId, icon: next && 'icon' in next ? next.icon : null, glyph: next && 'glyph' in next ? next.glyph : null }).catch(options.report);
  };
  const outside = (event: PointerEvent): void => {
    if (open?.pop === pop && !pop.contains(event.target as Node) && !inChooser(event.target)) close(false, true);
  };
  /** `keep`: a typed glyph not yet sent is sent now. */
  const close = (refocus: boolean, keep: boolean): void => {
    if (open?.pop !== pop) return;
    open = null;
    document.removeEventListener('pointerdown', outside, true);
    closeColourChooser();
    pop.remove();
    if (keep && pending !== null) choose({ glyph: pending });
    pending = null;
    options.closed?.();
    if (refocus) options.back()?.focus({ preventScroll: true });
  };
  /** A picture, from the dialog or dropped: when set, the popover closes; when refused, it says why and stays. */
  const picture = async (asked: () => Promise<PictureOutcome>): Promise<void> => {
    if (asking) return;
    asking = true;
    picker.say(null);
    try {
      const got = await asked();
      if (got.outcome === 'set') close(true, false);
      else if (got.outcome === 'refused') {
        if (got.svg) picker.say(got.says);
        else options.report(got.says);
      }
    } catch (error) {
      options.report(error);
    } finally {
      asking = false;
    }
  };

  const picker = iconPicker({
    space: { name, icon: mark && 'icon' in mark ? mark.icon : null, glyph: mark && 'glyph' in mark ? mark.glyph : null, private: false, colour: null },
    // The colour its mark is drawn in, whatever it wears; picking one keeps the popover open.
    colours: { value: worn?.colour ?? null, letters: firstLetter(name), host: options.host, pick: (colour) => void api.invoke('project-icon:colour', { groupId, colour }).catch(options.report) },
    project: {
      mark,
      upload: () => void picture(() => api.invoke('project-icon:upload', { groupId })),
      drop: (file) => void picture(() => api.dropProjectIcon(groupId, file)),
    },
    own: true,
    onPick: (next, done) => {
      if (!done) {
        pending = next && 'glyph' in next ? next.glyph : null;
        return;
      }
      pending = null;
      choose(next);
      close(true, false);
    },
  });
  const pop = h('div', { class: `sip sip-project${options.fit === 'under' ? ' sip-under' : ''}`, dataset: { group: groupId }, attrs: { role: 'dialog', 'aria-label': `Icon of ${name}` } }, picker.el);
  picker.takeDrops(pop);
  pop.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    close(true, false);
  });
  // Focus leaving the popover for another part of the page closes it (not for the system's dialog, which has no element,
  // nor for the Custom colour chooser, which sits on the page's body).
  pop.addEventListener('focusout', (event) => {
    const to = event.relatedTarget;
    if (open?.pop !== pop || !(to instanceof Node) || pop.contains(to) || inChooser(to)) return;
    close(false, true);
  });
  open = { pop, close: (refocus) => close(refocus, true) };
  options.host.appendChild(pop);
  place(pop, options);
  picker.focusChoice();
  window.setTimeout(() => {
    if (open?.pop === pop) document.addEventListener('pointerdown', outside, true);
  }, 0);
  return true;
}

/** Whether a node is in the Custom colour chooser (components/bot-colour.ts), which stands outside the popover. */
function inChooser(node: EventTarget | null): boolean {
  return node instanceof Element && node.closest('.obt-cc') !== null;
}

/** The first letter of a name, for the Custom chooser's preview. */
function firstLetter(name: string): string {
  return ([...name.trim()][0] ?? '?').toUpperCase();
}

export interface FolderColourOptions {
  groupId: string;
  store: Store;
  host: HTMLElement;
  anchor: () => HTMLElement | null;
  back: () => HTMLElement | null;
  closed?: () => void;
  report: (error: unknown) => void;
}

/**
 * A folder's colour, from its menu (Change Colour…): the Colour row alone, in the same popover as a project's icons,
 * under its head. False when there is no such folder.
 */
export function openFolderColour(options: FolderColourOptions): boolean {
  closeProjectIcon(false);
  const { groupId, store } = options;
  const group = store.state.snapshot?.spaces.flatMap((space) => space.groups).find((one) => one.id === groupId);
  if (!group) return false;
  const outside = (event: PointerEvent): void => {
    if (open?.pop === pop && !pop.contains(event.target as Node) && !inChooser(event.target)) close(false);
  };
  const close = (refocus: boolean): void => {
    if (open?.pop !== pop) return;
    open = null;
    document.removeEventListener('pointerdown', outside, true);
    closeColourChooser();
    pop.remove();
    options.closed?.();
    if (refocus) options.back()?.focus({ preventScroll: true });
  };
  const pop = h('div', { class: 'sip sip-folder', dataset: { group: groupId }, attrs: { role: 'dialog', 'aria-label': `Colour of ${group.name}` } });
  const row = markColours({ value: group.colour ?? null, letters: firstLetter(group.name), host: pop, pick: (colour) => void api.invoke('group:colour', { groupId, colour }).catch(options.report) });
  pop.append(h('div', { class: 'sip-body' }, row.el));
  pop.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    close(true);
  });
  pop.addEventListener('focusout', (event) => {
    const to = event.relatedTarget;
    if (open?.pop !== pop || !(to instanceof Node) || pop.contains(to) || inChooser(to)) return;
    close(false);
  });
  open = { pop, close };
  options.host.appendChild(pop);
  place(pop, { ...options, fit: 'across' });
  row.focus();
  window.setTimeout(() => {
    if (open?.pop === pop) document.addEventListener('pointerdown', outside, true);
  }, 0);
  return true;
}

/** Under the element it opens from when there is room, else above it; on a page, beside its sign, inside the page. */
function place(pop: HTMLElement, options: Pick<ProjectIconOptions, 'host' | 'anchor' | 'fit'>): void {
  const host = options.host.getBoundingClientRect();
  const anchor = options.anchor()?.getBoundingClientRect() ?? host;
  const height = pop.offsetHeight;
  if (options.fit === 'across') {
    const below = anchor.bottom + 6 + height <= host.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - host.top : anchor.top - 6 - height - host.top)}px`;
    return;
  }
  const scroller = options.host;
  const width = pop.offsetWidth;
  const left = anchor.left - host.left + scroller.scrollLeft - 6;
  pop.style.left = `${Math.max(8, Math.min(left, scroller.clientWidth - width - 8))}px`;
  pop.style.top = `${anchor.bottom - host.top + scroller.scrollTop + 8}px`;
}
