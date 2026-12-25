// The agent's cursor: what an agent does in a lent tab, drawn over the page in Mozel's own layer
// (main/agent-layer.ts, renderer/agent-layer.ts) in the agent's team colour, with its name, and the page bar's text
// while an agent drives it. Pure.

/**
 * The eight team hues, night and day, in the order they are given out. Same values as `HUES` in
 * renderer/lib/team-hue.ts and `--team-0` to `--team-7` in tokens.css; a unit test keeps the three in sync.
 */
export const CURSOR_HUES: ReadonlyArray<{ night: string; day: string }> = [
  { night: '#5aac47', day: '#297d0f' },
  { night: '#3d73b6', day: '#3280dd' },
  { night: '#ac78e3', day: '#733ea4' },
  { night: '#bf4a7f', day: '#c65085' },
  { night: '#985a2e', day: '#7a4306' },
  { night: '#d98091', day: '#9c1854' },
  { night: '#7f841d', day: '#8c8b3d' },
  { night: '#7864d7', day: '#7d6aac' },
];

/**
 * The colour of a conversation's cursor: its team mark (`tone`, 0 to 7; a child uses its lead's), else one of the
 * first four hues picked from its id (the four that pass every contrast check), stable across starts.
 */
export function cursorColour(tone: number | null | undefined, threadId: string, dark: boolean): string {
  const hue = CURSOR_HUES[toneIndex(tone, threadId)]!;
  return dark ? hue.night : hue.day;
}

/** The hue's place (0 to 7) for a conversation: its team's mark, else one of the first four from its id. */
export function toneIndex(tone: number | null | undefined, threadId: string): number {
  if (typeof tone === 'number' && Number.isInteger(tone) && tone >= 0) return tone % CURSOR_HUES.length;
  let hash = 0x811c9dc5;
  for (let i = 0; i < threadId.length; i += 1) hash = Math.imul(hash ^ threadId.charCodeAt(i), 0x01000193) >>> 0;
  return hash % 4;
}

/**
 * Distinct hues for agents driving tabs at once: each keeps its own unless an earlier agent in the list holds it, else
 * takes the first free hue. At most eight are distinct.
 */
export function distinctTones(drivers: ReadonlyArray<{ threadId: string; tone: number }>): Map<string, number> {
  const out = new Map<string, number>();
  const held = new Set<number>();
  for (const { threadId, tone } of drivers) {
    if (out.has(threadId)) continue;
    const own = toneIndex(tone, threadId);
    const free = held.has(own) ? [...CURSOR_HUES.keys()].find((index) => !held.has(index)) : own;
    const chosen = free ?? own;
    out.set(threadId, chosen);
    held.add(chosen);
  }
  return out;
}

/** How long the cursor glides to its target before a press lands (ms); under Reduce Motion it jumps, and the press waits a frame. */
export const GLIDE_MS = 260;
export const STILL_MS = 40;
/** How long a press's ripple, a reading's outline and a scroll's sign stay (ms). */
export const RIPPLE_MS = 420;
export const READ_MS = 900;
export const SCROLL_MS = 600;

export interface CursorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Messages to the layer, in the page's own pixels (the layer covers the page's view exactly): the agent's name and
 * colour (once and on change), pointer moves, a press, the field it types into, what it reads, a scroll, and its exit.
 */
export type CursorMessage =
  | { kind: 'agent'; id: string; name: string; colour: string }
  | { kind: 'move'; id: string; x: number; y: number; still: boolean }
  | { kind: 'click'; id: string; x: number; y: number }
  | { kind: 'focus'; id: string; rect: CursorRect }
  | { kind: 'read'; id: string; rect: CursorRect | null }
  | { kind: 'scroll'; id: string; dx: number; dy: number }
  | { kind: 'gone'; id: string };

/** A rect as the page measured it, in the page's own pixels times its zoom; null for what is not one. */
export function rectOf(raw: unknown, zoom: number): CursorRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (key: string): number | null => (typeof r[key] === 'number' && Number.isFinite(r[key]) ? (r[key]) : null);
  const x = n('x');
  const y = n('y');
  const width = n('width');
  const height = n('height');
  if (x === null || y === null || width === null || height === null || width < 0 || height < 0) return null;
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return { x: Math.round(x * z), y: Math.round(y * z), width: Math.round(width * z), height: Math.round(height * z) };
}

export const middleOf = (rect: CursorRect): { x: number; y: number } => ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });

/** The cursor's label: the agent's program and its conversation, short enough for a pill. */
export function cursorName(program: string, title: string): string {
  const who = program.trim() || 'Agent';
  const what = title.replace(/\s+/g, ' ').trim();
  const both = what ? `${who} · ${what}` : who;
  return both.length > 32 ? `${both.slice(0, 31).trimEnd()}…` : both;
}

/** The page's bar while an agent drives it, or while the user took it over. */
export function driveWords(program: string, paused: boolean): string {
  const who = program.trim() || 'An agent';
  return paused ? `You took over from ${who}` : `${who} is using this page`;
}

/** What the agent is told when the user took the tab over while one of its tools was at work in it. */
export const TAKEN_MEANWHILE =
  'The user took over this tab in Mozel (Take Over on the page’s bar) while this was under way: it stopped where it was. Wait until they hand it back (Hand Back), then read the page again before you go on.';

/** What the agent is told of a tab the user took over. */
export const TAKEN_OVER =
  'The user took over this tab in Mozel (Take Over on the page’s bar): nothing was done. Wait until they hand it back (Hand Back), then go on; ask them in words if you need it sooner.';
