// The right sidebar's two levels of dividers: a host starts a section (its mark, its name, a line above), and under it
// each kind it holds has a thin rule with a sign, a word and a + at the right. Orca holds Bot teams, Bots and Agents
// in that order; T3 Code holds Agents.

import type { AgentHostId } from '../../shared/agent-hosts.ts';
import type { KindSectionName } from '../../shared/ipc.ts';

export type HostKind = 'teams' | 'bots' | 'agents';

export interface KindInfo {
  kind: HostKind;
  section: KindSectionName;
  word: string;
  /** The tooltip and accessible name of its +. */
  plus: string;
  /** The accessible name of its sign's fold button ("Fold Orca’s bots"). */
  says: string;
}

const KIND_WORDS: Record<HostKind, { word: string; plus: string; says: string }> = {
  teams: { word: 'Bot teams', plus: 'New bot team', says: 'bot teams' },
  bots: { word: 'Bots', plus: 'New bot', says: 'bots' },
  agents: { word: 'Agents', plus: 'New agent or project', says: 'agents' },
};

/** The kinds under a host, top to bottom: Orca's three while its bots are on (else Agents alone), T3 Code's Agents. */
export function kindsOf(hostId: AgentHostId, botsOn: boolean): KindInfo[] {
  const kinds: HostKind[] = hostId === 'orca' ? (botsOn ? ['teams', 'bots', 'agents'] : ['agents']) : ['agents'];
  return kinds.map((kind) => ({ kind, section: `host:${hostId}:${kind}` as KindSectionName, ...KIND_WORDS[kind] }));
}

/** A kind's 12 pt line sign in the shape of its rows' faces: a rounded square for a bot, a table with three seats for a team, a speech bubble for an agent. */
export function kindSign(kind: HostKind): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset['kind'] = kind;
  const add = (tag: string, attrs: Record<string, string>): void => {
    const el = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    svg.appendChild(el);
  };
  if (kind === 'bots') add('rect', { x: '1.6', y: '1.6', width: '8.8', height: '8.8', rx: '2.6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' });
  else if (kind === 'teams') {
    add('circle', { cx: '6', cy: '6', r: '4.7', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.2' });
    for (const [cx, cy] of [['6', '4.1'], ['4.2', '7.3'], ['7.8', '7.3']] as const) add('circle', { cx, cy, r: '1.15', fill: 'currentColor' });
  } else add('path', { d: 'M2.3 2h7.4c.7 0 1.2.5 1.2 1.2v4.4c0 .7-.5 1.2-1.2 1.2H5.6L3.2 10.6V8.8h-.9c-.7 0-1.2-.5-1.2-1.2V3.2C1.1 2.5 1.6 2 2.3 2z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-linejoin': 'round' });
  return svg;
}
