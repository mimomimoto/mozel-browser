// The dashboard's one place to add from (shared/dash-gallery.ts): a card over the board, opened by the + button or a
// double-click on an empty cell (then aimed at that cell), with three tabs.
// Widgets: every widget there is, Mozel's own, the ready-made ones and the user's own, each card the widget itself drawn
// small (with what it reads when it is on the board, else sample values: dash-mini.ts); a press on a card adds it (to the
// first free place, or the cell the panel was opened on), a drag puts it on any cell, and one of Mozel's own already on
// the board is shown instead. Make: New Widget… (words to the AI), Note…, Links…, Stocks…, each with a picture of what
// it makes. Boards: the whole-board presets and the user's own, each the board drawn small; Apply puts it in place of
// the board (the board before stays as "Your last board", and Undo puts it back). Mozel's own are hidden, the user's
// own deleted; both come back by Undo, the hidden ones by Show Hidden too. Drawn in the dashboard's style, once when it
// opens and again only when the gallery itself changes.

import type { DashStyle } from '../../shared/dash-styles.ts';
import type { GalleryView } from '../../shared/dash-gallery.ts';
import { BOARD_PRESETS, boardOfPreset, CATALOG, LAST_BOARD } from '../../shared/dash-gallery.ts';
import { SIZE_NAMES } from '../../shared/dash-grid.ts';
import { LAUNCHER_ID, type WidgetSpec, type WidgetState } from '../../shared/widgets.ts';
import { h, icon } from '../lib/dom.ts';
import { boardMiniature, miniature, type MiniPart } from './dash-mini.ts';

export type Shelf = 'widgets' | 'make' | 'boards';
export type MakeKind = 'make' | 'note' | 'links' | 'stocks';

export interface AddActions {
  apply: (id: string, name: string) => void;
  add: (id: string) => void;
  /** A ticker's card: its maker card, with the entry's symbols and source. */
  addStocks: (id: string) => void;
  /** A widget's card pressed (not on a button): past a few points it is carried onto the board. */
  pick: (id: string, event: PointerEvent) => void;
  /** One of Mozel's own that is on the board already: the part on the board is shown (flashed), nothing is added. */
  show: (id: string) => void;
  /** A card of Make: its maker card, where the panel was. */
  make: (kind: MakeKind) => void;
  remove: (id: string, name: string, mine: boolean) => void;
  showHidden: () => void;
  close: () => void;
  shelf: (shelf: Shelf) => void;
}

/** What the pictures are drawn with: the board's style, and what each widget on the board read last. */
export interface AddLook {
  style: DashStyle;
  states: Readonly<Record<string, WidgetState>>;
  /** Where a press adds, in words ("column 3, row 5"), when the panel was opened on a cell. */
  aim: string | null;
}

/** The widget a card stands for: the user's own from the view, else the catalogue's. */
function specOf(one: GalleryView['widgets'][number]): WidgetSpec | null {
  return one.spec ?? CATALOG.find((entry) => entry.id === one.id)?.spec ?? null;
}

/** The parts of a board card to draw small: Mozel's preset as it would be put on the board, the user's own as saved. */
function partsOf(one: GalleryView['boards'][number]): MiniPart[] {
  const preset = BOARD_PRESETS.find((p) => p.id === one.id);
  if (preset && !one.mine) {
    let n = 0;
    const board = boardOfPreset(preset, () => `w-x-${(n += 1)}`);
    return board.order.map((id) => (id === LAUNCHER_ID ? { id, size: board.launcher.size, spec: null } : { id, size: board.widgets.find((w) => w.id === id)!.layout.size, spec: board.widgets.find((w) => w.id === id)! }));
  }
  return one.parts.map((part) => ({ id: part.id, size: part.size, spec: part.spec ?? null }));
}

/** The four makers: what each makes, in a line, and the catalogue widget whose picture shows it (New Widget… has none). */
const MAKERS: ReadonlyArray<{ kind: MakeKind; name: string; line: string; like: string | null }> = [
  { kind: 'make', name: 'New Widget…', line: 'Say what it should show; your AI makes it, and you see it before it is added', like: null },
  { kind: 'note', name: 'Note…', line: 'Your own words on the board', like: 't-focus' },
  { kind: 'links', name: 'Links…', line: 'Addresses you open often', like: 't-reading' },
  { kind: 'stocks', name: 'Stocks…', line: 'The prices of the symbols you choose', like: 't-stocks' },
];

export class AddPanel {
  readonly el: HTMLElement;
  private readonly actions: AddActions;
  private readonly body: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly aimEl: HTMLElement;
  private readonly tabs: HTMLButtonElement[];
  private shelf: Shelf;
  private sig = '';
  private view: GalleryView | null = null;
  private look: AddLook;

