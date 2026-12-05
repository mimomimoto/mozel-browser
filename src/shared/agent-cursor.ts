// The agent's cursor (one for each agent that drives a tab): what an agent does in a lent tab, drawn over the page in
// a layer of Mozel's own (main/agent-layer.ts, renderer/agent-layer.ts) in the agent's team colour, with its name; and
// the words of the page's bar while an agent drives it. Pure: the colours, the messages the layer is sent, the timing,
// the words.

/**
 * The eight team hues, by night and by day, in the order they are given out (the same values as `HUES` in
 * renderer/lib/team-hue.ts and `--team-0` to `--team-7` in tokens.css; a unit test holds the three together).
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
 * The colour of a conversation's cursor: the mark its window's sidebar gave its team (`tone`, 0 to 7: a lead's own, a
 * child its lead's), else one of the first four chosen from its id (the four that pass every check), the same at every
 * start; by night or by day.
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
 * The hues of the agents that drive tabs at once, told apart (one cursor for each agent): each keeps its
 * own where no agent before it in the list holds it, else takes the first hue none holds. Eight at most are apart.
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
 * What the layer is told, each in the page's own pixels (the layer stands exactly over the page's view): who an agent is
 * (its name and colour, once and when they change), where its pointer goes, a press, the field it types into, what it
 * reads, a scroll, and that it is gone.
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

/** The middle of a rect. */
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

/** What the agent is told of a tab the user took over. */
export const TAKEN_OVER =
  'The user took over this tab in Mozel (Take Over on the page’s bar): nothing was done. Wait until they hand it back (Hand Back), then go on; ask them in words if you need it sooner.';
