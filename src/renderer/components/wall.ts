// The Wall: every live session at once, as tiles on the stage. A tile is
// the session's own terminal in small (a picture of the screen it has: nothing is resized for a
// look), under a bar that says whose it is and what it does. An AI that can take a reply gets
// a line for one, with what it said last; a menu it shows is offered as buttons. A click, or
// Enter, opens the session at full size where it lives.

import { hexColour, luminance, parseColour } from '../../shared/colour.ts';
import { readScreen, type ScreenReading } from '../../shared/excerpt.ts';
import type { PtySessionInfo, Space, TerminalItem } from '../../shared/ipc.ts';
import { awaitsReply, sessionStatus } from '../../shared/session-status.ts';
import { pressChoice } from '../lib/answer.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { emptyPlanet } from '../lib/dots.ts';
import type { UiState } from '../store.ts';
import { spaceMark } from '../lib/space-mark.ts';

export interface WallDeps {
  /** Shows the session at full size: its tab, in its space; a session without a tab gets one. */
  open: (sessionId: string) => void;
  /** Words for an AI: typed as a paste, with Enter as a key of its own. */
  reply: (sessionId: string, text: string) => void;
  /** Bare keys (a menu's number, arrows, Enter). */
  write: (sessionId: string, data: string) => void;
  /** The rows of the session's terminal down to the bottom of its screen (some of what scrolled away above it), and its width; null when no terminal in the window holds it. */
  screen: (sessionId: string) => { rows: string[]; cols: number } | null;
  /** The user answered from here: the mark for "waiting for you" goes. */
  handled: (sessionId: string) => void;
  /** The Sessions drawer: where sessions are started. */
  openSessions: () => void;
  close: () => void;
}

interface Tile {
  el: HTMLElement;
  dot: HTMLElement;
  title: HTMLElement;
  space: HTMLElement;
  status: HTMLElement;
  /** Where the terminal host mounts the session's terminal, scaled. Inert: it is a picture here. */
  screen: HTMLElement;
  tail: HTMLElement;
  foot: HTMLElement;
  line: HTMLElement;
  choices: HTMLElement;
  input: HTMLInputElement;
  reading: ScreenReading;
  /** What the foot shows, to redraw it only when that changes. */
  footKey: string;
  headKey: string;
}

const NOTHING: ScreenReading = { text: '', choices: [], selected: -1 };

/** As many columns as make the tiles roughly as wide as tall on a landscape stage. */
function columnsFor(count: number): number {
  return count <= 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
}

export class Wall {
  private readonly deps: WallDeps;
  private readonly grid = h('div', { class: 'wall-grid', attrs: { role: 'list' } });
  private readonly count = h('span', { class: 'wall-count' });
  private readonly empty: HTMLElement;
  private readonly tiles = new Map<string, Tile>();
  private columns = 1;

  constructor(root: HTMLElement, deps: WallDeps) {
    this.deps = deps;
    this.empty = h(
      'div',
      { class: 'empty-list', hidden: true },
      emptyPlanet(),
      h('div', {}, 'No live sessions.'),
      h('div', { class: 'small' }, 'Start one in Sessions.'),
      h('div', {}, h('button', { class: 'btn', on: { click: () => deps.openSessions() } }, icon('bot', 14), 'Open Sessions')),
    );
    root.append(
      h(
        'div',
        { class: 'wall-head' },
        h('h1', {}, 'Wall'),
        this.count,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm ghost', title: 'Sessions: start, rename and stop sessions', on: { click: () => deps.openSessions() } }, icon('bot', 12), 'Sessions'),
        h('button', { class: 'iconbtn sm', title: 'Close', on: { click: () => deps.close() } }, icon('x', 12)),
      ),
      this.grid,
      this.empty,
    );
  }

  /** The first tile takes the keyboard when the wall opens from it. */
  focus(): void {
    (this.grid.querySelector<HTMLElement>('.wall-tile.st-attention') ?? this.grid.querySelector<HTMLElement>('.wall-tile'))?.focus();
  }

