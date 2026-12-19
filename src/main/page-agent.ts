// The send picker: what of a page goes to which conversation of its space, drawn in a view of its own over the page
// (send-picker.ts, renderer/picker.ts) and opened by the page bar's Agent button and the page's context menu. This file
// decides what it offers, in which order and where, and whether what the view sends back was offered.
//
// Pure: no Electron.

import type { PickerAction, PickerActionView, PickerGroup, PickerRow } from '../shared/ipc.ts';
import type { ProjectMark } from '../shared/project-icons.ts';

/** A conversation of the page's space: what the picker draws, its project folder, when it was last used. */
export interface PickerTarget extends PickerRow {
  /** The project folder it stands in (a folder with a root) and its icon, or null. */
  project: { id: string; name: string; icon?: ProjectMark } | null;
  /** The conversation that started it (a child's lead), or null. */
  parent: string | null;
  /** When it was last used, in ms. */
  usedAt: number;
}

/** The longest a conversation's title may be in a toast or the picker's text. */
const AGENT_TITLE_MAX = 40;

export function agentTitle(title: string): string {
  const line = title.replace(/\s+/g, ' ').trim() || 'Untitled';
  const chars = [...line];
  return chars.length > AGENT_TITLE_MAX ? `${chars.slice(0, AGENT_TITLE_MAX - 1).join('').trimEnd()}…` : line;
}

/**
 * The conversation the picker selects first: the one beside the page in its split, else the one last sent to from a
 * picker, else the one last used; null when the space has none.
 */
export function frontOf(targets: readonly PickerTarget[], beside: string | null, lastSent: string | null): string | null {
  const has = (threadId: string | null): threadId is string => threadId !== null && targets.some((target) => target.threadId === threadId);
  if (has(beside)) return beside;
  if (has(lastSent)) return lastSent;
  return [...targets].sort((a, b) => b.usedAt - a.usedAt)[0]?.threadId ?? null;
}

/**
 * The conversations grouped by project folder. The first one's folder comes first, with the first one's lead at its top
 * (a child stands under its lead, as in the sidebar). Then the other leads with their children by last use, then the
 * other folders by theirs, and conversations in no project last (unless the first is one).
 */
export function pickerGroups(targets: readonly PickerTarget[], front: string | null): PickerGroup[] {
  const byUse = [...targets].sort((a, b) => b.usedAt - a.usedAt);
  const byId = new Map(targets.map((target) => [target.threadId, target]));
  /** Its topmost offered lead (a child's child goes up to the lead), else itself. */
  const top = (target: PickerTarget): PickerTarget => {
    let at = target;
    for (let step = 0; step < 8; step += 1) {
      const up = at.parent !== null ? byId.get(at.parent) : undefined;
      if (!up || up === target) break;
      at = up;
    }
    return at;
  };
  const blocks: PickerTarget[][] = [];
  const blockOf = new Map<PickerTarget, PickerTarget[]>();
  for (const target of byUse) {
    const head = top(target);
    let block = blockOf.get(head);
    if (!block) {
      block = [head];
      blockOf.set(head, block);
      blocks.push(block);
    }
    if (target !== head) block.push(target);
  }
  const first = blocks.findIndex((block) => block.some((target) => target.threadId === front));
  if (first > 0) blocks.unshift(...blocks.splice(first, 1));
  const groups = new Map<string, PickerGroup>();
  for (const block of blocks) {
    const head = block[0]!;
    const key = head.project ? `p-${head.project.id}` : 'none';
    let group = groups.get(key);
    if (!group) {
      group = { key, name: head.project?.name ?? 'No project', project: head.project !== null, icon: head.project?.icon ?? null, rows: [] };
      groups.set(key, group);
    }
    for (const target of block) group.rows.push({ threadId: target.threadId, title: target.title, program: target.program, figure: target.figure, bead: target.bead, tone: target.tone ?? null, ...(target === head ? {} : { under: true }) });
  }
  const list = [...groups.values()];
  const none = list.findIndex((group) => !group.project);
  if (none > 0) list.push(...list.splice(none, 1));
  return list;
}

/** The pointer that stays on a page for one conversation (page-marks.ts), if it is on this page. */
interface PickerMarks {
  threadId: string;
  title: string;
  pointing: boolean;
}

/**
 * What the picker offers to send, in the order of its row of icons: the address, a screenshot, pointing at parts (while
 * the pointer is on this page: putting it away or taking it up again for its conversation), the selection if any, and
 * the element under the pointer when opened on one.
 */
export function pickerActions(input: { selection: boolean; element: boolean; marks: PickerMarks | null; board?: boolean }): PickerActionView[] {
  const { marks } = input;
  // A board sends only itself, as its outline, graph and JSON.
  if (input.board) return [{ id: 'board', name: 'Board', says: 'Send the board: its outline, graph and JSON' }];
  const actions: PickerActionView[] = [
    { id: 'address', name: 'Address', says: 'Send the address' },
    { id: 'picture', name: 'Picture', says: 'Send a picture of the page' },
    marks?.pointing
      ? { id: 'point', name: 'Stop pointing', says: `Stop pointing at parts for “${agentTitle(marks.title)}”` }
      : marks
        ? { id: 'point', name: 'Point at more', says: `Point at more parts for “${agentTitle(marks.title)}”` }
        : { id: 'point', name: 'Point at parts', says: 'Point at parts of the page: each press on the page marks one' },
  ];
  if (input.selection) actions.push({ id: 'selection', name: 'Selection', says: 'Ask about the selection' });
  if (input.element) actions.push({ id: 'element', name: 'Element', says: 'Send the element under the pointer' });
  return actions;
}

