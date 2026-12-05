// The dashboard's to-do and calendar faces. Each is one element kept across every redraw of its widget: dashboard.ts
// puts it in its face's place and hands it what main sent, and it changes only the rows whose text changed, so that a
// press, focus, a rename or a new to-do being typed, an open card and the scroll position all stay where they are.
// What each shows depends on its own box (a ResizeObserver and container queries), never on the board's cells: the
// calendar's view (Next, Agenda, Day, Week) and how much a row says; a long list scrolls inside its box.
//
// To-dos: the add field on top (Return adds and keeps focus there; a day beside it and, with several lists, which
// list), then the rows by group (Overdue, Today, Upcoming, Later, No Date; a group heading only when more than one has
// rows), a round box whose target is the row's left 28 pt, the title on at most two lines, the due date in quiet words
// at the right ("2d late" in the critical ink), and its list's colour as a dot. A tick stays struck through with Undo
// for four seconds, then leaves (a press glides the rows below up, a key does not, reduced motion fades); items done
// today fold under "2 done". A row is renamed in place (double-click, or Return) and has a menu (right-click, its ⋯,
// or Shift F10): its day, Rename, Open in Reminders, Delete for Mozel's own. Up and down move between rows, Space ticks.
//
// The calendar: today's date shown in every view; one row for an event that two calendars repeat; a calendar's name
// never in a row (its colour is a 3 pt mark, its name in the tooltip and the card); a press on an event opens a small
// card in place (when, where, which calendars, its link as a tab, Open in Calendar); Escape closes it and returns focus.