  constructor(actions: AddActions, shelf: Shelf, look: AddLook) {
    this.actions = actions;
    this.shelf = shelf;
    this.look = look;
    const tab = (which: Shelf, words: string): HTMLButtonElement =>
      h('button', { class: 'dgl-tab', type: 'button', dataset: { part: `shelf-${which}` }, attrs: { role: 'tab', 'aria-controls': 'dgl-shelf' }, on: { click: () => this.setShelf(which, true) } }, words);
    this.tabs = [tab('widgets', 'Widgets'), tab('make', 'Make'), tab('boards', 'Boards')];
    this.body = h('div', { class: 'dgl-body', id: 'dgl-shelf', attrs: { role: 'tabpanel' } });
    this.foot = h('div', { class: 'dgl-foot' });
    this.aimEl = h('span', { class: 'dgl-aim' }, look.aim ? `Adds on ${look.aim}` : '');
    this.aimEl.hidden = !look.aim;
    this.el = h(
      'div',
      { class: 'dash-gallery', attrs: { role: 'dialog', 'aria-label': 'Add' } },
      h('div', { class: 'dgl-head' }, h('h2', { class: 'dgl-title' }, 'Add'), h('div', { class: 'dgl-tabs', attrs: { role: 'tablist', 'aria-label': 'What to add' } }, ...this.tabs), this.aimEl, h('span', { class: 'spacer' }), h('button', { class: 'iconbtn sm dgl-close', type: 'button', title: 'Close', dataset: { part: 'gallery-close' }, on: { click: () => actions.close() } }, icon('x', 12))),
      this.body,
      this.foot,
    );
    // ← → between the tabs, as a tab list does.
    this.el.querySelector('.dgl-tabs')!.addEventListener('keydown', (event) => {
      const key = (event as KeyboardEvent).key;
      if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
      event.preventDefault();
      const order: Shelf[] = ['widgets', 'make', 'boards'];
      const next = order[(order.indexOf(this.shelf) + (key === 'ArrowRight' ? 1 : order.length - 1)) % order.length]!;
      this.setShelf(next, true);
      this.tabs[order.indexOf(next)]!.focus();
    });
  }

  /** The tab in sight: drawn at once (a tab is a choice, not a move). */
  setShelf(shelf: Shelf, told = false): void {
    if (this.shelf !== shelf) {
      this.shelf = shelf;
      this.sig = '';
      if (this.view) this.update(this.view);
    }
    if (told) this.actions.shelf(shelf);
  }

  /** The style and the widgets' states the pictures are drawn with (taken at the next drawing; nothing is drawn again for them). */
  setLook(look: AddLook): void {
    const restyle = look.style !== this.look.style;
    this.look = look;
    if (restyle && this.view) {
      this.sig = '';
      this.update(this.view);
    }
  }

  /** Drawn from main's view of the gallery, again only when it changed; the keyboard stays on the part it was on. */
  update(view: GalleryView): void {
    this.view = view;
    const sig = JSON.stringify([this.shelf, view]);
    if (sig === this.sig) return;
    this.sig = sig;
    const focused = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? (document.activeElement.dataset['part'] ?? null) : null;
    const order: Shelf[] = ['widgets', 'make', 'boards'];
    this.tabs.forEach((tab, i) => {
      const on = order[i] === this.shelf;
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    });
    const hidden = this.shelf === 'boards' ? view.boards.filter((one) => one.hidden).length : this.shelf === 'widgets' ? view.widgets.filter((one) => one.hidden).length : 0;
    if (this.shelf === 'boards') this.body.replaceChildren(h('div', { class: 'dgl-grid boards' }, ...view.boards.filter((one) => !one.hidden).map((one) => this.boardCard(one))));
    else if (this.shelf === 'widgets') this.body.replaceChildren(h('div', { class: 'dgl-grid widgets' }, ...view.widgets.filter((one) => !one.hidden).map((one) => this.widgetCard(one))));
    else this.body.replaceChildren(h('div', { class: 'dgl-grid make' }, ...MAKERS.map((one) => this.makeCard(one))));
    this.drawFoot(hidden);
    if (focused) {
      const again = this.el.querySelector<HTMLElement>(`[data-part="${CSS.escape(focused)}"]`);
      (again ?? this.tabs[order.indexOf(this.shelf)]!).focus({ preventScroll: true });
    }
  }

  private boardCard(one: GalleryView['boards'][number]): HTMLElement {
    const last = one.id === LAST_BOARD;
    const name = last ? 'Your last board' : one.name;
    const line = last ? one.name : one.line;
    return h(
      'article',
      { class: `dgl-card board${one.mine ? ' mine' : ''}${last ? ' last' : ''}`, dataset: { preset: one.id }, attrs: { 'aria-label': name } },
      boardMiniature(partsOf(one), this.look.style, 236),
      h('div', { class: 'dgl-words' }, h('h3', { class: 'dgl-name' }, last ? icon('undo', 12) : null, h('span', {}, name)), h('p', { class: 'dgl-line' }, line)),
      h(
        'div',
        { class: 'dgl-acts' },
        h('button', { class: 'btn sm primary dgl-apply', type: 'button', dataset: { part: `apply-${one.id}` }, title: last ? 'Put the board you had before back' : `Put “${name}” in place of this board (you can undo it)`, on: { click: () => this.actions.apply(one.id, name) } }, last ? 'Put Back' : 'Apply'),
        last ? null : h('button', { class: 'btn sm ghost dgl-remove', type: 'button', dataset: { part: `remove-${one.id}` }, title: one.mine ? `Delete “${name}”` : `Hide “${name}”`, on: { click: () => this.actions.remove(one.id, name, one.mine) } }, one.mine ? 'Delete' : 'Hide'),
      ),
    );
  }

