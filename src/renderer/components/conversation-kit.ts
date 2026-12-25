// Small pieces the parts of a conversation share (components/conversation.ts): the marks of calls, times and counts,
// diffs with their line numbers, Mozel's own commands, and how many pictures, pastes and quotes go with a message.

import type { HostProposal } from '../../shared/agent.ts';
import { numberedDiffLines } from '../../shared/tasks.ts';
import { h, type IconName } from '../lib/dom.ts';
import type { ClipKind } from '../../shared/context-clip.ts';

export const IMAGES_MAX = 8;
export const PASTES_MAX = 6;
export const CLIP_ICON: Record<ClipKind, IconName> = { page: 'globe', picture: 'image', selection: 'quote', element: 'inspect', board: 'board', terminal: 'terminal', window: 'monitor' };

/** Commands Mozel answers itself, offered with the agent's own after a slash. */
export const OWN_COMMANDS = [
  { name: 'clear', says: 'A new session here: the agent forgets what was said, the conversation stays', hint: '' },
  { name: 'branch', says: 'A conversation on the side that knows what was said here; what follows is asked there', hint: '<a question>' },
  { name: 'goal', says: 'A goal it works towards over turns, until its answer says it is met; pause, resume or clear it too', hint: '<what “done” means>' },
  { name: 'every', says: 'These words into this conversation again and again, while Mozel is open: every 30m, 2h or 1d', hint: '<30m, 2h or 1d> <the words>' },
];

export const fmtCount = (n: number): string => (n < 1000 ? String(n) : n < 100_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1)}M`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Unsent words of two moments in one field, the earlier first. */
export const joinWords = (first: string, then: string): string => (first.trim() === '' ? then : then.trim() === '' ? first : `${first.replace(/\s+$/, '')}\n\n${then}`);

/** The most quotes that go with one message. */
export const QUOTES_MAX = 6;

/** A time as a clock shows it, with its day when not today. */
export function clock(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** The mark of a call: what it is doing, or how it ended (see the head of conversation.ts). */
export type Mark = 'works' | 'waits' | 'review' | 'quiet' | 'failed';
const MARK_SAYS: Record<Mark, string> = { works: 'Under way', waits: 'Waits for you', review: 'A change to read', quiet: 'Done', failed: 'Did not happen' };

/** At work, the mark is the planet in pixels whose grains twinkle in turn (`.grains`); still under Reduce Motion. */
export const mark = (kind: Mark, title = MARK_SAYS[kind]): HTMLElement => h('span', { class: `cv-mark ${kind}${kind === 'works' ? ' grains' : ''}`, title, attrs: { role: 'img', 'aria-label': title } });

/**
 * A diff with each line's number in its own column (a removed line by its old number) and its +/- sign. Hunk
 * headers are replaced by a quiet gap line. The numbers are not copied with the lines.
 */
export function diffView(diff: string, cls = 'cv-diff'): HTMLElement {
  const pre = h('pre', { class: cls });
  let hunks = 0;
  for (const line of numberedDiffLines(diff)) {
    if (line.kind === 'meta') continue;
    if (line.kind === 'hunk') {
      hunks += 1;
      if (hunks > 1) pre.appendChild(h('span', { class: 'ln gap', title: 'Lines that did not change are left out' }, '…\n'));
      continue;
    }
    pre.appendChild(h('span', { class: `ln ${line.kind}` }, h('span', { class: 'ln-n', attrs: { 'aria-hidden': 'true' } }, line.line === null ? '' : String(line.line)), `${line.text}\n`));
  }
  return pre;
}

export const put = (parent: Element, ...children: Array<Node | string | null>): void => parent.append(...children.filter((child): child is Node | string => child !== null));

export function proposalHead(p: HostProposal): string {
  return p.of === 'bot' ? `New bot: ${p.title}` : p.of === 'import' ? `Import ${p.title}?` : p.title;
}

/** A path relative to `folder` when it is inside it, else the full path. */
export function within(file: string, folder: string): string {
  const bare = (p: string): string => p.replace(/^\/private(?=\/(?:var|tmp)\/)/, '').replace(/\/+$/, '');
  const [f, root] = [bare(file), bare(folder)];
  return root !== '' && f.startsWith(`${root}/`) ? f.slice(root.length + 1) : file;
}