import type { AgendaList } from '../../shared/eventkit.ts';
import type { CalendarShow, Item, ItemsData, Link, Size, TodoShow, WidgetSpec, WidgetState } from '../../shared/widgets.ts';
import type { AgendaBackend } from '../../shared/widget-words.ts';
import { agendaNow, dayAfter, dayOf, dueWhen, midnight, untilWords, whenOf } from '../../shared/agenda.ts';
import { h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { DURATION, EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';

/** Actions from the to-do and calendar widgets: each goes to main, which checks the row and writes it. */
export interface AgendaActions {
  backend: AgendaBackend;
  /** A to-do's box pressed: done, or not done again. */
  check: (key: string, done: boolean) => void;
  /** A row of Mozel's own list or calendar deleted (its Undo is the dashboard's line). */
  remove: (key: string, title: string) => void;
  /** Opens one of the Mac's events in Calendar. */
  openEvent: (key: string) => void;
  /** Asks macOS for access to the widget's service (macOS shows its own prompt). */
  requestAccess: () => void;
  /** Opens System Settings at the widget's privacy pane. */
  openPrivacy: () => void;
  rename?: (key: string, title: string) => void;
  due?: (key: string, due: string | null) => void;
  /** Opens one of the Mac's reminders in Reminders. */
  openTodo?: (key: string) => void;
  /** A new to-do; true when main accepted it (the field is emptied at once and gets its text back otherwise). */
  add?: (title: string, due: string | null, list: string | null) => Promise<boolean>;
  /** A new event of Mozel's own calendar: a day, and a time or the whole day. */
  addEvent?: (title: string, day: string, time: string | null) => void;
  /** Opens an event's https address as a tab. */
  openLink?: (link: Link) => void;
  /** The lists a new to-do may go to (those the widget shows), Reminders' default marked. */
  lists?: readonly AgendaList[];
}

/** What a face is drawn from, on each redraw of its widget. */
export interface FaceInput {
  spec: WidgetSpec;
  data: ItemsData;
  error: string | null;
  /** When main last reported a failed change through this widget (shown under the face), or null. */
  wrote?: number | null;
  now: number;
  agenda: AgendaActions | undefined;
}

export interface AgendaFace {
  readonly el: HTMLElement;
  update(input: FaceInput): void;
}

// ----- words ----------------------------------------------------------------------------------------------------------

const DAY = 86_400_000;
const clockFormat = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
/** A time in the locale's format, in parts: "10:45" and "PM" (or "22:45" and ""). */
function clockParts(at: number): { main: string; ap: string } {
  const parts = clockFormat.formatToParts(new Date(at));
  const ap = parts.find((part) => part.type === 'dayPeriod')?.value ?? '';
  const main = parts.filter((part) => part.type !== 'dayPeriod').map((part) => part.value).join('').trim();
  return { main, ap };
}
const clock = (at: number): string => clockFormat.format(new Date(at));
/** An end beside its start: "–11:30" when both are in the same half of the day, else "–12:30 AM". */
function endWords(start: number, end: number): string {
  const a = clockParts(start);
  const b = clockParts(end);
  return `–${b.main}${b.ap && b.ap !== a.ap ? ` ${b.ap}` : ''}`;
}
const days = (from: number, to: number): number => Math.round((midnight(to) - midnight(from)) / DAY);
const weekday = (at: number, long = false): string => new Date(at).toLocaleDateString('en-US', { weekday: long ? 'long' : 'short' });
const monthDay = (at: number): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const longDate = (at: number): string => new Date(at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** A day as a row or day heading writes it: "Today", "Tomorrow", "Yesterday", a weekday within the week, else "Nov 28". */
export function dayName(at: number, now: number): string {
  const n = days(now, at);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return weekday(at);
  return monthDay(at);
}

/** A to-do's due date, short (quiet, at the row's right) and in full (tooltip and screen reader). */
export function dueWords(item: Pick<Item, 'time' | 'allDay' | 'done'>, now: number): { words: string; says: string; late: boolean } {
  if (!item.time) return { words: '', says: 'No date', late: false };
  const at = whenOf(item.time);
  if (!Number.isFinite(at)) return { words: '', says: 'No date', late: false };
  const timed = !item.allDay && item.time.length > 10;
  const whole = timed ? `${dayName(at, now)} at ${clock(at)}` : dayName(at, now);
  if (!item.done && dueWhen(item.time, now) === 'overdue') {
    const n = days(at, now);
    const late = n >= 1 ? `${n}d late` : (() => {
      const minutes = Math.max(1, Math.round((now - at) / 60_000));
      return minutes >= 60 ? `${Math.floor(minutes / 60)}h late` : `${minutes}m late`;
    })();
    return { words: late, says: `${late}, was due ${whole}`, late: true };
  }
  return { words: timed && days(now, at) === 0 ? clock(at) : dayName(at, now), says: `Due ${whole}`, late: false };
}

/** The note beside a widget's title: how many to-dos are left. Null for other widgets. */
export function headNote(spec: WidgetSpec, state: WidgetState, now: number): string | null {
  const data = state.data;
  if (spec.view.mode !== 'todo' || !data || data.shape !== 'items' || state.access || state.ask) return null;
  const show = (spec.view.show as TodoShow | undefined) ?? 'all';
  const left = data.items.filter((item) => !item.done && inShow(item, show, now)).length;
  return left === 0 ? null : `${left} left`;
}

// ----- to-dos ---------------------------------------------------------------------------------------------------------

type Group = 'overdue' | 'today' | 'upcoming' | 'later' | 'none';
const GROUP_SAYS: Record<Group, string> = { overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', later: 'Later', none: 'No Date' };
const GROUPS: readonly Group[] = ['overdue', 'today', 'upcoming', 'later', 'none'];

function groupOf(item: Item, now: number): Group {
  const when = dueWhen(item.time, now);
  if (when === 'overdue' || when === 'today' || when === 'none') return when;
  return whenOf(item.time!) < dayAfter(now, 8) ? 'upcoming' : 'later';
}
function inShow(item: Item, show: TodoShow, now: number): boolean {
  const group = groupOf(item, now);
  return show === 'all' || group === 'overdue' || group === 'today' || (show === 'week' && group === 'upcoming');
}
/** A to-do's order in its group: its day (or moment), then main's order. */
function dueOrder(item: Item): number {
  if (!item.time) return Number.POSITIVE_INFINITY;
  const at = whenOf(item.time);
  return Number.isFinite(at) ? at + (item.allDay ? 0 : 1) : Number.POSITIVE_INFINITY;
}

/** How long a tick stays struck through, with Undo, before the row leaves. */
const TICK_KEPT_MS = 4_000;

interface TodoRow {
  el: HTMLElement;
  box: HTMLInputElement;
  title: HTMLElement;
  dot: HTMLElement;
  due: HTMLElement;
  undo: HTMLButtonElement;
  more: HTMLButtonElement;
  sig: string;
}

class TodoFace implements AgendaFace {
  readonly el: HTMLElement;
  private readonly form: HTMLFormElement;
  private readonly field: HTMLInputElement;
  private readonly dueChoice: HTMLSelectElement;
  private readonly listChoice: HTMLSelectElement;
  private readonly scroller: HTMLElement;
  private readonly list: HTMLElement;
  /** Items done in the last day, under their fold (the fold stays in place when it opens). */
  private readonly doneList: HTMLElement;
  private readonly sayEl: HTMLElement;
  private input: FaceInput | null = null;
  private readonly rows = new Map<string, TodoRow>();
  private readonly seps = new Map<string, HTMLElement>();
  private readonly fold: HTMLButtonElement;
  private readonly rest: HTMLElement;
  private readonly empty: HTMLElement;
  /** Ticked a moment ago: struck through with Undo until its timer removes it. */
  private readonly pending = new Map<string, { timer: number; at: number; place: number }>();
  private editing: { key: string; field: HTMLInputElement; was: string } | null = null;
  private cursor: string | null = null;
  private foldOpen = false;
  private menu: { el: HTMLElement; key: string; off: () => void } | null = null;
  /** True while this face moves its own rows: a blur then does not end a rename. */
  private drawing = false;
  /** The lists the list picker beside the field was built for. */
  private listsSig = '';
  /** Until when rows from main glide into place (a day changed from the row's menu). */
  private glideUntil = 0;

  constructor() {
    const keys = `tdf-keys-${(serial += 1)}`;
    this.field = h('input', { class: 'tdf-add-input', type: 'text', placeholder: 'Add a to-do…', spellcheck: false, dataset: { part: 'add' }, attrs: { 'aria-label': 'New to-do', name: 'title', autocomplete: 'off', maxlength: '300', enterkeyhint: 'done' } });
    const option = (value: string, words: string): HTMLOptionElement => {
      const one = h('option', {}, words);
      one.value = value;
      return one;
    };
    this.dueChoice = h('select', { class: 'tdf-add-due', dataset: { part: 'add-due' }, attrs: { 'aria-label': 'Due', name: 'due' } }, option('today', 'Today'), option('tomorrow', 'Tomorrow'), option('none', 'No Date'));
    this.listChoice = h('select', { class: 'tdf-add-list', hidden: true, dataset: { part: 'add-list' }, attrs: { 'aria-label': 'List', name: 'list' } });
    this.form = h('form', { class: 'tdf-add', attrs: { 'aria-label': 'Add a to-do' } }, h('span', { class: 'tdf-plus', attrs: { 'aria-hidden': 'true' } }, icon('plus', 13)), this.field, this.dueChoice, this.listChoice);
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submit();
    });
    this.field.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !event.isComposing) {
        const first = this.order()[0];
        if (first) {
          event.preventDefault();
          this.setCursor(first, true);
        }
      }
    });
    this.list = h('div', { class: 'tdf-list', role: 'list', attrs: { 'aria-label': 'To-dos', 'aria-describedby': keys } });
    this.fold = h('button', { class: 'tdf-fold', type: 'button', dataset: { part: 'fold' }, attrs: { 'aria-expanded': 'false' }, on: { click: () => this.toggleFold() } });
    this.rest = h('div', { class: 'tdf-rest' });
    this.empty = h('div', { class: 'tdf-empty' }, 'All done');
    this.doneList = h('div', { class: 'tdf-list tdf-done', role: 'list', attrs: { 'aria-label': 'Done', 'aria-describedby': keys } });
    this.scroller = h('div', { class: 'tdf-scroll', dataset: { fit: 'scroll' } }, this.empty, this.list, this.fold, this.doneList, this.rest);
    this.sayEl = h('div', { class: 'sr-only', attrs: { role: 'status', 'aria-live': 'polite' } });
    // `data-fit="scroll"`: a list that scrolls in its box, which the board's row trimming (`fitRows`) leaves whole.
    this.el = h('div', { class: 'agf tdf', dataset: { keep: 'face', fit: 'scroll' } }, this.form, this.scroller, this.sayEl, keysNote(keys, 'Up and down move between to-dos; Space ticks one; Return renames it; Shift F10 opens its menu.'));
    for (const list of [this.list, this.doneList]) {
      list.addEventListener('keydown', (event) => this.onKey(event));
      list.addEventListener('focusin', (event) => {
        const key = (event.target as HTMLElement).closest<HTMLElement>('.tdf-row')?.dataset['key'];
        if (key && key !== this.cursor) this.setCursor(key, false);
      });
    }
  }

  update(input: FaceInput): void {
    this.input = input;
    // A tick main could not apply comes back unticked: its row is no longer held.
    for (const [key, one] of this.pending) {
      const item = input.data.items.find((it) => it.key === key);
      if (!item || (!item.done && ((input.wrote ?? 0) >= one.at || Date.now() - one.at > 1_500))) this.dropPending(key);
    }
    this.form.hidden = !input.agenda || input.agenda.backend === 'none' || !input.agenda.add;
    this.drawLists(input.agenda?.lists ?? [], input.spec);
    this.el.classList.toggle('agf-faded', input.error !== null);
    const glide = this.glideUntil > Date.now();
    this.glideUntil = 0;
    this.draw(glide ? 'glide' : 'none');
  }

  // ----- the add field ---------------------------------------------------------------------------------------------

  private drawLists(lists: readonly AgendaList[], spec: WidgetSpec): void {
    const chosen = spec.sources.find((source) => source.kind === 'todos');
    const shown = chosen && chosen.kind === 'todos' && chosen.lists.length > 0 ? lists.filter((one) => chosen.lists.includes(one.id)) : lists;
    const sig = JSON.stringify(shown.map((one) => [one.id, one.title, one.default === true]));
    if (sig === this.listsSig) return;
    this.listsSig = sig;
    const before = this.listChoice.value;
    this.listChoice.replaceChildren(
      ...shown.map((one) => {
        const option = h('option', {}, one.title);
        option.value = one.id;
        return option;
      }),
    );
    this.listChoice.hidden = shown.length < 2;
    const keep = shown.find((one) => one.id === before) ?? shown.find((one) => one.default) ?? shown[0];
    if (keep) this.listChoice.value = keep.id;
  }

  private submit(): void {
    const agenda = this.input?.agenda;
    const title = this.field.value.replace(/\s+/g, ' ').trim();
    if (!agenda?.add || title === '') return;
    const now = Date.now();
    const due = this.dueChoice.value === 'today' ? dayOf(now) : this.dueChoice.value === 'tomorrow' ? dayOf(dayAfter(now, 1)) : null;
    const list = this.listChoice.hidden ? null : this.listChoice.value || null;
    this.field.value = '';
    this.say(`Added “${title}”`);
    void agenda.add(title, due, list).then((ok) => {
      if (!ok && this.field.value === '') this.field.value = title;
    });
  }

  // ----- the rows --------------------------------------------------------------------------------------------------

  /** The rows in display order: the open ones by group, then the done ones when unfolded. */
  private layout(): { groups: Array<{ group: Group; items: Item[] }>; done: Item[]; hidden: { later: number; none: number } } {
    const input = this.input!;
    const now = input.now;
    const show = (input.spec.view.show as TodoShow | undefined) ?? 'all';
    const open: Array<{ item: Item; at: number }> = [];
    const done: Item[] = [];
    const hidden = { later: 0, none: 0 };
    input.data.items.forEach((item, at) => {
      if (item.done && !this.pending.has(item.key)) done.push(item);
      else if (!inShow(item, show, now)) hidden[groupOf(item, now) === 'none' ? 'none' : 'later'] += 1;
      // A ticked row keeps its place among the open ones (main already lists it with the done ones).
      else open.push({ item, at: this.pending.get(item.key)?.place ?? at });
    });
    open.sort((a, b) => GROUPS.indexOf(groupOf(a.item, now)) - GROUPS.indexOf(groupOf(b.item, now)) || dueOrder(a.item) - dueOrder(b.item) || a.at - b.at);
    const groups: Array<{ group: Group; items: Item[] }> = [];
    for (const { item } of open) {
      const group = groupOf(item, now);
      const last = groups.at(-1);
      if (last?.group === group) last.items.push(item);
      else groups.push({ group, items: [item] });
    }
    return { groups, done, hidden };
  }

  /** The keys of the visible rows, in order (the roving cursor walks these). */
  private order(): string[] {
    return [...this.list.children, ...this.doneList.children].filter((row): row is HTMLElement => row instanceof HTMLElement && row.classList.contains('tdf-row')).map((row) => row.dataset['key']!);
  }

  private draw(motion: 'none' | 'glide'): void {
    const input = this.input;
    if (!input) return;
    // Positions before this change, for the parts that glide to their new places (pointer only).
    const before = motion === 'glide' && !prefersReducedMotion() ? this.tops() : null;
    const { groups, done, hidden } = this.layout();
    const many = groups.length > 1;
    const wanted: HTMLElement[] = [];
    const wantedDone: HTMLElement[] = [];
    const keys = new Set<string>();
    for (const { group, items } of groups) {
      if (many) wanted.push(this.sep(group, items.length));
      for (const item of items) {
        keys.add(item.key);
        wanted.push(this.row(item, many ? group : null));
      }
    }
    if (this.foldOpen)
      for (const item of done) {
        keys.add(item.key);
        wantedDone.push(this.row(item, null));
      }
    const active = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? document.activeElement : null;
    this.drawing = true;
    try {
      for (const [key, row] of this.rows)
        if (!keys.has(key)) {
          if (this.editing?.key === key) this.endRename(false);
          row.el.remove();
          this.rows.delete(key);
        }
      for (const [list, nodes] of [[this.list, wanted], [this.doneList, wantedDone]] as const) {
        for (const child of [...list.children]) if (!nodes.includes(child as HTMLElement)) child.remove();
        let cursor: Element | null = list.firstElementChild;
        for (const node of nodes) {
          if (node === cursor) cursor = cursor.nextElementSibling;
          else list.insertBefore(node, cursor);
        }
      }
    } finally {
      this.drawing = false;
    }
    // A focused row that moved lost focus: give it back (a removed row hands it to the row now in its place).
    if (active && active.isConnected && document.activeElement !== active) active.focus({ preventScroll: true });
    const openCount = groups.reduce((n, one) => n + one.items.length, 0);
    this.empty.hidden = openCount > 0;
    this.fold.hidden = done.length === 0;
    this.fold.replaceChildren(icon('chevron', 11), h('span', {}, `${done.length} done`));
    this.fold.setAttribute('aria-expanded', String(this.foldOpen));
    this.fold.title = this.foldOpen ? 'Hide what was done in the last day' : 'Show what was done in the last day';
    const restWords = [hidden.later > 0 ? `${hidden.later} later` : '', hidden.none > 0 ? `${hidden.none} with no date` : ''].filter(Boolean).join(', ');
    this.rest.hidden = restWords === '';
    this.rest.textContent = restWords ? `Not shown: ${restWords}` : '';
    const order = this.order();
    if (this.cursor === null || !order.includes(this.cursor)) this.setCursor(order[0] ?? null, false);
    if (before) this.glide(before);
  }

  private sep(group: Group, count: number): HTMLElement {
    let el = this.seps.get(group);
    if (!el) {
      el = h('div', { class: `tdf-sep ${group}`, attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'tdf-sep-name' }, GROUP_SAYS[group]), h('span', { class: 'tdf-sep-count' }));
      this.seps.set(group, el);
    }
    el.querySelector('.tdf-sep-count')!.textContent = String(count);
    return el;
  }

  private row(item: Item, group: Group | null): HTMLElement {
    const now = this.input!.now;
    const pending = this.pending.has(item.key);
    const due = item.done ? { words: '', says: 'Done', late: false } : dueWords(item, now);
    // Under its group heading, a day the heading already says is not repeated (a time of day is): the stylesheet hides it,
    // and shows it where the box is too short for headings.
    const same = group === 'today' && due.words === 'Today';
    const words = due.words;
    const agenda = this.input!.agenda;
    const sig = JSON.stringify([item.title, item.subtitle, item.color, words, same, due.says, due.late, item.done === true, pending, !!agenda?.rename]);
    let row = this.rows.get(item.key);
    if (!row) row = this.makeRow(item.key);
    if (row.sig !== sig) {
      row.sig = sig;
      const ticked = item.done === true || pending;
      row.box.checked = ticked;
      row.box.setAttribute('aria-label', item.title);
      row.box.setAttribute('aria-description', [pending ? 'Done; Undo for a few seconds' : due.says, item.subtitle ? `in ${item.subtitle}` : ''].filter(Boolean).join(', '));
      if (this.editing?.key !== item.key) row.title.textContent = item.title;
      row.el.title = [item.title, item.subtitle, pending ? 'Done' : due.says].filter(Boolean).join(' · ');
      row.el.classList.toggle('done', ticked);
      row.el.classList.toggle('pending', pending);
      row.el.classList.toggle('late', due.late);
      row.dot.hidden = !item.color;
      if (item.color) row.dot.style.setProperty('--dot', item.color);
      row.due.textContent = pending ? '' : words;
      row.due.hidden = pending || words === '';
      row.due.classList.toggle('same', same);
      row.undo.hidden = !pending;
      row.more.title = `More for “${item.title}”`;
      row.more.setAttribute('aria-label', `More for “${item.title}”`);
    }
    return row.el;
  }

  private makeRow(key: string): TodoRow {
    const box = h('input', { class: 'tdf-box', type: 'checkbox', tabIndex: -1, dataset: { part: `check-${key}` } });
    box.addEventListener('change', () => this.tick(key, box.checked));
    // The left 28 pt of the row is the box's target; the title is not (pressing it to read ticks nothing).
    const hit = h('label', { class: 'tdf-hit' }, box);
    const title = h('span', { class: 'tdf-title' });
    title.addEventListener('dblclick', (event) => {
      event.preventDefault();
      this.startRename(key);
    });
    title.addEventListener('click', () => this.setCursor(key, true));
    const dot = h('i', { class: 'tdf-dot', attrs: { 'aria-hidden': 'true' } });
    const due = h('span', { class: 'tdf-due' });
    const undo = h('button', { class: 'tdf-undo', type: 'button', hidden: true, dataset: { part: `undo-${key}` }, on: { click: () => this.undo(key) } }, 'Undo');
    const more = h('button', { class: 'iconbtn sm tdf-more', type: 'button', tabIndex: -1, attrs: { 'aria-haspopup': 'menu' }, on: { click: () => this.openMenu(key, more) } }, icon('more', 14));
    const el = h('div', { class: 'tdf-row', role: 'listitem', dataset: { key } }, hit, title, h('span', { class: 'tdf-side' }, dot, due, undo), more);
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.openMenu(key, more, { x: event.clientX, y: event.clientY });
    });
    const row: TodoRow = { el, box, title, dot, due, undo, more, sig: '' };
    this.rows.set(key, row);
    return row;
  }

  private item(key: string): Item | undefined {
    return this.input?.data.items.find((one) => one.key === key);
  }

  private setCursor(key: string | null, focus: boolean): void {
    this.cursor = key;
    for (const [one, row] of this.rows) row.box.tabIndex = one === key ? 0 : -1;
    if (focus && key) this.rows.get(key)?.box.focus({ preventScroll: false });
  }

  // ----- ticks -----------------------------------------------------------------------------------------------------

  private tick(key: string, done: boolean): void {
    const agenda = this.input?.agenda;
    const item = this.item(key);
    if (!agenda || !item) return;
    // A press glides the rows below up when it leaves; a key moves them at once.
    const glide = !keyboardDriven();
    agenda.check(key, done);
    if (done) {
      this.dropPending(key);
      const timer = window.setTimeout(() => this.leave(key, glide), TICK_KEPT_MS);
      const place = (this.input?.data.items.findIndex((one) => one.key === key) ?? 0) - 0.5;
      this.pending.set(key, { timer, at: Date.now(), place });
      this.say(`Done: ${item.title}. Undo is beside it for a few seconds.`);
    } else {
      this.dropPending(key);
      this.say(`Not done: ${item.title}`);
    }
    this.draw('none');
  }

  private undo(key: string): void {
    const item = this.item(key);
    const hadFocus = this.rows.get(key)?.el.contains(document.activeElement) ?? false;
    this.dropPending(key);
    this.input?.agenda?.check(key, false);
    if (item) this.say(`Not done: ${item.title}`);
    this.draw('none');
    if (hadFocus) this.setCursor(key, true);
  }

  private dropPending(key: string): void {
    const one = this.pending.get(key);
    if (one) window.clearTimeout(one.timer);
    this.pending.delete(key);
  }

  /** A tick's four seconds are up: the row moves to the fold and the rows below close up. */
  private leave(key: string, glide: boolean): void {
    if (!this.pending.has(key)) return;
    const row = this.rows.get(key);
    const hadFocus = row?.el.contains(document.activeElement) ?? false;
    const order = this.order();
    const at = order.indexOf(key);
    const finish = (): void => {
      this.pending.delete(key);
      this.draw(glide ? 'glide' : 'none');
      if (hadFocus) {
        const next = this.order();
        this.setCursor(next[Math.min(at, next.length - 1)] ?? null, true);
        if (next.length === 0) this.field.focus({ preventScroll: true });
      }
    };
    // A key: it goes at once. A press: it fades out, then the rows below glide up (reduced motion: the fade only).
    if (!row || !row.el.isConnected || !glide) return finish();
    const fade = row.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.fast, easing: 'ease-out', fill: 'forwards' });
    const done = (): void => {
      finish();
      fade.cancel();
    };
    void fade.finished.then(done, done);
  }

  /** Every row's top before a change, so the ones that move can glide. */
  private tops(): Map<HTMLElement, number> {
    const tops = new Map<HTMLElement, number>();
    for (const el of [...this.list.children, ...this.doneList.children]) tops.set(el as HTMLElement, (el as HTMLElement).offsetTop);
    for (const el of [this.fold, this.rest]) tops.set(el, el.offsetTop);
    return tops;
  }

  private glide(before: Map<HTMLElement, number>): void {
    for (const [el, top] of before) {
      if (!el.isConnected || el.hidden) continue;
      const delta = top - el.offsetTop;
      if (Math.abs(delta) < 1) continue;
      el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], { duration: DURATION.base, easing: EASE_OUT });
    }
  }

  private toggleFold(): void {
    this.foldOpen = !this.foldOpen;
    this.draw(keyboardDriven() ? 'none' : 'glide');
  }

  // ----- keys ------------------------------------------------------------------------------------------------------

  private onKey(event: KeyboardEvent): void {
    if (this.editing || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>('.tdf-row');
    const key = row?.dataset['key'];
    if (!key) return;
    const order = this.order();
    const at = order.indexOf(key);
    const move = (to: number): void => {
      event.preventDefault();
      const next = order[Math.max(0, Math.min(order.length - 1, to))];
      if (next) this.setCursor(next, true);
    };
    if (event.key === 'ArrowDown' && !event.shiftKey) return move(at + 1);
    if (event.key === 'ArrowUp' && !event.shiftKey) {
      if (at === 0 && !this.form.hidden) {
        event.preventDefault();
        this.field.focus();
        return;
      }
      return move(at - 1);
    }
    if (event.key === 'Home') return move(0);
    if (event.key === 'End') return move(order.length - 1);
    if (event.key === 'Enter' && (event.target as HTMLElement).classList.contains('tdf-box')) {
      event.preventDefault();
      this.startRename(key);
      return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const more = this.rows.get(key)?.more;
      if (more) this.openMenu(key, more);
    }
  }

  // ----- rename ----------------------------------------------------------------------------------------------------

  private startRename(key: string): void {
    const row = this.rows.get(key);
    const item = this.item(key);
    if (!row || !item || !this.input?.agenda?.rename || item.done) return;
    if (this.editing) this.endRename(true);
    this.closeMenu(false);
    const field = h('input', { class: 'tdf-rename', type: 'text', value: item.title, spellcheck: false, dataset: { part: `rename-${key}` }, attrs: { 'aria-label': `Rename “${item.title}”`, maxlength: '300', autocomplete: 'off' } });
    field.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.endRename(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.endRename(false);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') event.stopPropagation();
    });
    // Leaving the field saves it (as Reminders does); a blur caused by this face moving its own rows does not.
    field.addEventListener('blur', () => {
      if (!this.drawing && this.editing?.field === field) this.endRename(true, false);
    });
    this.editing = { key, field, was: item.title };
    row.title.hidden = true;
    row.title.after(field);
    row.el.classList.add('renaming');
    field.focus();
    field.select();
  }

  private endRename(write: boolean, refocus = true): void {
    const editing = this.editing;
    if (!editing) return;
    this.editing = null;
    const row = this.rows.get(editing.key);
    const words = editing.field.value.replace(/\s+/g, ' ').trim();
    const hadFocus = document.activeElement === editing.field;
    editing.field.remove();
    if (row) {
      row.title.hidden = false;
      row.el.classList.remove('renaming');
    }
    if (write && words !== '' && words !== editing.was) {
      if (row) row.title.textContent = words;
      this.input?.agenda?.rename?.(editing.key, words);
      this.say(`Renamed to “${words}”`);
    }
    if (refocus && hadFocus) this.setCursor(editing.key, true);
  }

  // ----- the row's menu --------------------------------------------------------------------------------------------

  private openMenu(key: string, from: HTMLElement, at?: { x: number; y: number }): void {
    const item = this.item(key);
    const agenda = this.input?.agenda;
    if (!item || !agenda) return;
    this.closeMenu(false);
    const now = Date.now();
    const current = item.time ? dayOf(whenOf(item.time)) : null;
    const choices: Array<[string, string | null, string]> = [
      ['Due Today', dayOf(now), ''],
      ['Due Tomorrow', dayOf(dayAfter(now, 1)), weekday(dayAfter(now, 1))],
      ['Due Next Week', dayOf(dayAfter(now, 7)), monthDay(dayAfter(now, 7))],
      ['No Date', null, ''],
    ];
    const pick = (fn: () => void): (() => void) => () => {
      this.closeMenu(false);
      fn();
    };
    const entry = (words: string, run: () => void, part: string, extra: { checked?: boolean; note?: string; danger?: boolean } = {}): HTMLElement =>
      h('button', { class: `tdf-menu-row${extra.danger ? ' danger' : ''}`, type: 'button', role: extra.checked === undefined ? 'menuitem' : 'menuitemradio', tabIndex: -1, dataset: { part }, attrs: extra.checked === undefined ? {} : { 'aria-checked': String(extra.checked) }, on: { click: pick(run) } }, h('span', { class: 'tdf-menu-mark', attrs: { 'aria-hidden': 'true' } }, extra.checked ? icon('check', 12) : null), h('span', { class: 'tdf-menu-words' }, words), extra.note ? h('span', { class: 'tdf-menu-note' }, extra.note) : null);
    const rows: HTMLElement[] = [];
    if (agenda.due && !item.done)
      for (const [words, day, note] of choices) rows.push(entry(words, () => this.setDue(key, day), `due-${day ?? 'none'}`, { checked: current === day, ...(note ? { note } : {}) }));
    if (rows.length > 0) rows.push(h('div', { class: 'tdf-menu-sep', role: 'separator' }));
    if (agenda.rename && !item.done) rows.push(entry('Rename', () => this.startRename(key), 'rename'));
    if (agenda.backend === 'eventkit' && !item.own && agenda.openTodo) rows.push(entry('Open in Reminders', () => agenda.openTodo!(key), 'open-reminders'));
    if (item.own) rows.push(entry('Delete', () => agenda.remove(key, item.title), 'delete', { danger: true }));
    if (rows.length === 0) return;
    const menu = h('div', { class: 'tdf-menu', role: 'menu', attrs: { 'aria-label': item.title } }, ...rows);
    menu.addEventListener('keydown', (event) => {
      const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
      const here = items.indexOf(event.target as HTMLElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        const to = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (here + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[to]?.focus();
      } else if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
        }
        this.closeMenu(true);
      }
    });
    this.el.append(menu);
    // Where it was opened: under the ⋯, or at the pointer; inside the face, flipped up when there is no room below.
    const box = this.el.getBoundingClientRect();
    const anchor = from.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const x = at ? at.x - box.left : anchor.right - box.left - width;
    const below = at ? at.y - box.top : anchor.bottom - box.top + 2;
    const top = below + height <= box.height - 4 ? below : Math.max(4, (at ? at.y - box.top : anchor.top - box.top - 2) - height);
    menu.style.left = `${Math.max(4, Math.min(box.width - width - 4, x))}px`;
    menu.style.top = `${top}px`;
    if (!keyboardDriven() && !prefersReducedMotion()) menu.animate([{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: EASE_OUT });
    const outside = (event: PointerEvent): void => {
      if (!menu.contains(event.target as Node)) this.closeMenu(false);
    };
    document.addEventListener('pointerdown', outside, true);
    menu.addEventListener('focusout', (event) => {
      if (!menu.contains(event.relatedTarget as Node | null) && event.relatedTarget !== null) this.closeMenu(false);
    });
    this.menu = { el: menu, key, off: () => document.removeEventListener('pointerdown', outside, true) };
    from.setAttribute('aria-expanded', 'true');
    (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus({ preventScroll: true });
  }

  private closeMenu(refocus: boolean): void {
    const menu = this.menu;
    if (!menu) return;
    this.menu = null;
    menu.off();
    const row = this.rows.get(menu.key);
    row?.more.setAttribute('aria-expanded', 'false');
    const hadFocus = menu.el.contains(document.activeElement);
    menu.el.remove();
    if (refocus || hadFocus) this.setCursor(menu.key, true);
  }

  private setDue(key: string, day: string | null): void {
    const item = this.item(key);
    // The row moves to its new group when main confirms: a press glides it there, a key does not.
    this.glideUntil = keyboardDriven() ? 0 : Date.now() + 2_000;
    this.input?.agenda?.due?.(key, day);
    if (item) this.say(day === null ? `“${item.title}” has no date now` : `“${item.title}” is due ${dayName(whenOf(day), Date.now())}`);
  }

  private say(words: string): void {
    this.sayEl.textContent = words;
  }
}

