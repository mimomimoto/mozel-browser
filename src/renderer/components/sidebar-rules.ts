// The list's section rules: a thin line with the section's sign, the sign being the button that folds the section.
// The folds themselves (per space on the left, per window on the right), the hosts' heads with their marks and
// badges, and the kind rules under them.

import { drawBotSummary } from './orca-bots-shelf.ts';
import { kindSign, type KindInfo } from './host-dividers.ts';
import { hostSection, SECTION_NAMES, type KindSectionName, type SectionName } from '../../shared/ipc.ts';
import { HOST_IDS, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import type { SectionMark } from '../../shared/project-sections.ts';
import { showCount } from '../lib/count.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import type { Store, UiState } from '../store.ts';
import { projectGlyph } from '../lib/kind-icon.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';

/** A host's status in a few words for its rule's tooltip; '' while connected. */
export function hostNote(card: AgentHostCard): string {
  const name = card.name;
  switch (card.kind) {
    case 'connected':
    case 'off':
      return '';
    case 'not-running':
      return `${name} is not running`;
    case 'needs-pairing':
      return `${name} is not paired yet (Settings › Agents)`;
    case 'connecting':
      return `Connecting to ${name}…`;
    case 'protocol':
      return `This ${name} speaks a newer protocol than Mozel knows`;
    case 'error':
      return `The link to ${name} stopped on an error`;
  }
}

/** Lays out a host's head as the line that divides the sidebar by provider: a line on each side, the sign in the middle. The right part also holds Orca's bot summary. */
function chapter(rule: HTMLElement): void {
  rule.classList.add('chapter');
  const sign = rule.querySelector(':scope > .rule-sign')!;
  sign.before(h('span', { class: 'rule-line chapter-left' }));
  const line = rule.querySelector(':scope > .rule-line:not(.chapter-left)')!;
  const right = h('span', { class: 'chapter-right' });
  line.replaceWith(right);
  right.append(line);
}

export class SectionRules {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  /**
   * One rule per enabled host, with the host's mark; under it the host's projects with their conversations. Made once
   * per host and kept (its button keeps focus), hidden while the host is off. The projects' own rule (the cube) is for
   * projects no host knows.
   */
  hostRules = new Map<AgentHostId, HTMLElement>();
  /** The kind rules under the hosts' heads (Orca's Bot teams, Bots and Agents; T3 Code's Agents), kept. */
  kindRules = new Map<KindSectionName, HTMLElement>();
  /**
   * The left sidebar's trays grouped by host: a line with the host's mark above each linked host's trays, like the right
   * sidebar's heads; made once and kept. Trays of folders no linked host knows go under the trays' own rule, after them.
   */
  leftHostRules = new Map<AgentHostId, HTMLElement>();
  /** The right sidebar's folded sections, per window, persisted by main (`shell.projectFolds`). */
  private projectFolds: Set<SectionName>;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
    this.projectFolds = new Set(api.boot?.shell?.projectFolds ?? []);
  }

  // ----- folding the list's sections ------------------------------------------

  /** Whether a section of the open space's list is folded (persisted per space by main). */
  folded(section: SectionName): boolean {
    if (this.side === 'right') return this.projectFolds.has(section);
    return this.store.activeSpace()?.folds.includes(section) ?? false;
  }

  /** The right sidebar's fold of a section (per window): persisted by main, drawn at once. */
  private setProjectFold(section: SectionName, folded: boolean): void {
    if (folded) this.projectFolds.add(section);
    else this.projectFolds.delete(section);
    void api.invoke('shell:set', { projectFolds: SECTION_NAMES.filter((one) => this.projectFolds.has(one)) }).catch(() => undefined);
    this.sb.render(this.store.state);
  }

  /** A section folded by a key: its rule's sign updates at once (keyboard-driven changes never animate). */
  private keyFold: SectionName | null = null;

  /** A press on a rule's sign folds or unfolds its section; main persists it for the space. */
  private toggleSection(section: SectionName): void {
    this.keyFold = keyboardDriven() ? section : null;
    if (this.side === 'right') return this.setProjectFold(section, !this.folded(section));
    const space = this.store.activeSpace();
    if (!space) return;
    void api.invoke('space:fold', { spaceId: space.id, section, folded: !this.folded(section) }).catch(this.actions.report);
  }

  /** Unfolds a section that must be visible (a bookmark being renamed, a folder being made). */
  unfold(section: SectionName): void {
    if (this.side === 'right') {
      if (this.folded(section)) this.setProjectFold(section, false);
      return;
    }
    const space = this.store.activeSpace();
    if (space && this.folded(section)) void api.invoke('space:fold', { spaceId: space.id, section, folded: false }).catch(this.actions.report);
  }

  /**
   * Draws a rule's state: open or folded (its button's label says which and what a press does), and while folded the
   * number of hidden entries (nothing for none).
   */
  markRule(ruleEl: HTMLElement, section: SectionName, says: string, note = ''): void {
    const folded = this.folded(section);
    if (ruleEl.classList.contains('folded') !== folded && this.keyFold === section) {
      this.keyFold = null;
      ruleEl.classList.add('instant');
      requestAnimationFrame(() => requestAnimationFrame(() => ruleEl.classList.remove('instant')));
    }
    ruleEl.classList.toggle('folded', folded);
    ruleEl.classList.toggle('open', !folded);
    const sign = ruleEl.querySelector<HTMLElement>(':scope > .rule-sign')!;
    const label = `${folded ? 'Unfold' : 'Fold'} ${says}${note ? ` · ${note}` : ''}`;
    sign.setAttribute('aria-expanded', String(!folded));
    sign.setAttribute('aria-label', label);
    sign.title = label;
    sign.classList.toggle('open', !folded);
  }

  /** A host's line above its trays on the left, like the right sidebar's head: its mark in the middle. */
  leftHostRule(key: AgentHostId, card: AgentHostCard): HTMLElement {
    let rule = this.leftHostRules.get(key);
    if (!rule) {
      const sign = h('span', { class: 'host-sign' }, h('img', { class: 'host-mark', hidden: true, attrs: { alt: '', width: '14', height: '14', draggable: 'false' } }), h('span', { class: 'host-fallback' }, projectGlyph(12)));
      rule = this.makeRule(hostSection(key), 'left-host', sign);
      chapter(rule);
      rule.dataset['host'] = key;
      this.leftHostRules.set(key, rule);
    }
    if (rule.title !== card.name) rule.title = card.name;
    const img = rule.querySelector<HTMLImageElement>('.host-mark')!;
    const fallback = rule.querySelector<HTMLElement>('.host-fallback')!;
    if (card.mark && img.getAttribute('src') !== card.mark) img.src = card.mark;
    img.hidden = !card.mark;
    fallback.hidden = !!card.mark;
    rule.classList.toggle('away', card.kind !== 'connected');
    return rule;
  }

  /**
   * What removes projects from the right sidebar's sections: Mozel's marks (each in its section; a mark without a section
   * applies to all) and what the hosts archived themselves, each in its host's section. A folder already removed
   * (`away`) has nothing to hide.
   */
  sectionMarks(state: UiState): SectionMark[] {
    return [
      ...(state.snapshot?.archivedProjects ?? []).map((one): SectionMark => (one.hostId === undefined ? { root: one.root } : { root: one.root, hostId: one.hostId })),
      ...state.archiveArea.projects.filter((one) => !one.away).map((one): SectionMark => (one.all ? { root: one.root } : { root: one.root, hostId: one.hostId })),
    ];
  }

  /** The hosts that know a folder as a project, archived included (a host's archive drops it from its card's roots). */
  knownBy(root: string, state: UiState): AgentHostId[] {
    const cards = state.hosts.filter((card) => card.enabled);
    return HOST_IDS.filter((one) => cards.some((card) => card.hostId === one && card.roots.includes(root)) || state.archiveArea.projects.some((project) => !project.away && !project.all && project.root === root && project.hostId === one && cards.some((card) => card.hostId === one)));
  }

  /** A section's rule: a thin line with the section's sign at its start; the sign is the button that folds the section. */
  makeRule(section: SectionName, kind: string, sign: Node, ...rest: Node[]): HTMLElement {
    return h(
      'div',
      { class: `side-rule ${kind}`, hidden: true, dataset: { section } },
      h('button', { class: 'chev rule-sign', type: 'button', dataset: { section }, on: { click: () => this.toggleSection(section) } }, h('span', { class: 'ico' }, sign), icon('chevron', 11)),
      h('span', { class: 'rule-line' }),
      ...rest,
    );
  }

  /** Draws Orca's bots at work and asking on its rule after its sign (redrawn only when changed); returns the words. */
  botSummary(rule: HTMLElement, state: UiState): string {
    let el = rule.querySelector<HTMLElement>('.obt-sum');
    if (!el) {
      el = h('span', { class: 'obt-sum', hidden: true });
      // At the right end of the head's line; the mark stays in the middle.
      (rule.querySelector(':scope > .chapter-right') ?? rule).append(el);
    }
    if (!state.orcaBots.on) {
      el.hidden = true;
      return '';
    }
    return drawBotSummary(el, state.orcaBots, [...(state.orcaBots.lines ?? []), ...state.threads]);
  }

  /**
   * A host's head, made once and kept, starting a new group in the list: space above it (none above the first), the
   * host's mark (assets/hosts/) at 14 pt in the middle of a line, as the button that folds the whole host. No name is
   * written: it is the button's accessible name and the tooltip. What waits under the host is a badge at the mark's top
   * right. Away (enabled, not connected), the mark is faint and the tooltip says why; the rows stay.
   */
  hostRule(card: AgentHostCard): HTMLElement {
    let rule = this.hostRules.get(card.hostId);
    if (!rule) {
      // The cube stands in until main has read the host's mark.
      const sign = h('span', { class: 'host-sign' }, h('img', { class: 'host-mark', hidden: true, attrs: { alt: '', width: '14', height: '14', draggable: 'false' } }), h('span', { class: 'host-fallback' }, projectGlyph(12)));
      const section = hostSection(card.hostId);
      rule = this.makeRule(section, 'host-rule chapter', sign);
      rule.dataset['host'] = card.hostId;
      chapter(rule);
      rule.querySelector(':scope > .rule-sign')!.append(h('span', { class: 'host-badge count-n', hidden: true, attrs: { 'aria-hidden': 'true' } }));
      this.hostRules.set(card.hostId, rule);
    }
    // The count is added to the title in `renderProjects`, where it is computed.
    if (!rule.title.startsWith(card.name)) rule.title = card.name;
    const img = rule.querySelector<HTMLImageElement>('.host-mark')!;
    const fallback = rule.querySelector<HTMLElement>('.host-fallback')!;
    if (card.mark && img.getAttribute('src') !== card.mark) img.src = card.mark;
    img.hidden = !card.mark;
    fallback.hidden = !!card.mark;
    rule.classList.toggle('away', card.kind !== 'connected');
    rule.dataset['state'] = card.kind;
    return rule;
  }

  /**
   * A kind's rule under a host's head, made once and kept: the kind's sign (the fold button; on hover the chevron
   * replaces it), its word (a press folds too), while folded the count and a dot when one waits for the user, the thin
   * line, and at the right end a + for a new bot team, bot or agent.
   */
  kindRule(hostId: AgentHostId, info: KindInfo): HTMLElement {
    let rule = this.kindRules.get(info.section);
    if (!rule) {
      rule = this.makeRule(info.section, 'kind-rule', kindSign(info.kind));
      rule.dataset['host'] = hostId;
      rule.dataset['kind'] = info.kind;
      rule.querySelector('.rule-line')!.before(
        h('span', { class: 'kind-word', on: { click: () => this.toggleSection(info.section) } }, info.word),
        h('span', { class: 'kind-count count-n', hidden: true, attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'bead waits kind-wait', hidden: true, attrs: { role: 'img' } }),
      );
      rule.append(h('button', { class: 'kind-plus', type: 'button', title: info.plus, ...(info.kind === 'agents' ? { attrs: { 'aria-haspopup': 'menu' } } : {}), on: { click: (event) => this.sb.projects.kindPlus(hostId, info.kind, event.currentTarget as HTMLElement, event.detail === 0) } }, icon('plus', 12)));
      this.kindRules.set(info.section, rule);
    }
    return rule;
  }

  /** Draws a kind's rule: folded or open, and while folded, its count and whether one waits. */
  markKind(rule: HTMLElement, info: KindInfo, hostName: string, count: number, waits: number): void {
    this.markRule(rule, info.section, `${hostName}’s ${info.says}`);
    const folded = this.folded(info.section);
    const counted = rule.querySelector<HTMLElement>('.kind-count')!;
    counted.hidden = !folded || count === 0;
    if (counted.textContent !== String(count)) counted.textContent = String(count);
    const dot = rule.querySelector<HTMLElement>('.kind-wait')!;
    dot.hidden = !folded || waits === 0;
    const says = `${waits} ${waits === 1 ? 'waits' : 'wait'} for you`;
    if (dot.title !== says) {
      dot.title = says;
      dot.setAttribute('aria-label', says);
    }
  }

  /** A host's badge at the top right of its mark: how many wait for the user, the number alone (`lib/count.ts`). */
  markBadge(rule: HTMLElement, waiting: number): void {
    const badge = rule.querySelector<HTMLElement>('.host-badge');
    if (badge) showCount(badge, waiting);
  }
}
