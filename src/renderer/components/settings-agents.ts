// Settings › Agents: the hosts conversations go through (T3 Code, Orca) and the link to each, the model Mozel itself
// asks for each use, how a conversation is written in, Mozel's tools for agents (with the door), and the hosts used
// with a key.

import type { BridgeState, DoorView, Settings } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { IS_MAC } from '../lib/platform.ts';
import { HOST_KEY_VAULTS, HOST_KEY_WORDS, KEYED_HOSTS, type HostKeysView, type KeyedHost } from '../../shared/host-keys.ts';
import { VAULTS, type VaultId } from '../../shared/vaults.ts';
import { HOST_INFO, conversationWord, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { AI_USES, AI_USE_WORDS, aiChoiceFor, choiceWords, pickModel, type AiChoice, type AiUse, type HostModelCatalog, type HostProvider, type MozelAiSettings } from '../../shared/mozel-ai.ts';
import { whenWords } from '../lib/when-words.ts';
import { row, sectionHead, segmented, toggle } from './settings-rows.ts';
import { focusKey, refocus } from './settings-focus.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'body' | 'refresh' | 'render' | 'report' | 'save' | 'section' | 'settings'>;

export class AgentsPane {
  private readonly host: Host;
  /** Whether each host's key is stored (main never sends the key itself); null until asked. */
  hostKeys: HostKeysView | null = null;
  /** Text typed for a key not yet stored, so a redraw does not lose it. */
  private keyDrafts: Record<KeyedHost, { key: string; email: string; site: string; from: 'key' | VaultId }> = { bitbucket: { key: '', email: '', site: '', from: 'key' }, gitcafe: { key: '', email: '', site: '', from: 'key' }, linear: { key: '', email: '', site: '', from: 'key' }, jira: { key: '', email: '', site: '', from: 'key' } };
  /** The password managers on this Mac a key may be read from (those that need no password given here). */
  private keyVaults: VaultId[] = [];
  /** What was wrong with the last key offered, shown in its row. */
  private keyProblem: { host: KeyedHost; text: string } | null = null;
  /** The door as main last reported it: open or closed, and its port. */
  private door: DoorView = { open: false, port: null };
  /** Settings › Agents › Mozel's own AI as drawn: a choice there redraws only these rows. */
  private aiRows: HTMLElement[] = [];
  /** The newest choice saved from those rows: an older answer arriving after it is not drawn. */
  private aiSaving = 0;
  /** The conversation hosts as main last reported them (shared/agent-hosts.ts): one block each. */
  private hosts: AgentHostCard[] = [];
  private readonly hostLink = new Map<AgentHostId, string>();
  private readonly hostBusy = new Set<AgentHostId>();
  /** The pairing in progress is the one-press one (its button says Pairing..., the field's does not). */
  private readonly hostQuick = new Set<AgentHostId>();
  /** Why the last pairing was refused, under the field until the user types again. */
  private readonly hostProblem = new Map<AgentHostId, string>();
  /** Show was pressed: the pairing field shows what was pasted. */
  private readonly hostReveal = new Set<AgentHostId>();
  /** Pair again was pressed for a host: the pairing field shows beside a working link, to widen its grant. */
  private readonly hostRepair = new Set<AgentHostId>();
  /** What each host offers Mozel's own AI (shared/mozel-ai.ts), as last read; null until asked. */
  private aiCatalogs: HostModelCatalog[] | null = null;
  private aiAsking = false;

  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Settings › Agents: the hosts conversations go through (T3 Code, Orca), the model Mozel itself asks, and how a
   * conversation is written in. Mozel's tools for agents (with the door) and the hosts used with a key come last.
   */
  agentsSection(): HTMLElement {
    const settings = this.host.settings!;
    return h(
      'section',
      { class: 'st-agents' },
      ...this.hostBlocks(settings),
      ...(this.aiRows = this.mozelAiBlock(settings)),
      sectionHead('Conversations', 'How a message is sent, whether the Mac stays awake while an agent works, and dictation.'),
      row(
        'To send',
        segmented(
          [
            { id: 'return', label: IS_MAC ? '↩' : 'Enter', hint: `${IS_MAC ? '↩' : 'Enter'} sends; ${IS_MAC ? '⇧↩' : 'Shift+Enter'} begins a new line` },
            { id: 'command-return', label: IS_MAC ? '⌘↩' : 'Ctrl+Enter', hint: `${IS_MAC ? '⌘↩' : 'Ctrl+Enter'} sends; ${IS_MAC ? '↩' : 'Enter'} begins a new line, as in a document` },
          ],
          settings.agentSendKey,
          (id) => void this.host.save({ agentSendKey: id }),
        ),
      ),
      row(
        'While they work',
        segmented(
          [
            { id: 'awake', label: 'Mac stays awake', hint: 'The Mac does not go to sleep while an agent is at work; the screen may still dim and lock' },
            { id: 'sleep', label: 'Mac may sleep', hint: 'The Mac sleeps as it would; an agent at work stops with it' },
          ],
          settings.agentsAwake ? 'awake' : 'sleep',
          (id) => void this.host.save({ agentsAwake: id === 'awake' }),
        ),
      ),
      row(
        'Dictation',
        h(
          'div',
          { class: 'row-inline' },
          this.dictationField(),
          h('span', { class: 'hint' }, 'A program that turns a recording ({file}) into text. With one, a microphone stands under a conversation’s field; the sound stays on this Mac'),
        ),
      ),
      ...this.browserForT3(),
      ...this.keyedHosts(),
    );
  }

  /**
   * Mozel's tools for the agents T3 Code and Orca run: the door they come through (closed unless the user opens it);
   * their switch, which also opens the door; and for Claude Code and Codex the lines that register Mozel's bridge in
   * their own settings, to copy, or written by Mozel on Write after a confirmation that shows the change. Nothing of the
   * user's is written except on that press.
   */
  private browserForT3(): HTMLElement[] {
    const on = this.host.settings?.t3Browser ?? false;
    const open = this.host.settings?.door ?? false;
    const box = h('div', { class: 'door-rows bridge-rows' });
    const fill = (state: BridgeState): void => {
      clear(box);
      if (!state.on) return;
      for (const agent of state.agents) {
        const words =
          agent.entry === 'ours'
            ? `${agent.file} · has Mozel’s tools`
            : agent.entry === 'other'
              ? `${agent.file} · another program’s server called mozel stands there: Mozel leaves it alone`
              : agent.entry === 'unreadable'
                ? `${agent.file} · cannot be read: copy the lines instead`
                : `Not added yet · Write adds it to ${agent.file}, keeping a copy of the file beside it`;
        const copy = h('button', { class: 'btn sm ghost bridge-copy', type: 'button', title: `Put ${agent.name}’s lines on the clipboard`, disabled: state.script === null, on: { click: () => void api.invoke('bridge:copy', { to: agent.id }).catch(this.host.report) } }, 'Copy');
        const write = h(
          'button',
          {
            class: `btn sm${agent.entry === 'ours' ? ' ghost' : ''} bridge-write`,
            type: 'button',
            title: `Add Mozel’s tools to ${agent.file}: you are shown the change first`,
            disabled: state.script === null || agent.entry === 'ours' || agent.entry === 'other' || agent.entry === 'unreadable',
            on: { click: () => void api.invoke('bridge:write', { to: agent.id }).then(fill).catch(this.host.report) },
          },
          'Write',
        );
        box.append(
          h(
            'div',
            { class: `door-row bridge-row bridge-${agent.id}` },
            h('div', { class: 'door-words' }, h('span', { class: 'door-title' }, agent.name), h('span', { class: 'hint' }, words), h('pre', { class: 'bridge-lines' }, agent.lines)),
            copy,
            write,
          ),
        );
      }
    };
    if (on) void api.invoke('bridge:state').then(fill, () => clear(box));
    return [
      sectionHead(
        'Mozel’s tools for agents',
        'Agents of T3 Code and Orca learn what is open (never a private space or your history) and may ask to arrange the window. Every change asks you first in a card.',
      ),
      row(
        'The door',
        h(
          'div',
          { class: 'row-inline' },
          segmented(
            [
              { id: 'closed', label: 'Closed', hint: 'Nothing listens' },
              { id: 'open', label: this.door.open && this.door.port !== null ? `Open · 127.0.0.1:${this.door.port}` : 'Open', hint: 'Listens on this Mac’s own address only' },
            ],
            open ? 'open' : 'closed',
            (id) => void this.host.save({ door: id === 'open' }),
          ),
          h('span', { class: 'hint' }, 'The way in for Mozel’s tools, on this Mac only: no other machine and no web page comes in'),
        ),
      ),
      row(
        'Mozel’s tools',
        h(
          'div',
          { class: 'row-inline' },
          // Turning it on also opens the door (main/settings.ts).
          toggle('', on, (next) => void this.host.save({ t3Browser: next })),
          h('span', { class: 'hint' }, !on ? 'Off: no agent of T3 Code’s or Orca’s reaches Mozel' : !open ? 'On, but the door is closed: no agent reaches Mozel until you open it' : 'On: an agent reaches Mozel once Claude Code or Codex has the lines below. It drives only the tabs you lend it, without your sign-ins'),
        ),
      ),
      box,
    ];
  }

  async loadHostKeys(): Promise<void> {
    try {
      const { vaults } = await api.invoke('secret:providers');
      this.keyVaults = vaults.filter((id) => HOST_KEY_VAULTS.includes(id));
      this.showHostKeys(await api.invoke('host-key:state'));
    } catch (error) {
      this.host.report(error);
    }
  }

  /** Main reports a key was stored or forgotten (here, or in another window's Settings). */
  setHostKeys(view: HostKeysView): void {
    this.showHostKeys(view);
  }

  private showHostKeys(view: HostKeysView): void {
    const changed = JSON.stringify(view) !== JSON.stringify(this.hostKeys);
    this.hostKeys = view;
    if (changed && this.host.settings && this.host.section === 'Agents') this.host.render();
  }

  /**
   * The hosts used with a key (where no host program handles pull requests or issues). A stored key only says it is
   * stored and can be forgotten; a new one is typed in a masked field and stored by a press or Return. Bitbucket's API
   * token goes with the Atlassian account's email; its access token goes alone.
   */
  private hostKeysList(): HTMLElement {
    const list = h('div', { class: 'schedules' });
    for (const host of KEYED_HOSTS) {
      const words = HOST_KEY_WORDS[host];
      const kept = this.hostKeys?.[host];
      if (kept?.kept) {
        const since = kept.updatedAt ? ` · since ${whenWords(kept.updatedAt)}` : '';
        list.append(
          h(
            'div',
            { class: 'host-key' },
            ((): HTMLElement => {
              const manager = kept.from ? (VAULTS.find((one) => one.id === kept.from)?.name ?? kept.from) : null;
              const said = `${kept.site ? `${kept.site} · ` : ''}${manager ? `From ${manager} · ${kept.reference ?? ''} · read when first needed` : 'Kept in the Keychain'}${kept.email ? ` · with ${kept.email}` : ''}${since}`;
              // A long email is cut in a narrow window: the full line is in the tooltip.
              return h('div', { class: 'schedule-words' }, h('span', { class: 'schedule-title' }, words.name), h('span', { class: 'hint', title: said }, said));
            })(),
            h(
              'button',
              {
                class: 'btn sm ghost',
                type: 'button',
                title: `Forget ${words.name}’s key: Mozel no longer speaks to ${words.name}`,
                on: { click: () => void api.invoke('host-key:forget', { host }).then((view) => this.showHostKeys(view)).catch(this.host.report) },
              },
              'Forget',
            ),
          ),
        );
        continue;
      }
      const draft = this.keyDrafts[host];
      const problem = this.keyProblem?.host === host ? this.keyProblem.text : null;
      // Typed here, or pointed to in a password manager (only the location is stored; the key is read when first needed).
      const manager = draft.from === 'key' ? null : (VAULTS.find((one) => one.id === draft.from) ?? null);
      const key = h('input', {
        class: 'field mono',
        value: draft.key,
        placeholder: manager ? `${manager.ref.placeholder}…` : `${words.key}…`,
        spellcheck: false,
        attrs: { name: `${host}-key`, 'aria-label': manager ? `${words.name}: ${manager.ref.label}` : `${words.name}: ${words.key}`, autocomplete: 'off', autocapitalize: 'off', ...(problem ? { 'aria-invalid': 'true' } : {}) },
      });
      key.type = manager ? 'text' : 'password';
      const source =
        this.keyVaults.length === 0
          ? null
          : h(
              'select',
              { class: 'task-preset host-key-from', title: 'Where the key is', attrs: { 'aria-label': `${words.name}: where the key is` } },
              h('option', { attrs: { value: 'key' } }, 'Key'),
              ...this.keyVaults.map((id) => h('option', { attrs: { value: id } }, VAULTS.find((one) => one.id === id)?.name ?? id)),
            );
      if (source) {
        source.value = draft.from;
        source.addEventListener('change', () => {
          draft.from = source.value as 'key' | VaultId;
          draft.key = '';
          this.keyProblem = null;
          this.host.render();
          this.host.body.querySelector<HTMLInputElement>(`.host-key[data-host="${host}"] input[name="${host}-key"]`)?.focus();
        });
      }
      // Stored by a press or Return; with nothing typed, the press focuses the field. Errors are shown in the row and the
      // field takes focus.
      const keep = (): void => {
        if (draft.key.trim() === '') {
          key.focus();
          return;
        }
        void api
          .invoke('host-key:save', { host, key: draft.key.trim(), email: (host === 'bitbucket' || host === 'jira') && draft.email.trim() !== '' ? draft.email.trim() : null, ...(host === 'jira' ? { site: draft.site.trim() } : {}), ...(draft.from === 'key' ? {} : { vault: draft.from as 'op' | 'pass' | 'dl' | 'lpass' | 'keychain' }) })
          .then((view) => {
            this.keyDrafts[host] = { key: '', email: '', site: '', from: 'key' };
            this.keyProblem = null;
            this.showHostKeys(view);
          })
          .catch((error: unknown) => {
            this.keyProblem = { host, text: (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
            this.host.render();
            this.host.body.querySelector<HTMLInputElement>(`.host-key[data-host="${host}"] input[name="${host}-key"]`)?.focus();
          });
      };
      key.addEventListener('input', () => (draft.key = key.value));
      key.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      const email =
        host === 'bitbucket' || host === 'jira'
          ? h('input', { class: 'field', value: draft.email, placeholder: 'Atlassian email, with an API token…', spellcheck: false, attrs: { name: `${host}-email`, 'aria-label': `${words.name}: the Atlassian account’s email, for an API token`, autocomplete: 'off', autocapitalize: 'off' } })
          : null;
      // Jira's site: the token is sent only to it.
      const site = host === 'jira' ? h('input', { class: 'field', value: draft.site, placeholder: 'Site: acme.atlassian.net', spellcheck: false, attrs: { name: 'jira-site', 'aria-label': 'Jira: your site under atlassian.net', autocomplete: 'off', autocapitalize: 'off' } }) : null;
      site?.addEventListener('input', () => (draft.site = site.value));
      site?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      if (email) email.type = 'email';
      email?.addEventListener('input', () => (draft.email = email.value));
      email?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') keep();
      });
      const button = h('button', { class: 'btn sm', type: 'button', on: { click: keep } }, 'Keep');
      list.append(
        h(
          'div',
          { class: 'host-key host-key-new', attrs: { 'data-host': host } },
          h('div', { class: 'schedule-words' }, h('span', { class: 'schedule-title' }, words.name)),
          h('div', { class: 'host-key-fields' }, ...(source ? [source] : []), ...(site ? [site] : []), ...(email ? [email] : []), key, button, ...(problem ? [h('p', { class: 'hint host-key-problem', attrs: { role: 'alert' } }, problem)] : [])),
        ),
      );
    }
    return list;
  }

  setHosts(cards: AgentHostCard[]): void {
    if (JSON.stringify(cards) === JSON.stringify(this.hosts)) return;
    this.hosts = cards;
    // The hosts changed (connected, paired, off): what they offer Mozel's own AI is read again on the next render.
    this.aiCatalogs = null;
    if (this.host.settings && this.host.section === 'Agents') this.host.render();
  }

  /**
   * Settings › Agents › Mozel's own AI: the model Mozel itself asks, as host, provider, model (and effort where the
   * model has one), once as the default and once per use that differs ("Same as default" otherwise). The lists are the
   * hosts' own catalogs, read live; a host that is off or away says so in the row and offers nothing.
   */
  private mozelAiBlock(settings: Settings): HTMLElement[] {
    const ai = settings.mozelAi;
    const catalogs = this.aiCatalogs ?? [];
    if (this.aiCatalogs === null && !this.aiAsking) {
      this.aiAsking = true;
      void api
        .invoke('hosts:catalog')
        .then((list) => {
          this.aiCatalogs = list;
          if (this.host.settings && this.host.section === 'Agents') this.drawAi();
        })
        .catch(() => undefined)
        .finally(() => {
          this.aiAsking = false;
        });
    }
    const hostsWithProviders = catalogs.filter((one) => one.providers.length > 0);
    const save = (next: MozelAiSettings): void => void this.saveAi(next);
    const providerLabel = (catalog: HostModelCatalog, provider: HostProvider): string => (hostsWithProviders.length > 1 ? `${catalog.name} · ${provider.name}` : provider.name);
    /** The model and effort selects of a choice, filled from its provider's models; a change saves the resulting choice. */
    const modelSelects = (choice: AiChoice, provider: HostProvider | null, onChange: (next: AiChoice) => void, use: string): HTMLElement[] => {
      const models = provider?.models ?? [];
      const picked = pickModel(models, choice.model);
      const model = h('select', { class: `field st-ai-model st-ai-model-${use}`, disabled: provider === null, attrs: { 'aria-label': `The model for ${use === 'default' ? 'the default' : AI_USE_WORDS[use as AiUse].name.toLowerCase()}` } });
      model.append(h('option', { attrs: { value: '', ...(picked === null && choice.model === null ? { selected: '' } : {}) } }, provider ? `${provider.name}’s default` : 'Its default'));
      for (const one of models) model.append(h('option', { attrs: { value: one.id, ...(one.id === picked ? { selected: '' } : {}) } }, one.name));
      if (choice.model !== null && picked === null) model.append(h('option', { attrs: { value: choice.model, selected: '' } }, `${choice.model} (not listed)`));
      model.addEventListener('change', () => onChange({ ...choice, model: model.value || null, effort: null }));
      const efforts = models.find((one) => one.id === picked)?.efforts ?? [];
      if (efforts.length === 0 && choice.effort === null) return [model];
      const effort = h('select', { class: `field st-ai-effort st-ai-effort-${use}`, disabled: provider === null || efforts.length === 0, attrs: { 'aria-label': `Its effort` } });
      effort.append(h('option', { attrs: { value: '', ...(choice.effort === null ? { selected: '' } : {}) } }, 'Its own effort'));
      for (const one of efforts) effort.append(h('option', { attrs: { value: one, ...(one === choice.effort ? { selected: '' } : {}) } }, one));
      if (choice.effort !== null && !efforts.includes(choice.effort)) effort.append(h('option', { attrs: { value: choice.effort, selected: '' } }, `${choice.effort} (not listed)`));
      effort.addEventListener('change', () => onChange({ ...choice, effort: effort.value || null }));
      return [model, effort];
    };
    // The default: host, provider, model, effort.
    const own = ai.default;
    const ownCatalog = catalogs.find((one) => one.hostId === own.hostId) ?? null;
    const ownProvider = ownCatalog?.providers.find((one) => one.instanceId === own.instanceId) ?? null;
    const host = h('select', { class: 'field st-ai-host', disabled: catalogs.length === 0, attrs: { 'aria-label': 'The host Mozel’s own AI runs in' } });
    for (const catalog of catalogs) host.append(h('option', { attrs: { value: catalog.hostId, ...(catalog.hostId === own.hostId ? { selected: '' } : {}) } }, catalog.name));
    if (!ownCatalog) host.append(h('option', { attrs: { value: own.hostId, selected: '' } }, HOST_INFO[own.hostId].name));
    host.addEventListener('change', () => {
      const hostId = host.value as AgentHostId;
      const first = catalogs.find((one) => one.hostId === hostId)?.providers[0];
      save({ ...ai, default: { hostId, instanceId: first?.instanceId ?? own.instanceId, model: null, effort: null } });
    });
    const provider = h('select', { class: 'field st-ai-provider st-ai-provider-default', disabled: !ownCatalog || ownCatalog.providers.length === 0, attrs: { 'aria-label': 'The provider for the default' } });
    for (const one of ownCatalog?.providers ?? []) provider.append(h('option', { attrs: { value: one.instanceId, ...(one.instanceId === own.instanceId ? { selected: '' } : {}) } }, one.name));
    if (!ownProvider) provider.append(h('option', { attrs: { value: own.instanceId, selected: '' } }, `${own.instanceId} (not ready)`));
    provider.addEventListener('change', () => save({ ...ai, default: { ...own, instanceId: provider.value, model: null, effort: null } }));
    const ownSays = ownCatalog?.why ? `${ownCatalog.why}. Mozel’s own AI needs it: until then page questions and the helpers say so where they are asked` : !ownProvider ? `${ownCatalog?.name ?? HOST_INFO[own.hostId].name} has no provider “${own.instanceId}” ready: choose another` : `${choiceWords(catalogs, own)}: what every use below runs on unless it says otherwise`;
    const rows: HTMLElement[] = [
      sectionHead('Mozel’s own AI', 'The model Mozel itself asks for its own work, apart from your conversations. Chosen from what T3 Code and Orca offer; each use may differ from the default.'),
      // The chosen provider's own mark before its picker.
      row('Default', h('div', { class: 'row-inline st-ai-row st-ai-default' }, h('div', { class: 'st-ai-picks' }, host, providerMark(own.instanceId, 16), provider, ...modelSelects(own, ownProvider, (next) => save({ ...ai, default: next }), 'default')), h('span', { class: 'hint st-ai-says st-ai-says-default' }, ownSays))),
    ];
    // Each use: the same as the default, or its own provider (and model, effort).
    for (const use of AI_USES) {
      // The helpers may be off as a whole (the setting `lightModel`): nothing is then asked automatically.
      const off = use === 'helpers' && !settings.lightModel;
      const chosen = ai.uses[use] ?? null;
      const effective = aiChoiceFor(ai, use);
      const useCatalog = chosen ? (catalogs.find((one) => one.hostId === chosen.hostId) ?? null) : null;
      const useProvider = chosen ? (useCatalog?.providers.find((one) => one.instanceId === chosen.instanceId) ?? null) : null;
      const pick = h('select', { class: `field st-ai-provider st-ai-provider-${use}`, attrs: { 'aria-label': `The provider for ${AI_USE_WORDS[use].name.toLowerCase()}` } });
      if (use === 'helpers') pick.append(h('option', { attrs: { value: 'off', ...(off ? { selected: '' } : {}) } }, 'Off'));
      pick.append(h('option', { attrs: { value: '', ...(chosen === null && !off ? { selected: '' } : {}) } }, use === 'quick' ? 'The host’s own default' : `Same as default (${choiceWords(catalogs, ai.default)})`));
      for (const catalog of hostsWithProviders) for (const one of catalog.providers) pick.append(h('option', { attrs: { value: `${catalog.hostId}:${one.instanceId}`, ...(!off && chosen && chosen.hostId === catalog.hostId && chosen.instanceId === one.instanceId ? { selected: '' } : {}) } }, providerLabel(catalog, one)));
      if (!off && chosen && !useProvider) pick.append(h('option', { attrs: { value: `${chosen.hostId}:${chosen.instanceId}`, selected: '' } }, `${HOST_INFO[chosen.hostId].name} · ${chosen.instanceId} (not ready)`));
      const withUse = (next: AiChoice | null): MozelAiSettings => {
        const uses = { ...ai.uses };
        if (next) uses[use] = next;
        else delete uses[use];
        return { ...ai, uses };
      };
      // Off keeps the helpers' chosen model for what the user asks for by a press; any other choice turns them on.
      const light = use === 'helpers' ? true : undefined;
      pick.addEventListener('change', () => {
        if (pick.value === 'off') return void this.saveAi(ai, false);
        if (pick.value === '') return void this.saveAi(withUse(null), light);
        const [hostId, ...rest] = pick.value.split(':');
        void this.saveAi(withUse({ hostId: hostId as AgentHostId, instanceId: rest.join(':'), model: null, effort: null }), light);
      });
      const says = off
        ? `Off: no summaries, task names or guesses are asked by themselves; what you ask for by a press runs on ${choiceWords(catalogs, effective)}`
        : chosen && useCatalog?.why ? `${useCatalog.why}: ${AI_USE_WORDS[use].name.toLowerCase()} say so until it is back` : chosen && !useProvider ? `Not ready in ${HOST_INFO[chosen.hostId].name}: ${AI_USE_WORDS[use].name.toLowerCase()} say so until it is` : `${chosen ? `${choiceWords(catalogs, effective)}. ` : ''}${AI_USE_WORDS[use].says}`;
      rows.push(row(AI_USE_WORDS[use].name, h('div', { class: `row-inline st-ai-row st-ai-use st-ai-use-${use}` }, h('div', { class: 'st-ai-picks' }, off ? null : providerMark(effective.instanceId, 16), pick, ...(chosen && !off ? modelSelects(chosen, useProvider, (next) => save(withUse(next)), use) : [])), h('span', { class: `hint st-ai-says st-ai-says-${use}` }, says))));
    }
    return rows;
  }

  /**
   * Redraws only Mozel's own AI rows in place: focus stays on the select it was on (found by class: each select names its
   * use), and nothing above or below moves.
   */
  private drawAi(): void {
    const settings = this.host.settings;
    const first = this.aiRows[0];
    if (!settings || !first?.isConnected) {
      if (settings && this.host.section === 'Agents') this.host.render();
      return;
    }
    const holder = first.parentElement!;
    const focused = focusKey(holder);
    // Scroll position is kept by hand too: with the rows at the top of the view, the browser's scroll anchor would be among them.
    const scroller = this.host.body.closest<HTMLElement>('.panel');
    const top = scroller?.scrollTop ?? 0;
    const fresh = this.mozelAiBlock(settings);
    first.before(...fresh);
    for (const row of this.aiRows) row.remove();
    this.aiRows = fresh;
    if (scroller) scroller.scrollTop = top;
    if (focused) refocus(holder, focused);
  }

  /**
   * A choice in Mozel's own AI: drawn at once (its rows only), then saved by main. Only the newest choice's answer is
   * used (with two quick choices the first answer would restore the first), and redrawn only if main saved something else.
   */
  private async saveAi(next: MozelAiSettings, light?: boolean): Promise<void> {
    if (!this.host.settings) return;
    const ask = ++this.aiSaving;
    const lightModel = light ?? this.host.settings.lightModel;
    this.host.settings = { ...this.host.settings, mozelAi: next, lightModel };
    this.drawAi();
    try {
      const saved = await api.invoke('settings:set', light === undefined ? { mozelAi: next } : { mozelAi: next, lightModel });
      if (ask !== this.aiSaving) return;
      const kept = JSON.stringify(saved.mozelAi) === JSON.stringify(next) && saved.lightModel === lightModel;
      this.host.settings = saved;
      if (!kept) this.drawAi();
    } catch (err) {
      this.host.report(err);
      if (ask === this.aiSaving) void this.host.refresh();
    }
  }

  private hostCards(settings: Settings): AgentHostCard[] {
    if (this.hosts.length > 0) return this.hosts;
    return [
      {
        hostId: 't3',
        name: HOST_INFO.t3.name,
        mark: null,
        enabled: settings.t3,
        kind: settings.t3 ? 'connecting' : 'off',
        origin: null,
        version: null,
        label: null,
        projects: 0,
        threads: 0,
        said: '',
        scopes: [],
        capabilities: { pairing: 'link', scopes: true, queue: true, steer: true, projects: true, scratch: true, worktree: true, settle: true, snooze: true, pin: true, archive: true, delete: true, fork: true, markUnread: true, rename: true, autoSettle: true, plan: true, model: true, effort: true, access: true, search: true, openApp: true },
        scopesAsked: [],
        pairingHint: '',
        pairingPlaceholder: '',
        pairingSteps: [],
        pairQuick: null,
        roots: [],
      },
    ];
  }

  private hostBlocks(settings: Settings): HTMLElement[] {
    return this.hostCards(settings).flatMap((card) => this.hostBlock(card));
  }

  /**
   * One block per host: whether Mozel's conversations go through it, the link's state, the pairing link or code given
   * once, and a link to the host for the agents' own settings (Mozel changes none of them). Each part also carries the
   * host's own class (`st-t3-state`).
   */
  private hostBlock(card: AgentHostCard): HTMLElement[] {
    const id = card.hostId;
    const name = card.name;
    const cls = (part: string): string => `st-host-${part} st-${id}-${part}`;
    const on = card.enabled;
    const sw = toggle('', on, (next) => void api.invoke('hosts:enable', { hostId: id, on: next }).catch((error: unknown) => this.host.report(error)));
    sw.setAttribute('aria-label', `Conversations through ${name}`);
    const pairingWords = card.capabilities.pairing === 'code' ? `Not paired yet: type the code ${name} shows below` : card.capabilities.pairing === 'password' ? `${name} asks for its password: paste it below` : card.pairQuick ? `Not paired yet: press Pair with ${name} below` : `Not paired yet: copy a code or link from ${name} and paste it below`;
    const words: Record<AgentHostCard['kind'], string> = {
      // Mozel has no engine of its own to fall back to: off means Mozel holds no conversation through it.
      off: `Off: Mozel holds no conversations through ${name}`,
      'not-running': `${name} is not running: open it, and Mozel connects by itself`,
      'needs-pairing': pairingWords,
      connecting: 'Connecting…',
      connected: `Connected to ${name}${card.version ? ` ${card.version}` : ''}${card.origin ? ` at ${card.origin.replace(/^(?:https?|wss?):\/\//, '')}` : ''} · ${card.projects} ${card.projects === 1 ? 'project' : 'projects'}, ${card.threads} ${conversationWord(id, card.threads)}`,
      protocol: `This ${name} speaks a newer protocol than Mozel knows`,
      error: `The link to ${name} stopped on an error`,
    };
    const kind = on ? card.kind : 'off';
    const said = on && card.said && kind !== 'connected' && card.said !== words[kind] ? card.said : '';
    const open = card.capabilities.openApp ? h('button', { class: `btn sm ${cls('open')}`, type: 'button', title: `The agents’ own settings (models, providers, permissions) are ${name}’s`, on: { click: () => void api.invoke('hosts:open', { hostId: id }).catch((error: unknown) => this.host.report(error)) } }, `Open ${name}`) : null;
    const retry = on && (kind === 'not-running' || kind === 'error' || kind === 'connecting') ? h('button', { class: `btn ghost sm ${cls('retry')}`, type: 'button', on: { click: () => void api.invoke('hosts:retry', { hostId: id }).catch((error: unknown) => this.host.report(error)) } }, 'Try Again') : null;
    const forget = on && card.capabilities.pairing !== 'none' && (kind === 'connected' || kind === 'error' || kind === 'protocol') ? h('button', { class: `btn ghost sm ${cls('forget')}`, type: 'button', title: `Mozel forgets its link; ${name} still lists it until you revoke it there`, on: { click: () => void api.invoke('hosts:forget', { hostId: id }).catch((error: unknown) => this.host.report(error)) } }, 'Forget') : null;
    // The host's own mark beside its name (assets/hosts/NOTICE.md).
    const head = h(
      'div',
      { class: `section-head ${cls('head')}` },
      h('h3', {}, card.mark ? h('img', { class: 'st-host-mark', attrs: { src: card.mark, alt: '', width: '16', height: '16' } }) : icon('bot', 16), name),
      h('p', { class: 'sub' }, `With ${name}, a conversation is ${name}’s and Mozel shows it: what is said in either app is in both, and the agents’ settings stay in ${name}.`),
    );
    // The link's row: its switch, its state, and actions on the link itself (try again, forget it).
    const rows: HTMLElement[] = [head, row(`Through ${name}`, h('div', { class: `row-inline ${cls('link-row')}` }, sw, h('span', { class: `hint ${cls('state')}`, dataset: { state: kind } }, words[kind]), retry, forget))];
    if (said) rows.push(row('', h('p', { class: `hint ${cls('said')}` }, said)));
    // How open the host's door is, shown in every state (some hosts accept every program on this Mac).
    if (on && card.notice) rows.push(row('', h('p', { class: `hint ${cls('notice')}` }, card.notice)));
    // What Mozel asked the host for, scope by scope. T3 never widens a grant, so a credential paired before a scope was
    // added lacks it until the user pairs again.
    const granted = card.scopes;
    const asked = card.capabilities.scopes ? card.scopesAsked : [];
    const lacking = on && kind !== 'needs-pairing' && kind !== 'connecting' ? asked.filter((one) => !granted.includes(one.scope)) : [];
    if (on && kind !== 'needs-pairing' && asked.length > 0) {
      const list = h(
        'div',
        { class: cls('scopes'), role: 'list' },
        ...asked.map((one) => {
          const has = granted.includes(one.scope);
          return h('div', { class: cls('scope'), role: 'listitem', dataset: { scope: one.scope, granted: String(has) } }, h('span', { class: cls('scope-name') }, one.name), h('span', { class: 'hint' }, one.says), h('span', { class: cls('grant') }, has ? 'granted' : 'not granted'));
        }),
      );
      const repair = lacking.length > 0 && !this.hostRepair.has(id) ? h('button', { class: `btn sm ${cls('repair')}`, type: 'button', title: `Paste a new pairing link from ${name}: Mozel asks for every scope again`, on: { click: () => { this.hostRepair.add(id); this.host.render(); } } }, 'Pair again to grant') : null;
      rows.push(row('What Mozel may do', h('div', { class: cls('grants') }, list, ...(repair ? [h('div', { class: 'row-inline' }, repair, h('span', { class: `hint ${cls('lacking')}` }, `${name} granted ${granted.length} of ${asked.length}: a new pairing asks for them all`))] : []))));
    }
    if (on && card.capabilities.pairing !== 'none' && (kind === 'needs-pairing' || (this.hostRepair.has(id) && lacking.length > 0))) {
      const isCode = card.capabilities.pairing === 'code';
      const isPassword = card.capabilities.pairing === 'password';
      const typed = (): string => this.hostLink.get(id) ?? '';
      const busy = (): boolean => this.hostBusy.has(id);
      // What went wrong with the last try, under the field in the host's own terms.
      const problem = this.hostProblem.get(id) ?? '';
      const fieldName = isCode ? 'Pairing code' : isPassword ? 'Password' : 'Pairing code or link';
      // Masked by default (Orca's link works until revoked; T3's code is a one-time secret). Show lets the user check what
      // was pasted.
      const shown = this.hostReveal.has(id);
      const field = h('input', { class: `field ${cls('link')}`, type: shown ? 'text' : 'password', placeholder: card.pairingPlaceholder, spellcheck: false, value: typed(), attrs: { 'aria-label': isPassword ? `Password for ${name}` : `${fieldName} from ${name}`, autocomplete: 'off', autocapitalize: 'off', ...(problem ? { 'aria-invalid': 'true', 'aria-describedby': `st-${id}-problem` } : {}) } });
      const reveal = h('button', { class: `btn ghost sm ${cls('reveal')}`, type: 'button', title: shown ? `Hide the ${fieldName.toLowerCase()}` : `Show the ${fieldName.toLowerCase()} you pasted`, attrs: { 'aria-pressed': String(shown) } }, shown ? 'Hide' : 'Show');
      const pair = h('button', { class: `btn sm ${card.pairQuick ? '' : 'primary '}${cls('pair')}`, type: 'button', disabled: busy() || typed().trim() === '' }, busy() && !this.hostQuick.has(id) ? (isPassword ? 'Connecting…' : 'Pairing…') : isPassword ? 'Connect' : 'Pair');
      const settle = (pairing: Promise<void>, quick: boolean): void => {
        this.hostBusy.add(id);
        if (quick) this.hostQuick.add(id);
        this.hostProblem.delete(id);
        this.host.render();
        let failed = false;
        void pairing
          .then(() => {
            this.hostLink.delete(id);
            this.hostRepair.delete(id);
            this.hostReveal.delete(id);
          })
          .catch((error: unknown) => {
            failed = true;
            const message = error instanceof Error ? error.message : String(error);
            this.hostProblem.set(id, message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
          })
          .finally(() => {
            this.hostBusy.delete(id);
            this.hostQuick.delete(id);
            this.host.render();
            // Focus returns to the pressed control, so the text under it is read next.
            if (failed) document.querySelector<HTMLElement>(quick ? `.st-${id}-quick` : `.st-${id}-link`)?.focus();
          });
      };
      const go = (): void => {
        if (busy() || typed().trim() === '') return;
        settle(api.invoke('hosts:pair', { hostId: id, link: typed().trim() }), false);
      };
      field.addEventListener('input', () => {
        this.hostLink.set(id, field.value);
        pair.disabled = busy() || field.value.trim() === '';
        if (this.hostProblem.delete(id)) {
          field.removeAttribute('aria-invalid');
          field.removeAttribute('aria-describedby');
          document.getElementById(`st-${id}-problem`)?.remove();
        }
      });
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') go();
      });
      pair.addEventListener('click', go);
      reveal.addEventListener('click', () => {
        if (shown) this.hostReveal.delete(id);
        else this.hostReveal.add(id);
        this.host.render();
        document.querySelector<HTMLElement>(`.st-${id}-reveal`)?.focus();
      });
      // One press, nothing to copy, where the host offers it on this Mac (T3 Code's own t3 command).
      if (card.pairQuick) {
        const quickBusy = busy() && this.hostQuick.has(id);
        const quick = h('button', { class: `btn sm primary ${cls('quick')}`, type: 'button', disabled: busy() }, quickBusy ? 'Pairing…' : `Pair with ${name}`);
        quick.addEventListener('click', () => {
          if (!busy()) settle(api.invoke('hosts:pair-quick', { hostId: id }), true);
        });
        rows.push(row('Pair', h('div', { class: `st-host-quick-row ${cls('quick-row')}` }, quick, h('p', { class: `hint ${cls('quick-says')}` }, card.pairQuick))));
      }
      // Where the code is in the host's own app, step by step; the first step opens the app.
      const openStep = card.capabilities.openApp ? h('button', { class: `btn sm ${cls('open-step')}`, type: 'button', on: { click: () => void api.invoke('hosts:open', { hostId: id }).catch((error: unknown) => this.host.report(error)) } }, `Open ${name}`) : null;
      const steps = card.pairingSteps.length > 0 ? h('ol', { class: `st-host-steps ${cls('steps')}`, attrs: { 'aria-label': `Where to find it in ${name}` } }, ...card.pairingSteps.map((step, index) => h('li', {}, h('span', {}, step), index === 0 ? openStep : null))) : null;
      const said = problem ? h('p', { class: `st-host-problem ${cls('problem')}`, attrs: { id: `st-${id}-problem`, role: 'alert' } }, problem) : null;
      const hint = card.pairingHint ? h('p', { class: `hint ${cls('hint')}` }, card.pairingHint) : null;
      rows.push(row(card.pairQuick ? 'Or paste a code' : fieldName, h('div', { class: `st-host-paste ${cls('paste')}` }, steps, h('div', { class: 'row-inline st-host-field-row' }, field, reveal, pair), said, hint)));
    }
    // The agents' own settings (models, providers, permissions) belong to the host: linked here.
    if (open) rows.push(row('Their settings', h('div', { class: `row-inline ${cls('actions')}` }, open)));
    return rows;
  }

  /** The speech-to-text program as a command line, saved on blur or Return. */
  private dictationField(): HTMLElement {
    const now = this.host.settings?.dictation ?? '';
    const field = h('input', { class: 'field wide', value: now, placeholder: 'whisper-cli -m ~/models/ggml-base.bin -nt -f {file}', spellcheck: false, attrs: { 'aria-label': 'The program that writes speech down, as a command line', autocapitalize: 'off', autocomplete: 'off' } });
    const keep = (): void => {
      if (field.value.trim() !== (this.host.settings?.dictation ?? '')) void this.host.save({ dictation: field.value.trim() });
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') keep();
    });
    field.addEventListener('blur', keep);
    return field;
  }

  /** The door was opened or closed. */
  setDoor(door: DoorView): void {
    if (JSON.stringify(door) === JSON.stringify(this.door)) return;
    this.door = door;
    if (this.host.settings && this.host.section === 'Agents') this.host.render();
  }

  /** The hosts a task's pull requests and a conversation's issues (`#`) are read from with the user's key (Settings › Agents). */
  private keyedHosts(): HTMLElement[] {
    return [
      sectionHead(
        'Keys for other services',
        'A key you make at Bitbucket, GitCafe, Linear or Jira: kept encrypted in your Keychain, sent to that service only, never shown again. GitHub, GitLab and the rest use their own programs.',
      ),
      this.hostKeysList(),
    ];
  }
}
