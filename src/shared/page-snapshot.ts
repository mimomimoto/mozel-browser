// A lent tab's page as an agent reads it (docs/decisions/0019-agent-browsing.md): the lines the
// page-side tool made (main/page-tool.ts) put into words, made to fit, narrowed (within a part, lines that hold some
// words, from a ref on), and the difference between two looks at one page, which every action answers with. Pure.

/** One line of a snapshot: its depth, its words, its ref, and its kind (what may be left out first). */
export interface PageNode {
  d: number;
  t: string;
  ref?: string;
  /** act: can be pressed or filled; head: a heading; box: a landmark or a dialog; text: words; frame: a frame; note: Mozel's. */
  k: 'act' | 'head' | 'box' | 'text' | 'frame' | 'note';
  /** A frame of another site: its box in the page, for the caller to put its lines under. */
  frame?: { x: number; y: number; w: number; h: number };
}

/** How long a snapshot may be, in characters, when an agent asks for one; and an action's answer. */
export const SNAPSHOT_MAX = 24_000;
export const CHANGES_MAX = 8_000;
/** How many lines a find gives at most. */
export const FIND_MAX = 60;

const REF = /^(?:f\d+)?e\d+$/;
export const isRef = (ref: string): boolean => REF.test(ref);

/** A line as it is shown: indented by its depth. */
export function lineOf(node: PageNode, mark = ''): string {
  return `${mark}${'  '.repeat(Math.min(node.d, 12))}- ${node.t}`;
}

const size = (nodes: readonly PageNode[]): number => nodes.reduce((sum, node) => sum + Math.min(node.d, 12) * 2 + node.t.length + 3, 0);

/**
 * Lines that fit in `max` characters: all of them where they fit; else without the lines of words (headings, fields and
 * what can be pressed stay); else the first four fifths and the last fifth, with a line that says what was left out and
 * how to read it (a menu drawn at the end of a page, as many sites draw it, stays in sight).
 */
export function fitLines(nodes: readonly PageNode[], max = SNAPSHOT_MAX): { lines: string[]; left: string | null } {
  if (size(nodes) <= max) return { lines: nodes.map((node) => lineOf(node)), left: null };
  const kept = nodes.filter((node) => node.k !== 'text');
  const words = nodes.length - kept.length;
  const wordsNote = words > 0 ? `${words} lines of words were left out to keep this short (page_read reads them; browser_snapshot with find gives the lines that hold some words).` : null;
  if (size(kept) <= max) return { lines: kept.map((node) => lineOf(node)), left: wordsNote };
  const head: PageNode[] = [];
  let used = 0;
  for (const node of kept) {
    const cost = Math.min(node.d, 12) * 2 + node.t.length + 3;
    if (used + cost > max * 0.8) break;
    head.push(node);
    used += cost;
  }
  const tail: PageNode[] = [];
  used = 0;
  for (let index = kept.length - 1; index >= head.length; index -= 1) {
    const node = kept[index]!;
    const cost = Math.min(node.d, 12) * 2 + node.t.length + 3;
    if (used + cost > max * 0.2) break;
    tail.unshift(node);
    used += cost;
  }
  const skipped = kept.slice(head.length, kept.length - tail.length);
  const firstRef = skipped.find((node) => node.ref)?.ref;
  const gap = `… ${skipped.length} lines in the middle of the page were left out here${firstRef ? `: browser_snapshot with from: ${firstRef} goes on from there` : ''}; within: a part’s ref, or find: some words, gives one part.`;
  return { lines: [...head.map((node) => lineOf(node)), gap, ...tail.map((node) => lineOf(node))], left: wordsNote };
}

/** The lines of one part: the line of `ref` and everything under it; null where no line has that ref. */
export function withinNodes(nodes: readonly PageNode[], ref: string): PageNode[] | null {
  const at = nodes.findIndex((node) => node.ref === ref);
  if (at === -1) return null;
  const top = nodes[at]!;
  const out: PageNode[] = [{ ...top, d: 0 }];
  for (let index = at + 1; index < nodes.length && nodes[index]!.d > top.d; index += 1) out.push({ ...nodes[index]!, d: nodes[index]!.d - top.d });
  return out;
}

/** The lines from the line of `ref` on; null where no line has that ref. */
export function fromNodes(nodes: readonly PageNode[], ref: string): PageNode[] | null {
  const at = nodes.findIndex((node) => node.ref === ref);
  return at === -1 ? null : nodes.slice(at);
}

