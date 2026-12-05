// The pane of a board tab (shared/ipc.ts `BoardItem`): the board itself (components/board.ts) over a status line.
// The file is read whole through main when the tab is first drawn, every change of the board becomes the file's whole
// text (written 400 ms later, and before the tab or the app goes), and the file's own history is kept here for Undo
// and Redo. Instances mount into panes, as terminals do.

import type { AppliedOps, BoardOp } from '../../shared/board-ai.ts';
import type { BoardItem } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { keyboardElsewhere } from '../lib/input.ts';
import { BoardView } from './board.ts';

/** A board saves itself this long after a change: no explicit save key to forget. */
const WRITE_AFTER_MS = 400;
const HISTORY_MAX = 200;

interface Instance {
  itemId: string;
  el: HTMLElement;
  statusEl: HTMLElement;
  board: BoardView;
  mountedIn: HTMLElement | null;
  /** The text as the board has it now; `saved` is what the file holds (what was read, or last written). */
  text: string;
  saved: string;
  past: string[];
  future: string[];
  timer: number | null;
  /** The write under way, so that a keep waits for it instead of writing beside it. */
  writing: Promise<void> | null;
  /** The last write's failure, said in the status line until one goes through. */
  problem: string | null;
  loaded: boolean;
  /** A change on disk waits this long before the file is read: a program writes in more than one step. */
  diskTimer: number | null;
}

export interface BoardPanesDeps {
  /** Where an instance stands while no pane shows it. */
  parking: HTMLElement;
  onError: (message: string) => void;
}

export class BoardPanes {
  private readonly instances = new Map<string, Instance>();
  /** Each tab's file, as its item says it (a drawing names the file it is for). */
  private readonly paths = new Map<string, string>();
  private readonly deps: BoardPanesDeps;

  constructor(deps: BoardPanesDeps) {
    this.deps = deps;
  }

  sync(items: BoardItem[], placements: Map<string, HTMLElement>, focusId: string | null): void {
    const ids = new Set(items.map((item) => item.id));
    for (const [itemId, inst] of this.instances) if (!ids.has(itemId)) void this.dispose(inst);
    for (const item of items) {
      this.paths.set(item.id, item.path);
      if (!this.instances.has(item.id)) this.create(item);
    }
    for (const [itemId, inst] of this.instances) {
      const target = placements.get(itemId) ?? this.deps.parking;
      if (inst.mountedIn !== target) {
        target.appendChild(inst.el);
        inst.mountedIn = target;
        inst.board.shown();
      }
    }
    if (focusId) {
      requestAnimationFrame(() => {
        // Never steal the keyboard from a chrome text field (rename, address, search) or from a drawer beside the stage.
        const inst = this.instances.get(focusId);
        if (inst && !keyboardElsewhere('.board') && !inst.el.contains(document.activeElement)) inst.board.focus();
      });
    }
  }

  /** ⌘+ / ⌘- / ⌘0 while a board is in front: the board's own zoom, not the window's. */
  zoom(delta: number | null, itemId: string): void {
    this.instances.get(itemId)?.board.zoomStep(delta);
  }

