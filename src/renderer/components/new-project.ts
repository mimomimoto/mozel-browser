// New Project: a card in the right sidebar, where projects stand, under the host it was asked from (the + of a host's
// Agents, the desk's All projects…, the palette). A new folder by its name in a place chosen for it, or a folder that
// is there; a git repository made of it when asked; the hosts its agents run in (each linked host, T3 Code and Orca;
// Orca only for a repository). Create asks main (`project:new`), which checks everything before anything is made, adds
// the project to each host through the host's own way, gives it its folder and opens its overview. What went wrong is
// said under the hosts, in words.
//
// One card at a time. Escape or Cancel closes it; a press elsewhere does not (what was typed stays). Parts are `npj-*`.

import type { AgentHostCard, AgentHostId } from '../../shared/agent-hosts.ts';
import { projectName } from '../../shared/repos.ts';
import { api } from '../lib/api.ts';
import { h, icon, shortenPath } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';

export interface NewProjectOptions {
  /** The positioned element the card goes in (the right sidebar). */
  host: HTMLElement;
  /** What it opens under, found again (the host's Agents rule; else the list's top). */
  anchor: () => HTMLElement | null;
  /** The hosts as main last said them. */
  hosts: () => readonly AgentHostCard[];
  /** The host it was asked from: chosen at the start. */
  hostId: AgentHostId | null;
  homeDir: string | null;
  /** Where the keyboard goes back to when it closes. */
  back: () => HTMLElement | null;
  /** Made: its folder, and the hosts that took it. */
  made?: (made: { root: string; added: AgentHostId[] }) => void;
  closed?: () => void;
}

let open: { el: HTMLElement; close: () => void } | null = null;

/** Closes the card if it is open. */
export function closeNewProject(): void {
  open?.close();
}

export function newProjectOpen(): HTMLElement | null {
  return open?.el ?? null;
}

