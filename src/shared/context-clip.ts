// What another surface hands a conversation (a page, its selection, an element, a picture's page, a board, a terminal's
// lines, a window's text) stands beside the field as one chip, not as raw text in it. The chip says where it is from
// and what it is; a press opens what it holds, a second press closes
// it; the user's own words go beside it, and both are sent together.
//
// How it travels: in the message's text as a delimited block after the words (`withClips`), which every host and every
// agent reads as it is (Orca, Mozel's own conversations); a bubble takes the blocks back out as chips (`clipsOf`). To T3
// Code each block becomes one of T3's own context records instead (`clipsToT3`), named by a context link after the words,
// as a board's and a page's own conversations tell theirs; T3's thread gives the records back with the message and
// the bubble shows the same chips (`clipsFromT3`).
//
// Pure: nothing of Electron or the DOM.

import { CONTEXT_HREF, contextLabel, contextParts, MOZEL_CONTEXT, type ContextRecord } from './host-context.ts';

export const CLIP_KINDS = ['page', 'picture', 'selection', 'element', 'board', 'terminal', 'window'] as const;
export type ClipKind = (typeof CLIP_KINDS)[number];

export interface ContextClip {
  kind: ClipKind;
  /** What the chip says: what it is and where it is from ("Page · example.com — Title"). One line. */
  label: string;
  /** What the agent is given: the whole of it. */
  text: string;
}

/** A chip's label at most this long (T3 keeps 200; the chip cuts it with an ellipsis before that). */
const LABEL_MAX = 160;
/** At most this many chips go with one message. */
export const CLIPS_MAX = 12;
/** What a chip of a T3 thread holds when T3 gave the message back without its records. */
export const CLIP_KEPT_ELSEWHERE = '(What this held stays with T3 Code.)';
/** The line before each block: says to the agent what follows, and carries the chip's label. */
const HEAD = 'Context from Mozel: ';
const KIND = /^[a-z]{1,16}$/;

const isKind = (kind: string): kind is ClipKind => (CLIP_KINDS as readonly string[]).includes(kind);
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : flat;
};

/** A clip as it is kept: a label of one line, the text without the line ends at its end. */
export function clip(kind: ClipKind, label: string, text: string): ContextClip {
  return { kind, label: oneLine(label, LABEL_MAX) || kind, text: text.replace(/\s+$/, '') };
}

/** How many words a text holds (for a selection's chip). */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

/** A page's chip: "Page · host — title" (the title left out where it is the host or empty). */
export function pageLabel(prefix: string, host: string, title: string): string {
  const name = oneLine(title, 80);
  return name === '' || name === host ? `${prefix} · ${host}` : `${prefix} · ${host} — ${name}`;
}

/** How many lines a text holds, in words ("1 line", "12 lines"). */
export function linesWords(text: string): string {
  const lines = text.replace(/\n+$/, '').split('\n').length;
  return `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'}`;
}

/** A fence the text cannot close: one backtick more than its longest run, three at least. */
function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  return '`'.repeat(longest + 1);
}

/** One clip as the agent reads it: the head line with its label, then a fence that names Mozel's kind. */
function block(one: ContextClip): string {
  const marks = fenceFor(one.text);
  return `${HEAD}${oneLine(one.label, LABEL_MAX)}\n${marks}mozel-context ${one.kind}\n${one.text}\n${marks}`;
}

/** The message as the agent gets it: the words, then each clip in a block of its own. */
export function withClips(text: string, clips: readonly ContextClip[]): string {
  if (clips.length === 0) return text;
  return [text.trimEnd(), ...clips.map(block)].filter((part) => part !== '').join('\n\n');
}