// ----- the calendar -------------------------------------------------------------------------------------------------

type CalView = 'next' | 'agenda' | 'day' | 'week';

/** The view a box of this size shows (Auto): short, the next event; wide, the week; tall, the day; else the agenda. */
export function viewFor(width: number, height: number): CalView {
  if (height < 128) return 'next';
  if (width >= 700 && height >= 190) return 'week';
  if (height >= 400) return 'day';
  return 'agenda';
}

interface Ev {
  item: Item;
  start: number;
  end: number;
  allDay: boolean;
  automation: boolean;
}

function eventsOf(items: readonly Item[]): Ev[] {
  const out: Ev[] = [];
  for (const item of items) {
    if (!item.time) continue;
    const start = Date.parse(item.time);
    if (!Number.isFinite(start)) continue;
    const end = item.end ? Date.parse(item.end) : start;
    out.push({ item, start, end: Number.isFinite(end) ? end : start, allDay: item.allDay === true, automation: item.sign === 'automation' });
  }
  return out;
}

/** A day's events (by its midnight): all-day ones that cover it, timed ones that start on it (today: also those still running). */
function ofDay(events: readonly Ev[], day: number, today: number): Ev[] {
  const next = dayAfter(day, 1);
  return events
    .filter((one) => (one.allDay ? one.start < next && one.end > day : (one.start >= day && one.start < next) || (day === today && one.start < day && one.end > day)))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
}