  /** The file changed on disk (main's watch): read again a moment later, and the board draws what another program wrote. */
  onDiskChange(itemId: string): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (inst.diskTimer !== null) window.clearTimeout(inst.diskTimer);
    inst.diskTimer = window.setTimeout(() => {
      inst.diskTimer = null;
      void this.takeDisk(inst);
    }, 150);
  }

  /** What the disk holds now, unless it is what this tab wrote (its own save comes back as a change too). */
  private async takeDisk(inst: Instance): Promise<void> {
    if (inst.writing) await inst.writing;
    if (!inst.loaded || !this.instances.has(inst.itemId)) return;
    let text: string;
    try {
      text = (await api.invoke('board:read', { itemId: inst.itemId })).text;
    } catch {
      return;
    }
    if (text === inst.saved) return;
    // A change made here in the meantime would be lost: what the disk holds wins, as a step of the history (Undo brings the board back).
    inst.past.push(inst.text);
    if (inst.past.length > HISTORY_MAX) inst.past.shift();
    inst.future = [];
    inst.text = text;
    inst.saved = text;
    inst.board.setText(text);
    this.renderStatus(inst);
  }

  /** Writes what changed a moment ago, for one tab or for all; how many boards could not be written. */
  async keep(itemId?: string): Promise<number> {
    let left = 0;
    for (const inst of this.instances.values()) {
      if (itemId !== undefined && inst.itemId !== itemId) continue;
      if (inst.timer !== null) {
        window.clearTimeout(inst.timer);
        inst.timer = null;
      }
      await this.write(inst);
      if (inst.text !== inst.saved) left += 1;
    }
    return left;
  }

  /**
   * A drawing for a board (shared/board-ai.ts), applied to the board at `path` as one change of its own (one step of its
   * undo) while the tab `itemId` draws that file. Null where it does not, or has not read it yet.
   */
  applyBoardOps(itemId: string, path: string, ops: readonly BoardOp[]): AppliedOps | null {
    const inst = this.instances.get(itemId);
    return inst && inst.loaded && this.paths.get(itemId) === path ? inst.board.applyOps(ops) : null;
  }

  // ----- construction -------------------------------------------------------------

  private create(item: BoardItem): void {
    const statusEl = h('div', { class: 'statusbar', role: 'status' });
    const body = h('div', { class: 'board-pane-body' });
    const el = h('div', { class: 'board-pane', dataset: { itemId: item.id } }, body, statusEl);
    const inst: Instance = {
      itemId: item.id,
      el,
      statusEl,
      board: null as unknown as BoardView,
      mountedIn: null,
      text: '',
      saved: '',
      past: [],
      future: [],
      timer: null,
      writing: null,
      problem: null,
      loaded: false,
      diskTimer: null,
    };
    inst.board = new BoardView({
      onChange: (text) => this.changed(inst, text),
      undo: () => this.step(inst, 'back'),
      redo: () => this.step(inst, 'forward'),
    });
    body.appendChild(inst.board.el);
    this.instances.set(item.id, inst);
    this.renderStatus(inst);
    void api
      .invoke('board:read', { itemId: item.id })
      .then(({ text }) => {
        if (!this.instances.has(item.id)) return;
        inst.text = text;
        inst.saved = text;
        inst.loaded = true;
        inst.board.setText(text);
        this.renderStatus(inst);
      })
      .catch((error: unknown) => {
        inst.problem = error instanceof Error ? error.message : String(error);
        this.renderStatus(inst);
        this.deps.onError(`Could not read the board: ${inst.problem}`);
      });
  }

  /** From the board: its file's whole text as it is now. One step of the history; written a moment later. */
  private changed(inst: Instance, text: string): void {
    if (text === inst.text) return;
    inst.past.push(inst.text);
    if (inst.past.length > HISTORY_MAX) inst.past.shift();
    inst.future = [];
    inst.text = text;
    this.renderStatus(inst);
    this.scheduleWrite(inst);
  }

  /** Undo or Redo, as the board asks: the text before (or after) is handed back to it and written. */
  private step(inst: Instance, way: 'back' | 'forward'): void {
    const from = way === 'back' ? inst.past : inst.future;
    const to = way === 'back' ? inst.future : inst.past;
    const text = from.pop();
    if (text === undefined) return;
    to.push(inst.text);
    inst.text = text;
    inst.board.setText(text);
    this.renderStatus(inst);
    this.scheduleWrite(inst);
  }

  private scheduleWrite(inst: Instance): void {
    if (inst.timer !== null) window.clearTimeout(inst.timer);
    inst.timer = window.setTimeout(() => {
      inst.timer = null;
      void this.write(inst);
    }, WRITE_AFTER_MS);
  }

  /**
   * Writes the text as it is now, once the write before it (if any) has ended; nothing when the file holds it already.
   * `quiet`: a failure is not told (a tab main closed first has no file to write to any more).
   */
  private write(inst: Instance, quiet = false): Promise<void> {
    if (inst.writing) return inst.writing.then(() => this.write(inst, quiet));
    if (!inst.loaded || inst.text === inst.saved) return Promise.resolve();
    const text = inst.text;
    inst.writing = api
      .invoke('board:write', { itemId: inst.itemId, text })
      .then(() => {
        inst.saved = text;
        inst.problem = null;
      })
      .catch((error: unknown) => {
        inst.problem = error instanceof Error ? error.message : String(error);
        if (!quiet) this.deps.onError(`Could not write the board: ${inst.problem}`);
      })
      .finally(() => {
        inst.writing = null;
        this.renderStatus(inst);
      });
    return inst.writing;
  }

  private renderStatus(inst: Instance): void {
    const count = inst.board.count;
    const words = inst.problem ? `Not written: ${inst.problem}` : inst.board.broken ? 'Not a board' : `${count} ${count === 1 ? 'item' : 'items'}`;
    inst.statusEl.replaceChildren(h('span', { class: `status-item${inst.problem ? ' problems' : ''}` }, words), h('span', { class: 'spacer' }), h('span', { class: 'status-item' }, 'Board'));
  }

  private async dispose(inst: Instance): Promise<void> {
    this.instances.delete(inst.itemId);
    this.paths.delete(inst.itemId);
    // A board is kept before it goes (it saves itself a moment after each change, and that moment may not be over).
    if (inst.timer !== null) {
      window.clearTimeout(inst.timer);
      inst.timer = null;
    }
    if (inst.diskTimer !== null) window.clearTimeout(inst.diskTimer);
    await this.write(inst, true);
    inst.el.remove();
  }
}