const BLOCK = /(?:^|\n\n)Context from Mozel: ([^\n]{1,400})\n(`{3,})mozel-context ([a-z]{1,16})\n([\s\S]*?)\n\2(?=\n\n|\n?(?![\s\S]))/g;

/** A sent message (or a kept draft) taken apart again: the words, and each clip in the order it stands. */
export function clipsOf(text: string): { words: string; clips: ContextClip[] } {
  if (!text.includes(HEAD)) return { words: text, clips: [] };
  const clips: ContextClip[] = [];
  const words: string[] = [];
  let from = 0;
  for (const match of text.matchAll(BLOCK)) {
    const kind = match[3] ?? '';
    if (!isKind(kind)) continue;
    words.push(text.slice(from, match.index));
    clips.push({ kind, label: match[1] ?? kind, text: match[4] ?? '' });
    from = match.index + match[0].length;
  }
  if (clips.length === 0) return { words: text, clips };
  words.push(text.slice(from));
  return { words: words.map((part) => part.replace(/^\n+|\n+$/g, '')).filter((part) => part !== '').join('\n\n'), clips };
}

// ----- to T3 Code and back -------------------------------------------------------------------------

const fnv = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/** A record of a clip's: T3's context record of Mozel's kind `mozel-clip`, the chip's kind in its payload. */
export type ClipRecord = ContextRecord & { payload: { text: string; part?: string; clip: ClipKind } };

/**
 * A message for T3: the blocks of the text become T3's context records (one per clip, several where one is longer than T3
 * takes), each named by a context link after the words. No block: the text as it is, and no records.
 */
export function clipsToT3(text: string): { text: string; records: ClipRecord[] } {
  const { words, clips } = clipsOf(text);
  if (clips.length === 0) return { text, records: [] };
  const stamp = fnv(text);
  const records: ClipRecord[] = [];
  clips.forEach((one, index) => {
    const pieces = one.text === '' ? [''] : contextParts(one.text);
    const name = contextLabel(one.label, one.kind);
    pieces.forEach((piece, part) => {
      records.push({
        version: 1,
        contextId: `${one.kind}-${stamp}-${index + 1}-${part + 1}`,
        kind: MOZEL_CONTEXT.clip,
        label: pieces.length === 1 ? name : contextLabel(`${name} (${part + 1}/${pieces.length})`, one.kind),
        payload: pieces.length === 1 ? { text: piece, clip: one.kind } : { text: piece, part: `${part + 1}/${pieces.length}`, clip: one.kind },
      });
    });
  });
  const links = records.map((record) => `[${record.label}](${CONTEXT_HREF}${record.kind}/${record.contextId})`).join(' ');
  return { text: words === '' ? links : `${words}\n\n${links}`, records };
}

const CLIP_LINK = /!?\[([^[\]\n]{0,512})\]\(t3-context:\/\/v1\/mozel-clip\/([a-z]{1,16})-([0-9a-f]{8})-(\d{1,3})-(\d{1,3})\)/g;

/**
 * A message of a T3 thread as Mozel's bubble reads it: the clips' links after the words become the blocks again, from the
 * records T3 gave back with the message (`context`), so that `clipsOf` shows them as the field did. A link whose record
 * is not there keeps its chip, with a word that its content stays with T3.
 */
export function clipsFromT3(text: string, context: unknown): string {
  if (!text.includes('/mozel-clip/')) return text;
  const records = new Map<string, string>();
  const list = context && typeof context === 'object' && Array.isArray((context as { records?: unknown }).records) ? (context as { records: unknown[] }).records : [];
  for (const one of list) {
    if (!one || typeof one !== 'object') continue;
    const record = one as { kind?: unknown; contextId?: unknown; payload?: unknown };
    const payload = record.payload as { text?: unknown } | undefined;
    if (record.kind === MOZEL_CONTEXT.clip && typeof record.contextId === 'string' && typeof payload?.text === 'string') records.set(record.contextId, payload.text);
  }
  const clips: ContextClip[] = [];
  let last = '';
  for (const match of text.matchAll(CLIP_LINK)) {
    const [, label = '', kind = '', stamp = '', index = '', part = ''] = match;
    if (!isKind(kind) || !KIND.test(kind)) continue;
    const id = `${kind}-${stamp}-${index}-${part}`;
    const held = records.get(id);
    const key = `${kind}-${stamp}-${index}`;
    if (part !== '1' && key === last && clips.length > 0) {
      // A further part of the clip before: its text joins it.
      const before = clips[clips.length - 1]!;
      if (held !== undefined && before.text !== CLIP_KEPT_ELSEWHERE) before.text += held;
      continue;
    }
    last = key;
    clips.push({ kind, label: label.replace(/ \(\d+\/\d+\)$/, ''), text: held ?? CLIP_KEPT_ELSEWHERE });
  }
  if (clips.length === 0) return text;
  const words = text.replace(CLIP_LINK, '').replace(/[ \t]+$/gm, '').trimEnd();
  return withClips(words, clips.map((one) => ({ ...one, text: one.text.replace(/\s+$/, '') })));
}