class CalendarFace implements AgendaFace {
  readonly el: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly addButton: HTMLButtonElement;
  private input: FaceInput | null = null;
  private box = { w: 0, h: 0 };
  private drawn = '';
  private view: CalView = 'agenda';
  /**
   * While a button is held in the face, a redraw waits (a row redrawn under the pointer loses the press); a press whose
   * release is never seen (outside the window) holds it for two seconds at most.
   */
  private held = false;
  private heldAt = 0;
  private waiting = false;
  private card: { el: HTMLElement; key: string | null; off: () => void; from: () => HTMLElement | null } | null = null;
  private cursor: string | null = null;
  private readonly keysId: string;

  constructor() {
    const keys = `cal-keys-${(serial += 1)}`;
    this.keysId = keys;
    this.stage = h('div', { class: 'cal-stage' });
    this.addButton = h('button', { class: 'iconbtn sm cal-add', type: 'button', hidden: true, title: 'New Event', dataset: { part: 'new-event' }, attrs: { 'aria-haspopup': 'dialog' }, on: { click: () => this.openAdd() } }, icon('plus', 13));
    this.el = h('div', { class: 'agf cal', dataset: { keep: 'face', fit: 'scroll' } }, this.stage, this.addButton, keysNote(keys, 'Up and down move between events; Return opens one; Escape closes it.'));
    this.el.addEventListener('pointerdown', () => {
      this.held = true;
      this.heldAt = Date.now();
    });
    const release = (): void => {
      if (!this.held) return;
      this.held = false;
      if (this.waiting) {
        this.waiting = false;
        requestAnimationFrame(() => this.draw());
      }
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    this.stage.addEventListener('keydown', (event) => this.onKey(event));
    this.stage.addEventListener('focusin', (event) => {
      const key = (event.target as HTMLElement).closest<HTMLElement>('.cal-ev')?.dataset['key'];
      if (key) this.setCursor(key, false);
    });
    new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || !this.el.isConnected) return;
      this.box = { w: Math.round(rect.width), h: Math.round(rect.height) };
      this.draw();
      // An open card stays open while the widget is resized (by an edge on the free board): it is placed again in the new
      // box, beside its event where the new view draws it.
      if (this.card) this.placeCard(this.card.el, this.card.from());
    }).observe(this.el);
  }

  update(input: FaceInput): void {
    this.input = input;
    this.addButton.hidden = !(input.agenda?.backend === 'own' && input.agenda.addEvent);
    this.el.classList.toggle('with-add', !this.addButton.hidden);
    this.el.classList.toggle('agf-faded', input.error !== null);
    this.draw();
  }

  private chosen(): CalView {
    const show = (this.input?.spec.view.show as CalendarShow | undefined) ?? 'auto';
    return show === 'auto' ? viewFor(this.box.w || 534, this.box.h || 266) : show;
  }

  private draw(): void {
    const input = this.input;
    if (!input) return;
    const view = this.chosen();
    const minute = Math.floor(input.now / 60_000);
    // The day view's hours follow its height; the others lay out by their stylesheet.
    const sig = JSON.stringify([view, minute, view === 'day' ? this.box.h : 0, input.data.items, input.agenda?.backend ?? 'none']);
    if (sig === this.drawn) return;
    if (this.held && Date.now() - this.heldAt < 2_000) {
      this.waiting = true;
      return;
    }
    this.drawn = sig;
    const scroller = this.stage.querySelector<HTMLElement>('.cal-scroll');
    const scrolled = scroller && this.view === view ? scroller.scrollTop : null;
    const focused = document.activeElement instanceof HTMLElement && this.stage.contains(document.activeElement) ? (document.activeElement.closest<HTMLElement>('[data-key]')?.dataset['key'] ?? null) : null;
    this.view = view;
    this.el.dataset['view'] = view;
    const events = eventsOf(input.data.items);
    const now = input.now;
    const made = view === 'next' ? this.nextView(events, now) : view === 'day' ? this.dayView(events, now) : view === 'week' ? this.weekView(events, now) : this.agendaView(events, now);
    this.stage.replaceChildren(made);
    const fresh = this.stage.querySelector<HTMLElement>('.cal-scroll');
    if (fresh && scrolled !== null) fresh.scrollTop = scrolled;
    const keys = [...this.stage.querySelectorAll<HTMLElement>('.cal-ev')].map((el) => el.dataset['key']!);
    if (this.cursor === null || !keys.includes(this.cursor)) this.cursor = keys[0] ?? null;
    this.setCursor(this.cursor, false);
    if (focused) this.evEl(focused)?.focus({ preventScroll: true });
    // An open card follows its redrawn event, or closes when main no longer sends the event; a view that does not draw it
    // as a row (Next, after a resize) leaves the card open.
    const card = this.card;
    if (card?.key && !input.data.items.some((item) => item.key === card.key)) this.closeCard(false);
    else if (card?.key) this.evEl(card.key)?.setAttribute('aria-expanded', 'true');
  }

  private evEl(key: string): HTMLElement | null {
    return this.stage.querySelector<HTMLElement>(`.cal-ev[data-key="${CSS.escape(key)}"]`);
  }

  private setCursor(key: string | null, focus: boolean): void {
    this.cursor = key;
    for (const el of this.stage.querySelectorAll<HTMLElement>('.cal-ev')) el.tabIndex = el.dataset['key'] === key ? 0 : -1;
    if (focus && key) this.evEl(key)?.focus();
  }

  private onKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const el = (event.target as HTMLElement).closest<HTMLElement>('.cal-ev');
    if (!el) return;
    const keys = [...this.stage.querySelectorAll<HTMLElement>('.cal-ev')].map((one) => one.dataset['key']!);
    const at = keys.indexOf(el.dataset['key']!);
    const to = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    this.setCursor(keys[Math.max(0, Math.min(keys.length - 1, to))] ?? null, true);
  }

  // ----- what an event says ----------------------------------------------------------------------------------------

  private says(ev: Ev, now: number): string {
    const when = ev.allDay ? (ev.end - ev.start > DAY + 3_600_000 ? `${dayName(ev.start, now)} to ${dayName(ev.end - 1, now)}, all day` : `${dayName(ev.start, now)}, all day`) : `${dayName(ev.start, now)}, ${clock(ev.start)} to ${clock(ev.end)}`;
    return [ev.item.title, when, ev.item.place, ev.automation ? 'A run of one of Mozel’s automations' : ev.item.subtitle].filter(Boolean).join(' · ');
  }

  private mark(ev: Ev): HTMLElement {
    const mark = h('i', { class: `cal-mark${ev.automation ? ' auto' : ''}`, attrs: { 'aria-hidden': 'true' } });
    if (ev.item.color) mark.style.setProperty('--mark', ev.item.color);
    return mark;
  }

  /** One event as a row of the agenda or the week: its time in its own column, its mark, its title. */
  private row(ev: Ev, now: number, soon: string): HTMLElement {
    const past = !ev.allDay && ev.end <= now;
    const on = !ev.allDay && ev.start <= now && ev.end > now;
    const start = clockParts(ev.start);
    const when = ev.allDay
      ? h('span', { class: 'cal-when allday' }, h('span', { class: 'cal-start' }, 'All day'))
      : h('span', { class: 'cal-when' }, h('span', { class: 'cal-start' }, start.main, start.ap ? h('span', { class: 'cal-ap' }, ` ${start.ap}`) : null), ev.end > ev.start ? h('span', { class: 'cal-end' }, endWords(ev.start, ev.end)) : null);
    const row = h(
      'button',
      { class: `cal-ev${past ? ' past' : ''}${on ? ' now' : ''}${ev.allDay ? ' allday' : ''}${ev.automation ? ' auto' : ''}`, type: 'button', tabIndex: -1, dataset: { key: ev.item.key }, title: this.says(ev, now), attrs: { 'aria-haspopup': 'dialog' } },
      when,
      this.mark(ev),
      h('span', { class: 'cal-text' }, h('span', { class: 'cal-title' }, ev.item.title), ev.item.place ? h('span', { class: 'cal-place' }, ev.item.place) : null),
      soon ? h('span', { class: `cal-soon${on ? ' on' : ''}` }, soon) : null,
    );
    row.addEventListener('click', () => this.openCard(ev.item.key));
    return row;
  }

  private soonWords(ev: Ev, now: number, next: Item | null): string {
    if (!ev.allDay && ev.start <= now && ev.end > now) return `until ${clock(ev.end)}`;
    if (next === ev.item && ev.start - now < 12 * 3_600_000) return untilWords(Math.max(1, Math.ceil((ev.start - now) / 60_000)));
    return '';
  }

  /** A day heading: its name, strong, and its date, quiet ("Today  Sunday, November 22"; "Wed  Nov 25"). */
  private dayLine(day: number, now: number): HTMLElement {
    const n = days(now, day);
    return h('div', { class: `cal-dayline${n === 0 ? ' today' : ''}`, attrs: { role: 'heading', 'aria-level': '4' } }, h('span', { class: 'cal-dayname' }, n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : weekday(day, true)), h('span', { class: 'cal-date' }, n <= 1 ? longDate(day) : monthDay(day)));
  }

  // ----- the views -------------------------------------------------------------------------------------------------

  /** Agenda: by day under a heading, one row each, today's past events dimmed, the current one marked. */
  private agendaView(events: readonly Ev[], now: number): HTMLElement {
    const today = midnight(now);
    const { next } = agendaNow(this.input!.data.items, now);
    const scroll = h('div', { class: 'cal-scroll', role: 'list', dataset: { fit: 'scroll' }, attrs: { 'aria-label': 'Events', 'aria-describedby': this.keysId } });
    for (let i = 0; i < 7; i += 1) {
      const day = dayAfter(now, i);
      const rows = ofDay(events, day, today);
      if (rows.length === 0 && i > 0) continue;
      const section = h('div', { class: 'cal-day', role: 'listitem' }, this.dayLine(day, now));
      if (rows.length === 0) section.append(h('div', { class: 'cal-nothing' }, 'Nothing today'));
      for (const ev of rows) section.append(this.row(ev, now, this.soonWords(ev, now, next)));
      scroll.append(section);
    }
    if (scroll.children.length === 1 && !events.some((ev) => ev.end > now && ev.start >= today)) scroll.append(h('div', { class: 'cal-nothing week' }, 'Nothing else this week'));
    return h('div', { class: 'cal-view cal-agenda' }, scroll);
  }

  /** Next (a short box): the day, then what is on now or next in larger type with its time, then what follows. */
  private nextView(events: readonly Ev[], now: number): HTMLElement {
    const { current, next } = agendaNow(this.input!.data.items, now);
    const ahead = events.filter((ev) => !ev.allDay && ev.end > now).sort((a, b) => a.start - b.start);
    const hero = ahead.find((ev) => ev.item === current[0]) ?? ahead.find((ev) => ev.item === next) ?? null;
    const allDay = ofDay(events, midnight(now), midnight(now)).filter((ev) => ev.allDay);
    const date = h('div', { class: 'cal-datebox', attrs: { 'aria-label': longDate(now) } }, h('span', { class: 'cal-wd' }, weekday(now)), h('span', { class: 'cal-dn' }, String(new Date(now).getDate())));
    const main = h('div', { class: 'cal-next-main' });
    for (const ev of allDay.slice(0, 1)) {
      const chip = h('button', { class: 'cal-ev cal-chip', type: 'button', tabIndex: -1, dataset: { key: ev.item.key }, title: this.says(ev, now), attrs: { 'aria-haspopup': 'dialog' } }, this.mark(ev), h('span', { class: 'cal-title' }, ev.item.title));
      chip.addEventListener('click', () => this.openCard(ev.item.key));
      main.append(h('div', { class: 'cal-chips' }, chip, allDay.length > 1 ? h('span', { class: 'cal-more' }, `+${allDay.length - 1}`) : null));
    }
    if (hero) {
      const on = hero.start <= now;
      const today = days(now, hero.start) === 0;
      const when = on ? `Now, until ${clock(hero.end)}` : today ? `${clock(hero.start)}${hero.end > hero.start ? endWords(hero.start, hero.end) : ''} · ${untilWords(Math.max(1, Math.ceil((hero.start - now) / 60_000)))}` : whenWords(hero.start, now).replace(/^./, (c) => c.toUpperCase());
      const button = h('button', { class: `cal-ev cal-hero${on ? ' now' : ''}${hero.automation ? ' auto' : ''}`, type: 'button', tabIndex: -1, dataset: { key: hero.item.key }, title: this.says(hero, now), attrs: { 'aria-haspopup': 'dialog' } }, this.mark(hero), h('span', { class: 'cal-hero-text' }, h('span', { class: 'cal-title' }, hero.item.title), h('span', { class: 'cal-hero-when' }, [when, hero.item.place].filter(Boolean).join(' · '))));
      button.addEventListener('click', () => this.openCard(hero.item.key));
      main.append(button);
      const after = ahead.filter((ev) => ev !== hero && ev.start >= now);
      const then = after[0];
      const rest = after.filter((ev) => days(now, ev.start) === 0).length - (then && days(now, then.start) === 0 ? 1 : 0);
      if (then) main.append(h('div', { class: 'cal-then' }, `then ${then.item.title} ${whenWords(then.start, now)}${rest > 0 ? ` · ${rest} more today` : ''}`));
    } else main.append(h('div', { class: 'cal-nothing' }, 'Nothing more this week'));
    return h('div', { class: 'cal-view cal-next' }, date, main);
  }

  /** Day (a tall box): hours down the side from an hour before now, events as blocks at their times, a line at now. */
  private dayView(events: readonly Ev[], now: number): HTMLElement {
    const hour = 3_600_000;
    const from = Math.max(midnight(now), Math.floor(now / hour) * hour - hour);
    const to = from + 24 * hour;
    const head = h('div', { class: 'cal-dayhead' }, this.dayLine(midnight(now), now));
    const allDay = ofDay(events, midnight(now), midnight(now)).filter((ev) => ev.allDay);
    const chips = allDay.length > 0 ? h('div', { class: 'cal-chips' }, ...allDay.map((ev) => this.chip(ev, now))) : null;
    // About nine hours visible; the rest of the day and the next morning scroll.
    const usable = Math.max(120, this.box.h - 34 - (chips ? 28 : 0));
    const per = Math.max(34, Math.min(64, Math.floor(usable / 9)));
    const y = (at: number): number => ((at - from) / hour) * per;
    const grid = h('div', { class: 'cal-grid', style: { height: `${24 * per}px` } });
    for (let t = from; t < to; t += hour) {
      const midnightLine = t !== from && new Date(t).getHours() === 0;
      grid.append(h('div', { class: `cal-hour${midnightLine ? ' midnight' : ''}`, style: { top: `${y(t)}px` }, attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'cal-hour-words' }, midnightLine ? `${weekday(t)} ${new Date(t).getDate()}` : clockParts(t).main.replace(/:00$/, '') + (clockParts(t).ap ? ` ${clockParts(t).ap}` : ''))));
    }
    const timed = events.filter((ev) => !ev.allDay && ev.end > from && ev.start < to).sort((a, b) => a.start - b.start || b.end - a.end);
    // Events that overlap share the width, side by side.
    const lanes: number[] = [];
    const placed: Array<{ ev: Ev; lane: number; group: number }> = [];
    let group = 0;
    let groupEnd = 0;
    const groupLanes = new Map<number, number>();
    for (const ev of timed) {
      if (ev.start >= groupEnd) {
        group += 1;
        lanes.length = 0;
      }
      let lane = lanes.findIndex((end) => end <= ev.start);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(ev.end);
      } else lanes[lane] = ev.end;
      groupEnd = Math.max(groupEnd, ev.end);
      groupLanes.set(group, Math.max(groupLanes.get(group) ?? 0, lane + 1));
      placed.push({ ev, lane, group });
    }
    const list = h('div', { class: 'cal-blocks', attrs: { 'aria-label': 'Events', 'aria-describedby': this.keysId } });
    for (const { ev, lane, group: g } of placed) {
      const top = y(Math.max(ev.start, from));
      const height = Math.max(20, y(Math.min(ev.end, to)) - top - 2);
      const count = groupLanes.get(g) ?? 1;
      const past = ev.end <= now;
      const on = ev.start <= now && ev.end > now;
      const block = h(
        'button',
        { class: `cal-ev cal-block${past ? ' past' : ''}${on ? ' now' : ''}${height < 34 ? ' short' : ''}${ev.automation ? ' auto' : ''}`, type: 'button', tabIndex: -1, dataset: { key: ev.item.key }, title: this.says(ev, now), attrs: { 'aria-haspopup': 'dialog' }, style: { top: `${top}px`, height: `${height}px`, left: `calc(var(--rail) + (100% - var(--rail)) * ${lane / count})`, width: `calc((100% - var(--rail)) / ${count} - 3px)` } },
        this.mark(ev),
        h('span', { class: 'cal-block-text' }, h('span', { class: 'cal-title' }, ev.item.title), h('span', { class: 'cal-block-when' }, [`${clock(ev.start)}${endWords(ev.start, ev.end)}`, ev.item.place].filter(Boolean).join(' · '))),
      );
      block.addEventListener('click', () => this.openCard(ev.item.key));
      list.append(block);
    }
    grid.append(list, h('div', { class: 'cal-nowline', style: { top: `${y(now)}px` }, attrs: { 'aria-hidden': 'true' } }));
    return h('div', { class: 'cal-view cal-dayv' }, head, chips, h('div', { class: 'cal-scroll', dataset: { fit: 'scroll' } }, grid));
  }

  private chip(ev: Ev, now: number): HTMLElement {
    const chip = h('button', { class: 'cal-ev cal-chip', type: 'button', tabIndex: -1, dataset: { key: ev.item.key }, title: this.says(ev, now), attrs: { 'aria-haspopup': 'dialog' } }, this.mark(ev), h('span', { class: 'cal-title' }, ev.item.title));
    chip.addEventListener('click', () => this.openCard(ev.item.key));
    return chip;
  }

  /** Week (a wide box): seven columns from today, each its day's name and date, all-day chips, then its events. */
  private weekView(events: readonly Ev[], now: number): HTMLElement {
    const today = midnight(now);
    const cols = h('div', { class: 'cal-cols', role: 'list', attrs: { 'aria-label': 'This week', 'aria-describedby': this.keysId } });
    for (let i = 0; i < 7; i += 1) {
      const day = dayAfter(now, i);
      const all = ofDay(events, day, today);
      // Each day by weekday and date (the first column and a 1st with their month); today's in the strong ink, marked.
      const date = new Date(day).getDate();
      const head = h('div', { class: 'cal-colhead', attrs: { role: 'heading', 'aria-level': '4', 'aria-label': `${i === 0 ? 'Today, ' : ''}${longDate(day)}` } }, h('span', { class: 'cal-colwd' }, weekday(day)), h('span', { class: 'cal-coldn' }, i === 0 || date === 1 ? monthDay(day) : String(date)));
      const body = h('div', { class: 'cal-colbody' });
      for (const ev of all) {
        if (ev.allDay) body.append(this.chip(ev, now));
        else {
          const past = ev.end <= now;
          const on = ev.start <= now && ev.end > now;
          const start = clockParts(ev.start);
          const row = h('button', { class: `cal-ev cal-wk${past ? ' past' : ''}${on ? ' now' : ''}${ev.automation ? ' auto' : ''}`, type: 'button', tabIndex: -1, dataset: { key: ev.item.key }, title: this.says(ev, now), attrs: { 'aria-haspopup': 'dialog' } }, this.mark(ev), h('span', { class: 'cal-wk-text' }, h('span', { class: 'cal-wk-time' }, `${start.main}${start.ap ? ` ${start.ap}` : ''}`), h('span', { class: 'cal-title' }, ev.item.title)));
          row.addEventListener('click', () => this.openCard(ev.item.key));
          body.append(row);
        }
      }
      if (all.length === 0) body.append(h('span', { class: 'cal-free', attrs: { 'aria-label': 'Nothing' } }, '—'));
      cols.append(h('div', { class: `cal-col${i === 0 ? ' today' : ''}`, role: 'listitem' }, head, body));
    }
    return h('div', { class: 'cal-view cal-week' }, h('div', { class: 'cal-scroll', dataset: { fit: 'scroll' } }, cols));
  }

  // ----- the card --------------------------------------------------------------------------------------------------

  private openCard(key: string): void {
    const input = this.input;
    const ev = input ? eventsOf(input.data.items).find((one) => one.item.key === key) : undefined;
    if (!input || !ev) return;
    const agenda = input.agenda;
    const now = input.now;
    const item = ev.item;
    const sameDay = days(ev.start, ev.end - 1) === 0;
    const when = ev.allDay ? (sameDay || ev.end - ev.start <= DAY ? `${longDate(ev.start)}, all day` : `${longDate(ev.start)} to ${longDate(ev.end - 1)}, all day`) : sameDay ? `${dayName(ev.start, now) === 'Today' || dayName(ev.start, now) === 'Tomorrow' ? `${dayName(ev.start, now)}, ` : ''}${longDate(ev.start)}\n${clock(ev.start)} to ${clock(ev.end)}` : `${longDate(ev.start)}, ${clock(ev.start)} to ${longDate(ev.end)}, ${clock(ev.end)}`;
    const link = typeof item.link === 'string' ? item.link : null;
    const acts: HTMLElement[] = [];
    if (link && agenda?.openLink) acts.push(h('button', { class: 'btn sm cal-card-link', type: 'button', title: `Open ${link} in a new tab`, dataset: { part: 'event-link' }, on: { click: () => { this.closeCard(false); agenda.openLink!(link); } } }, icon('external', 11), h('span', {}, new URL(link).hostname.replace(/^www\./, ''))));
    if (agenda?.backend === 'eventkit' && !ev.automation && !item.own) acts.push(h('button', { class: 'btn sm cal-card-open', type: 'button', dataset: { part: 'open-calendar' }, on: { click: () => agenda.openEvent(key) } }, 'Open in Calendar'));
    if (item.own && agenda) acts.push(h('button', { class: 'btn sm ghost cal-card-delete', type: 'button', dataset: { part: 'delete-event' }, on: { click: () => { this.closeCard(true); agenda.remove(key, item.title); } } }, 'Delete'));
    const titleId = `cal-card-${Math.random().toString(36).slice(2, 8)}`;
    const card = h(
      'div',
      { class: 'cal-card', role: 'dialog', tabIndex: -1, attrs: { 'aria-labelledby': titleId } },
      h('div', { class: 'cal-card-head' }, this.mark(ev), h('h4', { class: 'cal-card-title', id: titleId }, item.title), h('button', { class: 'iconbtn sm cal-card-close', type: 'button', title: 'Close', dataset: { part: 'card-close' }, on: { click: () => this.closeCard(true) } }, icon('x', 12))),
      h('p', { class: 'cal-card-when' }, when),
      item.place ? h('p', { class: 'cal-card-place' }, icon('location', 12), h('span', {}, item.place)) : null,
      ev.automation ? h('p', { class: 'cal-card-cals' }, 'A run of one of Mozel’s automations') : item.subtitle ? h('p', { class: 'cal-card-cals' }, this.mark(ev), h('span', {}, item.subtitle)) : null,
      acts.length > 0 ? h('div', { class: 'cal-card-acts' }, ...acts) : null,
    );
    this.showCard(card, key, this.evEl(key));
  }

  private openAdd(): void {
    const agenda = this.input?.agenda;
    if (!agenda?.addEvent) return;
    const now = Date.now();
    const next = Math.ceil((now + 1) / 3_600_000) * 3_600_000;
    const title = h('input', { class: 'cal-new-title', type: 'text', placeholder: 'New event…', spellcheck: false, dataset: { part: 'ev-title' }, attrs: { 'aria-label': 'Event title', name: 'title', autocomplete: 'off', maxlength: '300' } });
    const day = h('input', { class: 'cal-new-day', type: 'date', dataset: { part: 'ev-day' }, attrs: { 'aria-label': 'Day', name: 'day' } });
    day.value = dayOf(next);
    const time = h('input', { class: 'cal-new-time', type: 'time', dataset: { part: 'ev-time' }, attrs: { 'aria-label': 'Time', name: 'time' } });
    time.value = `${String(new Date(next).getHours()).padStart(2, '0')}:00`;
    const allDay = h('input', { class: 'cal-new-allday', type: 'checkbox', dataset: { part: 'ev-allday' }, attrs: { name: 'allday' } });
    allDay.addEventListener('change', () => (time.disabled = allDay.checked));
    const form = h(
      'form',
      { class: 'cal-new', attrs: { 'aria-label': 'New event' } },
      title,
      h('div', { class: 'cal-new-when' }, day, time, h('label', { class: 'cal-new-allday-label' }, allDay, h('span', {}, 'All day'))),
      h('div', { class: 'cal-card-acts' }, h('button', { class: 'btn sm primary cal-new-add', type: 'submit', dataset: { part: 'ev-add' } }, 'Add Event')),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const words = title.value.replace(/\s+/g, ' ').trim();
      if (words === '' || !/^\d{4}-\d{2}-\d{2}$/.test(day.value) || (!allDay.checked && !/^\d{2}:\d{2}$/.test(time.value))) {
        (words === '' ? title : allDay.checked ? day : time).focus();
        return;
      }
      agenda.addEvent!(words, day.value, allDay.checked ? null : time.value);
      title.value = '';
      title.focus({ preventScroll: true });
    });
    const card = h('div', { class: 'cal-card cal-card-new', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': 'New event' } }, h('div', { class: 'cal-card-head' }, h('h4', { class: 'cal-card-title' }, 'New Event'), h('button', { class: 'iconbtn sm cal-card-close', type: 'button', title: 'Close', on: { click: () => this.closeCard(true) } }, icon('x', 12))), form);
    this.showCard(card, null, this.addButton);
    title.focus({ preventScroll: true });
  }

  private showCard(card: HTMLElement, key: string | null, from: HTMLElement | null): void {
    const keyed = keyboardDriven();
    this.closeCard(false);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeCard(true);
      }
    });
    this.el.append(card);
    this.placeCard(card, from);
    if (!keyed && !prefersReducedMotion()) card.animate([{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 150, easing: EASE_OUT });
    const outside = (event: PointerEvent): void => {
      const target = event.target as HTMLElement;
      if (card.contains(target) || (from && from.contains(target)) || this.ownEdge(target)) return;
      this.closeCard(false);
    };
    document.addEventListener('pointerdown', outside, true);
    card.addEventListener('focusout', (event) => {
      const to = event.relatedTarget as Node | null;
      if (to && !card.contains(to)) this.closeCard(false);
    });
    this.card = { el: card, key, off: () => document.removeEventListener('pointerdown', outside, true), from: () => (key ? this.evEl(key) : this.addButton) };
    if (key) {
      this.evEl(key)?.setAttribute('aria-expanded', 'true');
      card.focus({ preventScroll: true });
    }
  }

  private closeCard(refocus: boolean): void {
    const card = this.card;
    if (!card) return;
    this.card = null;
    card.off();
    const hadFocus = card.el.contains(document.activeElement);
    card.el.remove();
    const back = card.key ? this.evEl(card.key) : this.addButton;
    back?.removeAttribute('aria-expanded');
    if ((refocus || hadFocus) && back) {
      if (card.key) this.setCursor(card.key, true);
      else back.focus({ preventScroll: true });
    } else if (refocus || hadFocus) {
      // Its event has no row in this view (Next): the row under the cursor, else the face's first.
      const to = (this.cursor ? this.evEl(this.cursor) : null) ?? this.stage.querySelector<HTMLElement>('.cal-ev');
      if (to) this.setCursor(to.dataset['key'] ?? null, true);
    }
  }

  /** In place: under what it opened from when there is room, else over it; as wide as the face allows; inside its box. */
  private placeCard(card: HTMLElement, from: HTMLElement | null): void {
    const box = this.el.getBoundingClientRect();
    const anchor = from && from.isConnected && from.getClientRects().length > 0 ? from.getBoundingClientRect() : null;
    const height = card.offsetHeight;
    const below = anchor ? anchor.bottom - box.top + 4 : 8;
    const top = below + height <= box.height - 4 ? below : Math.max(4, (anchor ? anchor.top - box.top - 4 : box.height) - height);
    card.style.top = `${Math.max(4, Math.min(top, box.height - height - 4))}px`;
    if (anchor && box.width > 360) card.style.left = `${Math.max(4, Math.min(anchor.left - box.left, box.width - card.offsetWidth - 4))}px`;
    else card.style.removeProperty('left');
  }

  /** Whether a press is on an edge of this face's widget (the free board resizes from there). */
  private ownEdge(target: HTMLElement): boolean {
    const edge = target.closest('.wg-edge');
    return edge !== null && edge.parentElement === this.el.closest('.wg');
  }
}