/** The action selected when the picker opens: the requested one if offered, else the address. */
export function firstAction(actions: readonly PickerActionView[], want: PickerAction): PickerAction {
  return actions.some((action) => action.id === want) ? want : 'address';
}

/**
 * The page context menu entry that opens the picker, by what was under the pointer: text the user selected (the caller
 * tells it apart from the word a right-click selects by itself), an element of the page, or the page.
 */
export function contextEntry(selection: boolean, element: boolean): { label: string; want: PickerAction } {
  if (selection) return { label: 'Ask an Agent About the Selection…', want: 'selection' };
  if (element) return { label: 'Send This Element to an Agent…', want: 'element' };
  return { label: 'Send to an Agent…', want: 'address' };
}

/** The toast text after a send: to whom, and in which project. */
export function sentWords(title: string, project: string | null): string {
  return `Sent to “${agentTitle(title)}”${project ? ` · ${project}` : ''}`;
}

/** The toast text after a send to several conversations at once. */
export function sentToMany(count: number): string {
  return `Sent to ${count} conversations`;
}

// ----- placement ----------------------------------------------------------------------------------

/**
 * The card's sizes in window points (styles/picker.css draws them): the icon row with its rule, the list's vertical
 * padding, a project head, a conversation row, the start row with its rule, and the start row alone when the space has
 * no conversation. Ask About This Page: the list's first row with its rule (`chat`), or with no conversation a list of
 * its own with padding (`chatAlone`).
 */
export const PICKER = { width: 320, minWidth: 220, acts: 47, listPad: 4, head: 26, row: 42, foot: 37, alone: 44, chat: 47, chatAlone: 50, edge: 8 } as const;
/** Room around the card for its shadow; the view covers it and the page fades the shadow out before the view's edges. */
export const PICKER_MARGIN = { left: 14, top: 8, right: 14, bottom: 22 } as const;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The card's height for this many project heads and conversations (plus Ask About This Page, `chat`), before the window clips it. */
export function pickerHeight(groups: number, rows: number, chat = false): number {
  if (rows === 0) return chat ? PICKER.chatAlone + PICKER.foot : PICKER.alone;
  return PICKER.acts + PICKER.listPad * 2 + (chat ? PICKER.chat : 0) + groups * PICKER.head + rows * PICKER.row + PICKER.foot;
}

/**
 * Where the card goes in a window of `win` points: from the anchor (under the bar's button, right-aligned to it: `end`;
 * at the pointer: `start`), kept `PICKER.edge` inside the window, below the anchor, above it if there is no room below,
 * else as low as it fits, and as tall as the window allows (its list scrolls). `bounds` is the view's box in the window,
 * `card` the card's box inside the view.
 */
export function pickerPlace(anchor: { x: number; y: number; align: 'start' | 'end' }, content: number, win: { width: number; height: number }): { bounds: Box; card: Box; above: boolean } {
  const edge = PICKER.edge;
  const width = Math.round(Math.max(Math.min(PICKER.width, win.width - 2 * edge), Math.min(PICKER.minWidth, win.width)));
  const height = Math.round(Math.max(0, Math.min(content, win.height - 2 * edge)));
  const left = anchor.align === 'end' ? anchor.x - width : anchor.x;
  const x = Math.max(0, Math.round(Math.min(Math.max(left, edge), win.width - width - edge)));
  let y: number;
  let above = false;
  if (anchor.y + height <= win.height - edge) y = anchor.y;
  else if (anchor.y - height >= edge) {
    y = anchor.y - height;
    above = true;
  } else y = win.height - edge - height;
  y = Math.max(0, Math.round(y));
  const m = PICKER_MARGIN;
  return {
    bounds: { x: x - m.left, y: y - m.top, width: width + m.left + m.right, height: height + m.top + m.bottom },
    card: { x: m.left, y: m.top, width, height },
    above,
  };
}

// ----- validating what comes back ------------------------------------------------------------------

/** What main offered for one page: what the view may send back, and what it needs to do it. */
export interface PickerOffer {
  id: string;
  itemId: string;
  actions: readonly PickerAction[];
  threads: readonly string[];
  /** The conversation that owns the pointer on this page: pointing goes to it alone. */
  pointOwner: string | null;
  /** The text selected when the picker opened ('' for none). */
  selection: string;
  /** The point in the page's view it was opened on (context menu), to find the element there. */
  element: { x: number; y: number } | null;
  /** The toast text for each offered conversation. */
  names: Readonly<Record<string, { title: string; project: string | null }>>;
  /** Whether Ask About This Page was offered. */
  chat?: boolean;
}

/** Why the view's request is refused, or null if the open picker offered that action and conversation. */
export function pickerRefusal(offer: PickerOffer | null, request: { id: string; threadId: string; action: PickerAction }): string | null {
  if (!offer || offer.id !== request.id) return 'not the picker that is open';
  if (!offer.actions.includes(request.action)) return 'that was not offered for this page';
  if (!offer.threads.includes(request.threadId)) return 'that conversation was not offered for this page';
  if (request.action === 'point' && offer.pointOwner !== null && request.threadId !== offer.pointOwner) return 'the pointer on this page is for another conversation';
  return null;
}