/** The lines that hold these words (any case), each with the lines it stands under, at most FIND_MAX matches. */
export function findNodes(nodes: readonly PageNode[], words: string): { nodes: PageNode[]; matches: number } {
  const wanted = words.toLowerCase().replace(/\s+/g, ' ').trim();
  const keep = new Set<number>();
  let matches = 0;
  nodes.forEach((node, index) => {
    if (matches >= FIND_MAX || !node.t.toLowerCase().includes(wanted)) return;
    matches += 1;
    keep.add(index);
    // The lines it stands under: each nearest line above it of a lower depth.
    let depth = node.d;
    for (let up = index - 1; up >= 0 && depth > 0; up -= 1) {
      if (nodes[up]!.d < depth) {
        keep.add(up);
        depth = nodes[up]!.d;
      }
    }
  });
  return { nodes: [...keep].sort((a, b) => a - b).map((index) => nodes[index]!), matches };
}

/** What a line is known by from one look to the next: its ref where it has one (its state may change), else its words. */
const keyOf = (node: PageNode): string => (node.ref ? `ref:${node.ref}` : `${node.k}:${node.t}`);

/**
 * What changed between two looks at the same page: the lines that came (+) or changed (~), each under the line it stands
 * in (unmarked, for where it is), and how many went. `none` where nothing changed; null where the change is so large
 * that the whole page says it better (more than half the lines are new, or the words would not fit in `max`).
 */
export function pageChanges(before: readonly PageNode[], after: readonly PageNode[], max = CHANGES_MAX): { none: true } | { text: string; added: number; changed: number; removed: number } | null {
  const had = new Map<string, number>();
  const was = new Map<string, string>();
  for (const node of before) {
    const key = keyOf(node);
    had.set(key, (had.get(key) ?? 0) + 1);
    if (node.ref) was.set(key, node.t);
  }
  const marks: Array<'' | '+' | '~'> = [];
  let added = 0;
  let changed = 0;
  for (const node of after) {
    const key = keyOf(node);
    const left = had.get(key) ?? 0;
    if (left > 0) {
      had.set(key, left - 1);
      if (node.ref && was.get(key) !== node.t) {
        marks.push('~');
        changed += 1;
      } else marks.push('');
    } else {
      marks.push('+');
      added += 1;
    }
  }
  const inAfter = new Map<string, number>();
  for (const node of after) inAfter.set(keyOf(node), (inAfter.get(keyOf(node)) ?? 0) + 1);
  const gone: PageNode[] = [];
  const counted = new Map<string, number>();
  for (const node of before) {
    const key = keyOf(node);
    counted.set(key, (counted.get(key) ?? 0) + 1);
    if (counted.get(key)! > (inAfter.get(key) ?? 0)) gone.push(node);
  }
  const removed = gone.length;
  if (added === 0 && changed === 0 && removed === 0) return { none: true };
  if (after.length > 0 && added > after.length * 0.5 && added > 12) return null;
  // Each marked line with the lines it stands under, once each, in the page's order.
  const show = new Set<number>();
  marks.forEach((mark, index) => {
    if (mark === '') return;
    show.add(index);
    let depth = after[index]!.d;
    for (let up = index - 1; up >= 0 && depth > 0; up -= 1) {
      if (after[up]!.d < depth) {
        show.add(up);
        depth = after[up]!.d;
      }
    }
  });
  const lines = [...show].sort((a, b) => a - b).map((index) => lineOf(after[index]!, marks[index] === '' ? '  ' : `${marks[index]} `));
  const goneActs = gone.filter((node) => node.k === 'act' || node.k === 'box').slice(0, 6);
  if (removed > 0) lines.push(`${removed} ${removed === 1 ? 'line' : 'lines'} went away${goneActs.length > 0 ? `, among them: ${goneActs.map((node) => node.t.replace(/ → .*$/, '')).join('; ')}` : ''}.`);
  const text = lines.join('\n');
  if (text.length > max) return null;
  return { text, added, changed, removed };
}

/** The head of a snapshot: the page, and where it stands. */
export function pageHead(page: { title: string; url: string; scroll: { y: number; height: number; view: number } }): string {
  const screens = page.scroll.view > 0 ? page.scroll.height / page.scroll.view : 1;
  const where = screens <= 1.05 ? 'it fits in one screen' : `${screens.toFixed(1)} screens long, ${page.scroll.y <= 2 ? 'at its top' : `scrolled ${Math.round((page.scroll.y / Math.max(1, page.scroll.height - page.scroll.view)) * 100)}% down`}; the lines cover all of it`;
  return `Page: ${page.title.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled'} · ${page.url} (${where})`;
}

/** What an agent is told when the page has a password field. */
export const PASSWORD_NOTE = 'The page has a password field. Where the user should sign in, ask them in words to press Take Over on the tab and sign in themselves (the tab keeps no sign-in of theirs otherwise); type a password only where the user gave it to you for this.';