/** "at 9:30 PM" today, "tomorrow at 9:30 PM", "on Wed at 9:30 PM". */
function whenWords(at: number, now: number): string {
  const n = days(now, at);
  return n === 0 ? `at ${clock(at)}` : n === 1 ? `tomorrow at ${clock(at)}` : `on ${weekday(at)} at ${clock(at)}`;
}

/** Per-face id counter (a board may hold two of a kind). */
let serial = 0;

/** Screen-reader text for a face's keys (never shown). */
function keysNote(id: string, words: string): HTMLElement {
  return h('p', { class: 'sr-only', id }, words);
}

// ----- making them ----------------------------------------------------------------------------------------------------

export function makeTodoFace(): AgendaFace {
  return new TodoFace();
}
export function makeCalendarFace(): AgendaFace {
  return new CalendarFace();
}

/**
 * The two faces drawn once, for a widget the dashboard draws without keeping (no actions: display only). The dashboard
 * keeps one of each per widget (dashboard.ts) and uses these only when it has no agenda actions to hand them.
 */
export function todoBody(spec: WidgetSpec, data: ItemsData, _size: Size, now: number, agenda: AgendaActions | undefined, _fewer?: number): HTMLElement {
  const face = new TodoFace();
  face.update({ spec, data, error: null, now, agenda });
  return face.el;
}
export function agendaBody(spec: WidgetSpec, data: ItemsData, _size: Size, now: number, agenda: AgendaActions | undefined, _fewer?: number): HTMLElement {
  const face = new CalendarFace();
  face.update({ spec, data, error: null, now, agenda });
  return face.el;
}