  /**
   * Draws a tile for every live session, in the order of the sidebar (spaces, then their rows;
   * sessions without a tab last). Tiles never reorder by themselves. Returns where each
   * terminal item's picture goes, for the terminal host.
   */
  render(state: UiState): Map<string, HTMLElement> {
    const placements = new Map<string, HTMLElement>();
    const snap = state.snapshot;
    if (!snap) return placements;
    const live = new Map(state.sessions.filter((s) => s.status !== 'exited').map((s) => [s.id, s]));
    const order: Array<{ session: PtySessionInfo; item: TerminalItem | null; space: Space | null }> = [];
    const seen = new Set<string>();
    for (const space of snap.spaces) {
      for (const itemId of space.itemIds) {
        const item = snap.items[itemId];
        if (item?.kind !== 'terminal' || seen.has(item.sessionId)) continue;
        const session = live.get(item.sessionId);
        if (!session) continue;
        seen.add(session.id);
        order.push({ session, item, space });
      }
    }
    for (const session of live.values()) if (!seen.has(session.id)) order.push({ session, item: null, space: null });

    for (const [id, tile] of this.tiles) {
      if (live.has(id)) continue;
      tile.el.remove();
      this.tiles.delete(id);
    }
    const waiting = order.filter(({ session }) => state.attention.includes(session.id)).length;
    this.count.textContent = order.length === 0 ? '' : `${order.length} live${waiting > 0 ? ` · ${waiting} waiting for you` : ''}`;
    this.empty.hidden = order.length > 0;
    this.grid.hidden = order.length === 0;
    this.columns = columnsFor(order.length);
    this.grid.style.setProperty('--wall-cols', String(this.columns));

    order.forEach(({ session, item, space }, index) => {
      let tile = this.tiles.get(session.id);
      if (!tile) {
        tile = this.createTile(session.id);
        this.tiles.set(session.id, tile);
      }
      // Kept in order without touching tiles that are already in place (their terminals stay mounted).
      if (this.grid.children[index] !== tile.el) this.grid.insertBefore(tile.el, this.grid.children[index] ?? null);
      this.updateTile(tile, session, item, space, state.attention.includes(session.id));
      if (item) placements.set(item.id, tile.screen);
    });
    return placements;
  }

