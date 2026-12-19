// The plan's usage as the agent's program or its host reports it: the meter beside the context ring under a
// conversation's field, and the words its detail card is made of.

import { usageHot, usageMeter, type AgentDriverId, type UsageWindow, type AgentUsage } from '../../shared/agent.ts';
import { agentWords } from '../../shared/host-words.ts';
import { h, icon } from '../lib/dom.ts';
import { rowMeter } from '../lib/dots.ts';
import { clock } from './conversation-kit.ts';

/** How long the pointer rests on the usage meter before its detail opens, in ms. */
export const USAGE_HOVER_MS = 350;
/** Where Claude's plan usage is shown on the web (opened as a tab; Mozel requests nothing from it). */
export const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';
/** Who reported a plan's usage: the host's name for its provider where given, else the program's. */
export const usageProgram = (driver: AgentDriverId, usage?: AgentUsage): string => usage?.source?.name ?? (driver === 'claude' ? 'Claude Code' : driver === 'codex' ? 'Codex' : usage?.provider ? agentWords(usage.provider) : 'The agent');
/** A window's name at the head of its row in the detail: "5 hours", "Week", "Week of Opus". */
export const usageRowName = (window: UsageWindow): string => {
  const name = window.name.replace(/^the /, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};
const usageSaid = (window: UsageWindow): string => {
  const how = window.state === 'reached' ? `${window.name}: reached` : window.used !== null ? `${window.used}% of ${window.name} used` : `${window.name}: near its end`;
  return window.resetsAt !== null ? `${how}, resets ${clock(window.resetsAt)}` : how;
};
/** A short bar of how much of a window is used (reached is full), in the "waits for you" colour when it warns. */
export function usageBar(window: UsageWindow, wide = false): HTMLElement {
  const share = window.state === 'reached' ? 1 : Math.min(1, (window.used ?? (window.state === 'warning' ? 80 : 0)) / 100);
  // Cells, like the volume meter: seven under the field, eighteen in the 72 px card.
  const bar = h('span', { class: `cv-usage-bar${wide ? ' wide' : ''}`, attrs: { 'aria-hidden': 'true' } }, rowMeter(share, wide ? 18 : 7));
  bar.style.setProperty('--share', String(share));
  return bar;
}
/** How much of a window is used: the percentage, or that it is reached and when it resets. */
const usageAmount = (window: UsageWindow): string => (window.state === 'reached' ? (window.resetsAt !== null ? `reached · ${clock(window.resetsAt)}` : 'reached') : window.used !== null ? `${window.used}%` : 'near');

/**
 * The plan's usage beside the context ring: a short bar per window, shortest first, a model's own week only while it
 * warns. From 80 % a window is drawn in the "waits for you" colour; a reached one shows when it resets. A narrow pane
 * keeps only the most used one (`.most`). Pressing or hovering opens every window.
 * Null when nothing can be shown. Where the plan's limits do not apply to the sign-in, a link to claude.ai usage
 * instead (Claude Code only).
 */
export function usageMeterEl(usage: AgentUsage | undefined, now: number): HTMLButtonElement | null {
  if (!usage) return null;
  if (usage.unavailable) {
    if (usage.driver !== 'claude') return null;
    return h(
      'button',
      { class: 'cv-usage-link', type: 'button', title: 'Claude Code reports no plan usage for how it is signed in: see it on claude.ai, in a tab', dataset: { href: CLAUDE_USAGE_URL } },
      icon('external', 12),
      h('span', {}, 'See your usage'),
    );
  }
  const shown = usageMeter(usage, now, false);
  if (shown.length === 0) return null;
  const most = usageMeter(usage, now, true)[0];
  const said = `The plan’s usage, as ${usageProgram(usage.driver, usage)} reports it: ${shown.map(usageSaid).join(' · ')}`;
  const button = h('button', {
    class: `cv-usage${shown.some(usageHot) ? ' hot' : ''}`,
    type: 'button',
    dataset: { driver: usage.driver },
    attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': said },
  });
  for (const window of shown) {
    button.append(
      h(
        'span',
        { class: `cv-usage-w${usageHot(window) ? ' hot' : ''}${window.state === 'reached' ? ' reached' : ''}${window === most ? ' most' : ''}`, dataset: { key: window.key } },
        h('span', { class: 'cv-usage-name' }, window.short),
        usageBar(window),
        h('span', { class: 'cv-usage-pct' }, usageAmount(window)),
      ),
    );
  }
  return button;
}