export function openNewProject(options: NewProjectOptions): void {
  closeNewProject();
  let mode: 'new' | 'existing' = 'new';
  let parent: string | null = options.homeDir;
  let folder: string | null = null;
  let folderRepo = false;
  let git = true;
  const linked = (): AgentHostCard[] => options.hosts().filter((card) => card.enabled);
  const chosen = new Set<AgentHostId>();
  if (options.hostId && linked().some((card) => card.hostId === options.hostId)) chosen.add(options.hostId);
  else {
    const first = linked().find((card) => card.kind === 'connected');
    if (first) chosen.add(first.hostId);
  }
  let busy = false;
  let says = '';

  const title = h('h2', { class: 'npj-head', id: 'npj-head' }, 'New Project');
  const closeBtn = h('button', { class: 'iconbtn sm npj-close', type: 'button', title: 'Close', on: { click: () => close() } }, icon('x', 12));
  const seg = (which: 'new' | 'existing', words: string, says: string): HTMLButtonElement =>
    h('button', { class: 'seg', type: 'button', title: says, dataset: { mode: which }, attrs: { role: 'radio', 'aria-checked': 'false' }, on: { click: () => setMode(which) } }, words);
  const segNew = seg('new', 'New Folder', 'Make a new folder for it');
  const segOld = seg('existing', 'Existing Folder', 'A folder that is there already');
  const modes = h('div', { class: 'segmented npj-modes', attrs: { role: 'radiogroup', 'aria-label': 'Its folder' } }, segNew, segOld);
  const name = h('input', { class: 'field npj-name', type: 'text', placeholder: 'Name', spellcheck: false, attrs: { 'aria-label': 'The new project’s name', maxlength: '100', autocomplete: 'off' } });
  const where = h('button', { class: 'npj-where', type: 'button', on: { click: () => void pick(mode === 'new' ? 'parent' : 'folder') } });
  const gitBox = h('input', { type: 'checkbox', class: 'npj-git-box' });
  const gitRow = h('label', { class: 'npj-git' }, gitBox, h('span', {}, 'Git repository'));
  const hostsEl = h('div', { class: 'npj-hosts', attrs: { role: 'group', 'aria-label': 'Where its agents run' } });
  const saidEl = h('p', { class: 'npj-said', attrs: { 'aria-live': 'polite' } });
  const cancel = h('button', { class: 'btn ghost sm npj-cancel', type: 'button', on: { click: () => close() } }, 'Cancel');
  const create = h('button', { class: 'btn primary sm npj-create', type: 'button', on: { click: () => void submit() } }, 'Create');
  const el = h(
    'div',
    { class: `npj${keyboardDriven() ? ' still' : ''}`, attrs: { role: 'dialog', 'aria-labelledby': 'npj-head' } },
    h('div', { class: 'npj-top' }, title, closeBtn),
    modes,
    name,
    where,
    gitRow,
    hostsEl,
    saidEl,
    h('div', { class: 'npj-acts' }, cancel, create),
  );

  /** Why Create cannot go yet, in words; null when it can. */
  const whyNot = (): string | null => {
    if (mode === 'new') {
      const named = projectName(name.value);
      if (typeof named === 'string') return name.value.trim() === '' ? 'A project needs a name' : named;
      if (!parent) return 'Choose where its folder goes';
    } else if (!folder) return 'Choose its folder';
    if (chosen.size === 0) return 'Choose where its agents run';
    if (chosen.has('orca') && !repository()) return 'Orca needs a git repository';
    return null;
  };
  const repository = (): boolean => git || (mode === 'existing' && folderRepo);

  const draw = (): void => {
    for (const one of [segNew, segOld]) {
      const on = one.dataset['mode'] === mode;
      one.classList.toggle('on', on);
      one.setAttribute('aria-checked', String(on));
      one.tabIndex = on ? 0 : -1;
    }
    name.hidden = mode !== 'new';
    const place = mode === 'new' ? parent : folder;
    // A long path is cut at its start: the folder's own name is what tells it apart.
    const shown = place ? tail(shortenPath(place, options.homeDir ?? undefined)) : null;
    where.replaceChildren(icon('folder', 12), h('span', { class: 'npj-path' }, shown ? (mode === 'new' ? `in ${shown}` : shown) : mode === 'new' ? 'Choose where…' : 'Choose a folder…'));
    where.title = place ? `${mode === 'new' ? 'Its folder goes into' : 'Its folder:'} ${shortenPath(place, options.homeDir ?? undefined)}` : mode === 'new' ? 'The folder the new project’s folder goes into' : 'The project’s folder';
    // An existing repository is one already: its box is ticked and cannot be taken off.
    const already = mode === 'existing' && folderRepo;
    gitBox.checked = already || git;
    gitBox.disabled = already || busy;
    gitRow.title = already ? 'It is a git repository' : mode === 'new' ? 'Make the new folder a git repository, with a first commit that holds no file' : 'Make it a git repository, with a first commit that holds none of its files';
    hostsEl.replaceChildren(
      ...linked().map((card) => {
        const away = card.kind !== 'connected';
        const needsRepo = card.hostId === 'orca' && !repository();
        const on = chosen.has(card.hostId);
        const box = h('button', {
          class: `npj-host${on ? ' on' : ''}`,
          type: 'button',
          title: away ? `${card.name} is not connected` : needsRepo ? 'Orca needs a git repository' : `Add it to ${card.name}`,
          dataset: { host: card.hostId },
          attrs: { role: 'checkbox', 'aria-checked': String(on), ...(away ? { 'aria-disabled': 'true' } : {}) },
          on: {
            click: () => {
              if (away || busy) return;
              if (chosen.has(card.hostId)) chosen.delete(card.hostId);
              else chosen.add(card.hostId);
              says = '';
              draw();
            },
          },
        });
        box.append(h('span', { class: 'npj-check', attrs: { 'aria-hidden': 'true' } }, on ? icon('check', 10) : null));
        if (card.mark) box.append(h('img', { class: 'npj-mark', attrs: { alt: '', src: card.mark, width: '14', height: '14', draggable: 'false' } }));
        box.append(h('span', { class: 'npj-host-name' }, card.name));
        return box;
      }),
    );
    if (linked().length === 0) hostsEl.append(h('p', { class: 'npj-hint' }, 'Link T3 Code or Orca in Settings › Agents first'));
    const why = whyNot();
    create.disabled = busy || why !== null;
    create.textContent = busy ? 'Creating…' : 'Create';
    // What stops it, once something was typed or chosen; a refusal of main's stands until the next change.
    saidEl.textContent = says !== '' ? says : why !== null && (name.value !== '' || mode === 'existing') ? why : '';
  };

  const setMode = (next: 'new' | 'existing'): void => {
    if (busy || next === mode) return;
    mode = next;
    says = '';
    draw();
    (mode === 'new' ? name : where).focus();
  };
  const pick = async (purpose: 'folder' | 'parent'): Promise<void> => {
    if (busy) return;
    try {
      const got = await api.invoke('project:pick-folder', { purpose });
      if (!got.path) return;
      if (purpose === 'parent') parent = got.path;
      else {
        folder = got.path;
        folderRepo = got.repository;
        // A folder that is no repository is not made one unless asked.
        if (!folderRepo) git = false;
      }
      says = '';
    } catch (error) {
      says = words(error);
    }
    draw();
  };
  const submit = async (): Promise<void> => {
    if (busy || whyNot() !== null) return;
    busy = true;
    says = '';
    draw();
    try {
      const made = await api.invoke('project:new', {
        ...(mode === 'new' ? { name: name.value.trim(), parent: parent! } : { folder: folder! }),
        git: mode === 'existing' && folderRepo ? false : git,
        hostIds: [...chosen],
      });
      busy = false;
      if (made.added.length === 0 || made.failed.length > 0) {
        says = made.failed.map((one) => one.says).join(' · ');
        // Made, not taken by every host: the folder stands; the card stays open on it to try again.
        mode = 'existing';
        folder = made.root;
        folderRepo = git || folderRepo;
        if (made.added.length > 0) options.made?.({ root: made.root, added: made.added });
        draw();
        return;
      }
      options.made?.({ root: made.root, added: made.added });
      close();
    } catch (error) {
      busy = false;
      says = words(error);
      draw();
    }
  };
  const close = (): void => {
    if (open?.el !== el) return;
    open = null;
    el.remove();
    options.closed?.();
    options.back()?.focus({ preventScroll: true });
  };

  name.addEventListener('input', () => {
    says = '';
    draw();
  });
  name.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void submit();
  });
  gitBox.addEventListener('change', () => {
    git = gitBox.checked;
    says = '';
    draw();
  });
  // ← → walk the two ways of its folder, as a radio group.
  modes.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setMode(mode === 'new' ? 'existing' : 'new');
    (mode === 'new' ? segNew : segOld).focus();
  });
  // Escape is the card's (a covering page closes on any Escape that reaches the document).
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  open = { el, close };
  options.host.appendChild(el);
  draw();
  // Under the host's Agents rule when there is room, else above it, inside the sidebar.
  const box = options.host.getBoundingClientRect();
  const anchor = options.anchor()?.getBoundingClientRect() ?? null;
  const height = el.offsetHeight;
  const top = anchor ? (anchor.bottom + 6 + height <= box.bottom - 8 ? anchor.bottom + 6 : anchor.top - 6 - height) - box.top : 48;
  el.style.top = `${Math.round(Math.max(8, Math.min(top, box.height - height - 8)))}px`;
  name.focus();
  requestAnimationFrame(() => el.classList.add('shown'));
}

/** A path of more than three parts as its last two after an ellipsis. */
function tail(shown: string): string {
  const parts = shown.split('/').filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : shown;
}

function words(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