  private widgetCard(one: GalleryView['widgets'][number]): HTMLElement {
    const add = one.onBoard ? () => this.actions.show(one.id) : () => (one.stocks ? this.actions.addStocks(one.id) : this.actions.add(one.id));
    const spec = specOf(one);
    const picture = spec ? miniature(spec, one.size, this.look.style, { width: 222, height: 168, scale: 0.55 }, one.onBoard ? this.look.states[one.id] : undefined) : null;
    const card = h(
      'article',
      { class: `dgl-card widget can-carry${one.mine ? ' mine' : ''}${one.onBoard ? ' on-board' : ''}`, dataset: { preset: one.id }, attrs: { 'aria-label': one.name } },
      h('div', { class: 'dgl-pic' }, picture?.el ?? null, picture?.sample ? h('span', { class: 'dgl-tag' }, 'Sample') : null),
      h('div', { class: 'dgl-words' }, h('h3', { class: 'dgl-name' }, h('span', {}, one.name), h('em', { class: 'dgl-size' }, SIZE_NAMES[one.size])), h('p', { class: 'dgl-line' }, one.line)),
      h(
        'div',
        { class: 'dgl-acts' },
        h('button', { class: `btn sm ${one.onBoard ? 'ghost' : 'primary'} dgl-add`, type: 'button', dataset: { part: `add-${one.id}` }, title: one.onBoard ? 'It is on the board already: show it' : `Add “${one.name}” to the board, or drag the card onto a cell`, on: { click: add } }, one.onBoard ? 'On the Board' : one.stocks ? 'Add…' : 'Add'),
        h('button', { class: 'btn sm ghost dgl-remove', type: 'button', dataset: { part: `remove-${one.id}` }, title: one.mine ? `Delete “${one.name}”` : `Hide “${one.name}”`, on: { click: () => this.actions.remove(one.id, one.name, one.mine) } }, one.mine ? 'Delete' : 'Hide'),
      ),
    );
    // The card itself is the handle and a press on it adds (its Add is the keyboard's way): never on Hide or Delete.
    card.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('.dgl-remove')) return;
      this.actions.pick(one.id, event);
    });
    card.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button')) return;
      add();
    });
    return card;
  }

  private makeCard(one: (typeof MAKERS)[number]): HTMLElement {
    const like = one.like ? CATALOG.find((entry) => entry.id === one.like) : null;
    const drawn = like ? miniature(like.spec, 'M', this.look.style, { width: 222, height: 96, scale: 0.55 }) : null;
    const picture = drawn?.el ?? h('div', { class: 'dgl-new', attrs: { 'aria-hidden': 'true' } }, icon('plus', 18), h('span', {}, 'Yours, in words'));
    return h(
      'article',
      { class: 'dgl-card make', dataset: { maker: one.kind } },
      h('div', { class: 'dgl-pic' }, picture, drawn?.sample ? h('span', { class: 'dgl-tag' }, 'Sample') : null),
      h('div', { class: 'dgl-words' }, h('h3', { class: 'dgl-name' }, h('span', {}, one.name)), h('p', { class: 'dgl-line' }, one.line)),
      h('div', { class: 'dgl-acts' }, h('button', { class: 'btn sm primary dgl-make', type: 'button', dataset: { part: `new-${one.kind}` }, attrs: { 'aria-haspopup': 'dialog' }, on: { click: () => this.actions.make(one.kind) } }, one.kind === 'make' ? 'Describe It…' : 'Make…')),
    );
  }

  /** The foot: how to keep a widget or a board of one's own here, and what is hidden. */
  private drawFoot(hidden: number): void {
    const show = hidden > 0 ? h('button', { class: 'btn sm ghost dgl-show', type: 'button', dataset: { part: 'show-hidden' }, on: { click: () => this.actions.showHidden() } }, `Show Hidden (${hidden})`) : null;
    const hint = this.shelf === 'widgets' ? 'To keep a widget of yours here, turn it over and press Save to Widgets.' : this.shelf === 'boards' ? 'To keep this board here, choose Save Board… in the board’s menu (⋯).' : 'A Note and Links go on the board at once; New Widget… shows what your AI made before it is added.';
    this.foot.replaceChildren(h('p', { class: 'dgl-hint' }, hint), h('span', { class: 'spacer' }), show ?? '');
  }

  /** While a card is carried the panel steps aside (faded, and no press reaches it), so that every cell can be aimed at. */
  stepAside(aside: boolean): void {
    this.el.classList.toggle('dgl-aside', aside);
    this.el.inert = aside;
  }
}