  private createTile(sessionId: string): Tile {
    const dot = h('span', { class: 'dot' });
    const title = h('b', { class: 'title' });
    const space = h('span', { class: 'space-chip' });
    const status = h('span', { class: 'status' });
    const screen = h('div', { class: 'wall-screen', attrs: { inert: '', 'aria-hidden': 'true' } });
    const tail = h('pre', { class: 'wall-tail', hidden: true });
    const line = h('div', { class: 'line' });
    const choices = h('div', { class: 'choices', hidden: true });
    const input = h('input', { class: 'reply', spellcheck: false, attrs: { autocomplete: 'off' } });
    const foot = h('div', { class: 'wall-foot', hidden: true }, line, h('div', { class: 'row' }, choices, input));
    const open = (): void => this.deps.open(sessionId);
    const el: HTMLElement = h(
      'div',
      {
        class: 'wall-tile',
        dataset: { id: sessionId },
        attrs: { role: 'listitem', tabindex: '0' },
        on: {
          click: (event) => {
            // The foot is for answering; everything else opens the session.
            if ((event.target as HTMLElement).closest('.wall-foot, button')) return;
            open();
          },
          keydown: (event) => {
            if (event.target !== el) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              open();
              return;
            }
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? this.columns : event.key === 'ArrowUp' ? -this.columns : 0;
            if (step === 0) return;
            event.preventDefault();
            const tiles = [...this.grid.querySelectorAll<HTMLElement>('.wall-tile')];
            tiles[tiles.indexOf(el) + step]?.focus();
          },
        },
      },
      h('div', { class: 'wall-bar' }, dot, title, space, status, h('span', { class: 'spacer' }), h('button', { class: 'btn sm', title: 'Open at full size', on: { click: open } }, 'Open')),
      screen,
      tail,
      foot,
    );
    const tile: Tile = { el, dot, title, space, status, screen, tail, foot, line, choices, input, reading: NOTHING, footKey: '', headKey: '' };
    input.addEventListener('keydown', (event) => {
      // Keys typed here are the reply's, not the wall's (arrows, Enter). Escape still closes the wall.
      if (event.key !== 'Escape') event.stopPropagation();
      // The Enter that confirms an input-method conversion (Japanese, Chinese, …) is not a send.
      if (event.key !== 'Enter' || event.isComposing) return;
      const text = input.value;
      if (!text.trim()) return;
      event.preventDefault();
      input.value = '';
      this.deps.reply(sessionId, text);
      this.deps.handled(sessionId);
    });
    return tile;
  }

  private updateTile(tile: Tile, session: PtySessionInfo, item: TerminalItem | null, space: Space | null, waiting: boolean): void {
    const status = sessionStatus(session, waiting);
    const headKey = JSON.stringify([session.title, status, space?.id, space?.name, space?.colour, space?.glyph, space?.icon, space?.private, item === null, session.ai]);
    if (headKey !== tile.headKey) {
      tile.headKey = headKey;
      tile.el.classList.toggle('st-attention', status.tone === 'attention');
      tile.el.classList.toggle('st-running', status.tone === 'running');
      tile.dot.className = `dot${status.tone === 'attention' ? ' attention' : status.tone === 'running' ? ' running' : ''}`;
      tile.title.textContent = session.title;
      tile.status.textContent = status.text;
      clear(tile.space);
      if (space) {
        const disc = h('i', { class: 'disc' }, spaceMark(space, 10));
        const colour = hexColour(space.colour);
        if (colour) {
          disc.style.setProperty('--space-colour', colour);
          disc.style.setProperty('--space-ink', luminance(parseColour(colour)) > 0.3 ? '#1c2230' : '#ffffff');
        }
        tile.space.append(disc, space.name);
      } else tile.space.append('no tab');
      tile.space.title = space ? `In the space ${space.name}` : 'This session has no tab: Open gives it one here';
      tile.el.setAttribute('aria-label', `${session.title}${space ? `, in ${space.name}` : ''}, ${status.text}. Enter opens it`);
    }
    // A session without a tab has no terminal in the window: its last lines stand in.
    tile.screen.hidden = item === null;
    tile.tail.hidden = item !== null;
    if (item === null) {
      const text = (session.tail.length > 0 ? session.tail : [session.lastLine]).join('\n');
      if (tile.tail.textContent !== text) tile.tail.textContent = text;
    }
    this.updateFoot(tile, session);
  }

  /** Reads a tile's screen again (what scrolled away has come from tmux). */
  reread(session: PtySessionInfo): void {
    const tile = this.tiles.get(session.id);
    if (tile) this.updateFoot(tile, session);
  }

  /** The reply line: only for an AI that can take words now (never a field that types into a shell prompt). */
  private updateFoot(tile: Tile, session: PtySessionInfo): void {
    if (!awaitsReply(session)) {
      tile.foot.hidden = true;
      tile.footKey = '';
      return;
    }
    const shot = this.deps.screen(session.id);
    const reading = shot ? readScreen(shot.rows, shot.cols) : NOTHING;
    tile.reading = reading;
    tile.foot.hidden = false;
    const footKey = JSON.stringify([reading.text, reading.choices, reading.selected, session.title]);
    if (footKey === tile.footKey) return;
    tile.footKey = footKey;
    tile.line.textContent = reading.text;
    tile.line.hidden = reading.text === '';
    tile.line.title = reading.text;
    const menu = reading.choices.length > 0;
    tile.choices.hidden = !menu;
    tile.input.hidden = menu;
    tile.input.placeholder = `Reply to ${session.title}…`;
    tile.input.setAttribute('aria-label', `Reply to ${session.title}`);
    clear(tile.choices);
    reading.choices.forEach((choice, index) => {
      tile.choices.appendChild(
        h(
          'button',
          {
            class: `choice${index === reading.selected ? ' selected' : ''}`,
            title: choice.label,
            attrs: index === reading.selected ? { 'aria-current': 'true' } : {},
            on: {
              click: () => {
                pressChoice(tile.reading, index, (data) => this.deps.write(session.id, data));
                this.deps.handled(session.id);
              },
            },
          },
          choice.label,
        ),
      );
    });
  }
}
