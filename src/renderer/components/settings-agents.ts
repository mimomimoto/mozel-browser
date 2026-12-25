// Settings › Agents: where the agents run (T3 Code, Orca), the host's model that does Mozel's small jobs, how a message is
// sent, and whether agents may use Mozel. What concerns the agents themselves (their models, providers, permissions) is
// set in their host.

import type { BridgeState, DoorView, Settings } from '../../shared/ipc.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { IS_MAC } from '../lib/platform.ts';
import { HOST_INFO, conversationWord, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { pickModel, providerOf, type AiChoice, type HostModelCatalog } from '../../shared/mozel-ai.ts';
import { row, segmented, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'body' | 'drawNews' | 'render' | 'report' | 'save' | 'section' | 'settings'>;

export class AgentsPane {
  private readonly host: Host;
  /** The hosts as main last reported them (shared/agent-hosts.ts). */
  private hosts: AgentHostCard[] = [];
  /** The door as main last reported it: open or closed, and its port. */
  private door: DoorView = { open: false, port: null };
  /** A code or link being pasted, by host. */
  private readonly pasted = new Map<AgentHostId, string>();
  private readonly pairing = new Map<AgentHostId, 'press' | 'code'>();
  /** Why the last pairing was refused, under the field until the user types again. */
  private readonly problem = new Map<AgentHostId, string>();
  /** Show was pressed: the field shows what was pasted. */
  private readonly revealed = new Set<AgentHostId>();
  /** "Paste a Code" or "Pair Again" was pressed: the field stands under the host. */
  private readonly asked = new Set<AgentHostId>();
  /** The models each host offers for small jobs (shared/mozel-ai.ts), as last read; null until asked. */
  private catalogs: HostModelCatalog[] | null = null;
  private asking = false;

  constructor(host: Host) {
    this.host = host;
  }

  agentsSection(): HTMLElement {
    const settings = this.host.settings!;
    return h(
      'section',
      { class: 'st-agents' },
      ...this.cards(settings).flatMap((card) => this.hostRows(card)),
      ...this.modelRows(settings),
      row(
        'Send with',
        segmented(
          [
            { id: 'return', label: IS_MAC ? '↩' : 'Enter', hint: `${IS_MAC ? '⇧↩' : 'Shift+Enter'} begins a new line` },
            { id: 'command-return', label: IS_MAC ? '⌘↩' : 'Ctrl+Enter', hint: `${IS_MAC ? '↩' : 'Enter'} begins a new line, as in a document` },
          ],
          settings.agentSendKey,
          (id) => void this.host.save({ agentSendKey: id }),
        ),
      ),
      ...this.toolRows(settings),
    );
  }

  setHosts(cards: AgentHostCard[]): void {
    if (JSON.stringify(cards) === JSON.stringify(this.hosts)) return;
    this.hosts = cards;
    // The models they offer are read again with the next drawing.
    this.catalogs = null;
    this.news();
  }

  /** The door was opened or closed. */
  setDoor(door: DoorView): void {
    if (JSON.stringify(door) === JSON.stringify(this.door)) return;
    this.door = door;
    this.news();
  }

  private news(): void {
    if (this.host.settings && this.host.section === 'Agents') this.host.drawNews();
  }

  // ----- the hosts -------------------------------------------------------------------------------

  /** Main's word on each host; before it has come, their names with their switches. */
  private cards(settings: Settings): Array<Partial<AgentHostCard> & Pick<AgentHostCard, 'hostId' | 'name' | 'enabled' | 'kind'>> {
    if (this.hosts.length > 0) return this.hosts;
    return (['t3', 'orca'] as const).map((hostId) => ({ hostId, name: HOST_INFO[hostId].name, enabled: settings[hostId], kind: settings[hostId] ? 'connecting' : 'off' }));
  }

  /** One row a host: its mark and name, its switch, how the link stands; under it the pairing, while there is none. */
  private hostRows(card: ReturnType<AgentsPane['cards']>[number]): HTMLElement[] {
    const { hostId: id, name, capabilities: can } = card;
    const cls = (part: string): string => `st-host-${part} st-${id}-${part}`;
    const kind = card.enabled ? card.kind : 'off';
    const call = (channel: 'hosts:open' | 'hosts:retry' | 'hosts:forget') => () => void api.invoke(channel, { hostId: id }).catch((error: unknown) => this.host.report(error));
    const button = (part: string, words: string, title: string, press: () => void): HTMLElement => h('button', { class: `btn sm ghost ${cls(part)}`, type: 'button', title, on: { click: press } }, words);
    const says: Record<AgentHostCard['kind'], string> = {
      off: 'Off',
      'not-running': 'Not running',
      'needs-pairing': 'Not paired yet',
      connecting: 'Connecting…',
      connected: 'Connected',
      protocol: `This ${name} is newer than Mozel knows`,
      error: card.said || `The link to ${name} stopped`,
    };
    // The details of a link that works are asked for, not shown.
    const details = kind === 'connected' ? `${name}${card.version ? ` ${card.version}` : ''}${card.origin ? ` at ${card.origin.replace(/^(?:https?|wss?):\/\//, '')}` : ''} · ${card.projects ?? 0} ${card.projects === 1 ? 'project' : 'projects'}, ${card.threads ?? 0} ${conversationWord(id, card.threads ?? 0)}` : (card.said ?? '');
    const sw = toggle('', card.enabled, (on) => void api.invoke('hosts:enable', { hostId: id, on }).catch((error: unknown) => this.host.report(error)));
    sw.setAttribute('aria-label', `Conversations through ${name}`);
    const lacking = card.enabled && (kind === 'connected' || kind === 'error') && can?.scopes ? (card.scopesAsked ?? []).filter((one) => !(card.scopes ?? []).includes(one.scope)) : [];
    const rows: HTMLElement[] = [
      h(
        'div',
        { class: 'setting-row' },
        h('span', { class: `label ${cls('head')}` }, card.mark ? h('img', { class: 'st-host-mark', attrs: { src: card.mark, alt: '', width: '16', height: '16' } }) : icon('bot', 16), name),
        h(
          'div',
          { class: `row-inline ${cls('link-row')}` },
          sw,
          h('span', { class: `hint ${cls('state')}`, title: details, dataset: { state: kind } }, says[kind]),
          can?.openApp && (kind === 'not-running' || kind === 'needs-pairing') ? button('open', `Open ${name}`, 'Mozel connects by itself once it runs', call('hosts:open')) : null,
          kind === 'error' || kind === 'connecting' ? button('retry', 'Try Again', `Asks ${name} again now`, call('hosts:retry')) : null,
          can?.pairing !== 'none' && (kind === 'connected' || kind === 'error' || kind === 'protocol') ? button('forget', 'Forget', `Mozel forgets its key; ${name} lists it until you revoke it there`, call('hosts:forget')) : null,
        ),
      ),
    ];
    if (lacking.length > 0)
      rows.push(
        row(
          '',
          h(
            'div',
            { class: 'row-inline' },
            h('span', { class: `hint ${cls('lacking')}` }, `${name} did not allow: ${lacking.map((one) => one.name.charAt(0).toLowerCase() + one.name.slice(1)).join(', ')}`),
            this.asked.has(id)
              ? null
              : button('repair', 'Pair Again', `Asks ${name} for all of it with a new pairing`, () => {
                  this.asked.add(id);
                  this.host.render();
                }),
          ),
        ),
      );
    if (card.enabled && can && can.pairing !== 'none' && (kind === 'needs-pairing' || (lacking.length > 0 && this.asked.has(id)))) rows.push(row('', this.pairPart(card as AgentHostCard)));
    return rows;
  }

  /** The pairing: on one press where the host offers it on this Mac, else (or when asked for) with a code from the host. */
  private pairPart(card: AgentHostCard): HTMLElement {
    const { hostId: id, name } = card;
    const cls = (part: string): string => `st-host-${part} st-${id}-${part}`;
    const under = this.pairing.get(id);
    const begin = (how: 'press' | 'code', pairing: Promise<void>): void => {
      this.pairing.set(id, how);
      this.problem.delete(id);
      this.host.render();
      let failed = false;
      void pairing
        .then(
          () => {
            this.pasted.delete(id);
            this.asked.delete(id);
            this.revealed.delete(id);
          },
          (error: unknown) => {
            failed = true;
            this.problem.set(id, errorWords(error));
          },
        )
        .finally(() => {
          this.pairing.delete(id);
          this.host.render();
          // Focus returns to the pressed control, so the text under it is read next.
          if (failed) this.host.body.querySelector<HTMLElement>(how === 'press' ? `.st-${id}-quick` : `.st-${id}-link`)?.focus();
        });
    };
    const problem = this.problem.get(id);
    const wrong = problem ? h('p', { class: `st-host-problem ${cls('problem')}`, attrs: { id: `st-${id}-problem`, role: 'alert' } }, problem) : null;
    // On one press, and beside it the way by a code, which opens its steps and its field and closes them again.
    const byCode = this.asked.has(id);
    const press = card.pairQuick
      ? h(
          'div',
          { class: 'row-inline' },
          h('button', { class: `btn sm primary ${cls('quick')}`, type: 'button', title: card.pairQuick, disabled: under !== undefined, on: { click: () => begin('press', api.invoke('hosts:pair-quick', { hostId: id })) } }, under === 'press' ? 'Pairing…' : `Pair with ${name}`),
          h(
            'button',
            {
              class: `btn sm ghost ${cls('by-code')}`,
              type: 'button',
              disabled: under !== undefined,
              attrs: { 'aria-expanded': String(byCode) },
              on: {
                click: () => {
                  if (!this.asked.delete(id)) this.asked.add(id);
                  this.host.render();
                  this.host.body.querySelector<HTMLElement>(this.asked.has(id) ? `.st-${id}-link` : `.st-${id}-by-code`)?.focus();
                },
              },
            },
            'Paste a Code',
          ),
        )
      : null;
    if (press && !byCode) return h('div', { class: `st-host-paste ${cls('paste')}` }, press, wrong);
    const typed = (): string => (this.pasted.get(id) ?? '').trim();
    // Masked: Orca's link works until revoked, T3's code is a one-time secret. Show lets the user check what was pasted.
    const shown = this.revealed.has(id);
    const label = card.capabilities.pairing === 'code' ? 'Pairing code' : 'Pairing code or link';
    const field = h('input', { class: `field ${cls('link')}`, type: shown ? 'text' : 'password', placeholder: card.pairingPlaceholder, spellcheck: false, value: this.pasted.get(id) ?? '', attrs: { 'aria-label': `${label} from ${name}`, autocomplete: 'off', autocapitalize: 'off', ...(problem ? { 'aria-invalid': 'true', 'aria-describedby': `st-${id}-problem` } : {}) } });
    const pair = h('button', { class: `btn sm primary ${cls('pair')}`, type: 'button', disabled: under !== undefined || typed() === '' }, under === 'code' ? 'Pairing…' : 'Pair');
    const reveal = h('button', { class: `btn ghost sm ${cls('reveal')}`, type: 'button', title: shown ? `Hide the ${label.toLowerCase()}` : `Show the ${label.toLowerCase()} you pasted`, attrs: { 'aria-pressed': String(shown) } }, shown ? 'Hide' : 'Show');
    const go = (): void => {
      if (!this.pairing.has(id) && typed() !== '') begin('code', api.invoke('hosts:pair', { hostId: id, link: typed() }));
    };
    field.addEventListener('input', () => {
      this.pasted.set(id, field.value);
      pair.disabled = this.pairing.has(id) || typed() === '';
      if (!this.problem.delete(id)) return;
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
      document.getElementById(`st-${id}-problem`)?.remove();
    });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') go();
    });
    pair.addEventListener('click', go);
    reveal.addEventListener('click', () => {
      if (!this.revealed.delete(id)) this.revealed.add(id);
      this.host.render();
      this.host.body.querySelector<HTMLElement>(`.st-${id}-reveal`)?.focus();
    });
    return h(
      'div',
      { class: `st-host-paste ${cls('paste')}` },
      press,
      card.pairingSteps.length > 0 ? h('ol', { class: `st-host-steps ${cls('steps')}`, attrs: { 'aria-label': `Where to find it in ${name}` } }, ...card.pairingSteps.map((step) => h('li', {}, step))) : null,
      h('div', { class: 'row-inline st-host-field-row' }, field, reveal, pair),
      wrong,
    );
  }

  // ----- small jobs ------------------------------------------------------------------------------

  /** The one model Mozel asks for its small jobs, of those the hosts offer (Mozel has none of its own); and whether it writes summaries by itself. */
  private modelRows(settings: Settings): HTMLElement[] {
    this.askCatalogs();
    const own = settings.mozelAi.default;
    const offering = (this.catalogs ?? []).filter((catalog) => catalog.providers.length > 0);
    const found = providerOf(offering, own)?.provider ?? null;
    const running = found ? (pickModel(found.models, own.model) ?? (found.models.find((one) => one.isDefault) ?? found.models[0])?.id ?? null) : null;
    const key = (choice: Pick<AiChoice, 'hostId' | 'instanceId' | 'model'>): string => JSON.stringify([choice.hostId, choice.instanceId, choice.model]);
    const select = h('select', { class: 'field st-ai-model', disabled: offering.length === 0, attrs: { 'aria-label': 'The model for small jobs' } });
    if (running === null) select.append(h('option', { attrs: { value: '', selected: '' } }, own.model ?? own.instanceId));
    for (const catalog of offering)
      for (const provider of catalog.providers)
        select.append(
          h(
            'optgroup',
            { attrs: { label: offering.length > 1 ? `${provider.name} · ${catalog.name}` : provider.name } },
            ...provider.models.map((model) => {
              const value = key({ hostId: catalog.hostId, instanceId: provider.instanceId, model: model.id });
              return h('option', { attrs: { value, ...(running !== null && value === key({ ...own, model: running }) ? { selected: '' } : {}) } }, model.name);
            }),
          ),
        );
    select.addEventListener('change', () => {
      if (select.value === '') return;
      const [hostId, instanceId, model] = JSON.parse(select.value) as [AgentHostId, string, string];
      void this.host.save({ mozelAi: { ...settings.mozelAi, default: { hostId, instanceId, model, effort: null } } });
    });
    const away = this.catalogs?.find((one) => one.hostId === own.hostId)?.why ?? null;
    const says = running !== null || this.catalogs === null ? `Page questions, boards and summaries, through ${HOST_INFO[own.hostId].name}` : (away ?? `${HOST_INFO[own.hostId].name} does not offer it now: choose another`);
    return [
      row('Small jobs', h('div', { class: 'row-inline st-ai-row' }, providerMark(own.instanceId, 16), select, h('span', { class: 'hint st-ai-says' }, says))),
      row('Summaries', h('div', { class: 'row-inline' }, toggle('', settings.lightModel, (lightModel) => void this.host.save({ lightModel })), h('span', { class: 'hint' }, 'Written by that model when an agent ends a turn, for the timeline'))),
    ];
  }

  private askCatalogs(): void {
    if (this.catalogs !== null || this.asking) return;
    this.asking = true;
    void api
      .invoke('hosts:catalog')
      .then((list) => {
        this.catalogs = list;
        this.news();
      })
      .catch(() => undefined)
      .finally(() => (this.asking = false));
  }

  // ----- agents that use Mozel -------------------------------------------------------------------

  /**
   * Whether the agents T3 Code and Orca run may use Mozel (its door opens and closes with it), and, while they may, the
   * programs that know how: Mozel adds itself to a program's own settings on a press, after showing the change.
   */
  private toolRows(settings: Settings): HTMLElement[] {
    const on = settings.agentTools;
    const box = h('div', { class: 'door-rows bridge-rows' });
    const fill = (state: BridgeState): void => {
      clear(box);
      for (const agent of state.agents) {
        const words = agent.entry === 'ours' ? 'Knows Mozel' : agent.entry === 'other' ? `Another program is called mozel in ${agent.file}` : agent.entry === 'unreadable' ? `${agent.file} cannot be read: copy the lines into it` : 'Does not know Mozel yet';
        box.append(
          h(
            'div',
            { class: `door-row bridge-row bridge-${agent.id}` },
            providerMark(agent.id, 16),
            h('div', { class: 'door-words' }, h('span', { class: 'door-title' }, agent.name), h('span', { class: 'hint' }, words)),
            agent.entry === 'ours' ? null : h('button', { class: 'btn sm ghost bridge-copy', type: 'button', title: `The lines for ${agent.file}, on the clipboard`, disabled: state.script === null, on: { click: () => void api.invoke('bridge:copy', { to: agent.id }).catch(this.host.report) } }, 'Copy Lines'),
            agent.entry === 'none' ? h('button', { class: 'btn sm bridge-write', type: 'button', title: `Adds Mozel to ${agent.file}: you are shown the change first`, disabled: state.script === null, on: { click: () => void api.invoke('bridge:write', { to: agent.id }).then(fill).catch(this.host.report) } }, 'Add') : null,
          ),
        );
      }
    };
    if (on) void api.invoke('bridge:state').then(fill, () => clear(box));
    return [
      row(
        'Agents use Mozel',
        h(
          'div',
          { class: 'row-inline' },
          toggle('', on, (agentTools) => void this.host.save({ agentTools })),
          h('span', { class: 'hint', title: this.door.port !== null ? `Listens at 127.0.0.1:${this.door.port}, on this Mac only` : '' }, on ? 'They see what is open and ask before they change anything' : 'Agents may open and read pages here, each time with your leave'),
        ),
      ),
      ...(on ? [row('', box)] : []),
    ];
  }
}
