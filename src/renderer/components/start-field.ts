// The field a new conversation begins in, for a quick chat and for an agent in a project: the words, and at its foot
// the agent that answers and the button that begins. The agent is a chip that opens one menu: the hosts (T3 Code,
// Orca) with their providers on the left, the provider's models and the model's effort on the right, as the hosts'
// own catalogs list them (`hosts:catalog`, shared/mozel-ai.ts); a host that is off or away says why in one line.
// Mozel guesses nothing: an id the host does not list is shown as it is.
//
// Keyboard: the chip opens the menu with Return, Space or ↓ (the keyboard goes to the chosen model); ↑ ↓ walk a column,
// ← → go between the providers and the models (and between the efforts in their row), Return chooses, Escape closes and
// gives the keyboard back to the chip. Opened by a press the menu eases in (160 ms, opacity and a scale from 0.97);
// opened by a key, or with Reduce Motion, it is simply there.

import { HOST_INFO, type AgentHostId } from '../../shared/agent-hosts.ts';
import { chipModelName, choiceWhyNot, pickModel, providerOf, shownModels, type AiChoice, type HostModel, type HostModelCatalog, type HostProvider } from '../../shared/mozel-ai.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { providerMark } from '../lib/provider-mark.ts';
import '../styles/start-field.css';

export interface AgentChipOptions {
  /** The choice it begins with; null: the host's own default. */
  choice: AiChoice | null;
  /** The line at the menu's foot: what the choice is kept for ("Kept for your next quick chat"). */
  keptFor: string;
  /** A choice was made in the menu (a model, or an effort of the chosen model). */
  onChoose: (choice: AiChoice) => void;
}

/** An effort id as the menu's row says it ("xhigh" is "Xhigh"; T3 names them in lower case). */
const effortName = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);
/** The menu keeps this far from the edges of the room it is given (the window, or the box that scrolls it). */
const MENU_MARGIN = 8;
/** Between the chip and the menu (`top: calc(100% + 6px)` in start-field.css). */
const MENU_GAP = 6;
/** The lists are never made lower than three rows: in less room than that the menu stands on its larger side anyway. */
const MENU_LIST_MIN = 96;

/** The chip that names the agent that answers, and its menu. */
export class AgentChip {
  /** The chip and its menu, kept together: the menu is placed under (or over) the chip. */
  readonly el = h('span', { class: 'agc' });
  private readonly chip = h('button', { class: 'agc-chip', type: 'button', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' } });
  private readonly whyEl = h('span', { class: 'agc-why', hidden: true, attrs: { role: 'status' } });
  private readonly menu = h('div', { class: 'agc-menu', hidden: true, attrs: { role: 'dialog', 'aria-label': 'The agent that answers' } });
  private readonly options: AgentChipOptions;
  private choice: AiChoice | null;
  private catalogs: HostModelCatalog[] = [];
  private marks = new Map<string, string>();
  /** The provider whose models the right column shows (the chosen one until another is pressed). */
  private viewing: { hostId: string; instanceId: string } | null = null;
  /** The providers whose folded models were unfolded while the menu is open. */
  private readonly unfolded = new Set<string>();
  private asked = 0;
  /** The side the menu opened on (under the chip, or over it), kept while it stays open. */
  private side: 'down' | 'up' | null = null;
  /** A window made smaller or larger while the menu is open: it is placed again in the room there is. */
  private readonly replace = (): void => {
    if (!this.menu.hidden) this.place();
  };

  constructor(options: AgentChipOptions) {
    this.options = options;
    this.choice = options.choice;
    this.el.append(this.chip, this.whyEl, this.menu);
    this.chip.addEventListener('click', () => (this.menu.hidden ? this.open() : this.close(true)));
    this.chip.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && this.menu.hidden) {
        event.preventDefault();
        this.open();
      }
    });
    this.menu.addEventListener('keydown', (event) => this.key(event));
    // A press elsewhere, or the keyboard leaving the chip and its menu, closes it.
    document.addEventListener('pointerdown', (event) => {
      if (!this.menu.hidden && event.target instanceof Node && !this.el.contains(event.target)) this.close(false);
    }, true);
    this.el.addEventListener('focusout', (event) => {
      const next = event.relatedTarget;
      if (!this.menu.hidden && next instanceof Node && !this.el.contains(next)) this.close(false);
    });
    this.drawChip();
    void this.refresh();
  }

  /** The choice now (null: the host's own default). */
  get value(): AiChoice | null {
    return this.choice;
  }

  /** A choice set from outside (a prompt link, a draft kept for later); null: the host's own default. */
  set(choice: AiChoice | null): void {
    // A project of one host takes that host's agents only: another host's choice gives way to this host's default.
    this.choice = choice !== null && this.only !== null && choice.hostId !== this.only.hostId ? null : choice;
    this.drawChip();
    if (!this.menu.hidden) this.drawMenu();
  }

  /** The host the task's project belongs to, whose agents alone can begin it; null: any host's. */
  private only: { hostId: AgentHostId; project: string } | null = null;

  /**
   * The chosen project belongs to this host: the menu offers this host's agents, says of every other host why not, and
   * the chip's default is this host's. Null: a folder no host knows; any host may begin it.
   */
  limitTo(hostId: AgentHostId | null, project: string): void {
    const was = this.only?.hostId ?? null;
    if (was === hostId && (hostId === null || this.only?.project === project)) return;
    this.only = hostId === null ? null : { hostId, project };
    if (this.choice !== null && hostId !== null && this.choice.hostId !== hostId) this.choice = null;
    if (was !== hostId) this.viewing = null;
    this.drawChip();
    if (!this.menu.hidden) this.drawMenu();
  }

  /** The host the chip's choice begins on: its own, the project's host, else the first that lists providers. */
  get host(): AgentHostId | null {
    return this.choice?.hostId ?? this.only?.hostId ?? this.defaultHost()?.hostId ?? null;
  }

  /** Why the choice cannot begin now, in words (its host off or away, its provider not ready); null when it can. */
  whyNot(): string | null {
    if (this.choice === null && this.only !== null) {
      const own = this.catalogs.find((one) => one.hostId === this.only!.hostId);
      return own && own.providers.length === 0 ? (own.off ? `${own.name} is off: turn it on in Settings › Agents` : (own.why ?? `${own.name} has no agent ready`)) : null;
    }
    if (this.choice === null) return this.catalogs.length > 0 && !this.catalogs.some((one) => one.providers.length > 0) ? (this.catalogs[0]?.why ?? null) : null;
    return this.catalogs.length === 0 ? null : choiceWhyNot(this.catalogs, this.choice);
  }

  /** The hosts' catalogs and marks read again (each time the menu opens, and once at first). */
  async refresh(): Promise<void> {
    const asked = (this.asked += 1);
    const [catalogs, cards] = await Promise.all([api.invoke('hosts:catalog').catch(() => null), api.invoke('hosts:state').catch(() => null)]);
    if (asked !== this.asked) return;
    if (catalogs) this.catalogs = catalogs;
    if (cards) this.marks = new Map(cards.flatMap((card) => (card.mark ? [[card.hostId, card.mark] as const] : [])));
    this.drawChip();
    if (!this.menu.hidden) this.drawMenu();
  }

  close(giveBack: boolean): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.menu.classList.remove('agc-in');
    this.chip.setAttribute('aria-expanded', 'false');
    this.unfolded.clear();
    this.side = null;
    window.removeEventListener('resize', this.replace);
    if (giveBack) this.chip.focus({ preventScroll: true });
  }

  /** The host a choice of null runs on: the first that lists providers (main's launcher is the first host that is on and linked). */
  private defaultHost(): HostModelCatalog | null {
    if (this.only !== null) return this.catalogs.find((one) => one.hostId === this.only!.hostId) ?? null;
    return this.catalogs.find((one) => one.providers.length > 0) ?? null;
  }

  private drawChip(): void {
    const choice = this.choice;
    const found = choice ? providerOf(this.catalogs, choice) : null;
    const modelId = found && choice ? pickModel(found.provider.models, choice.model) : null;
    const model = found?.provider.models.find((one) => one.id === modelId) ?? null;
    clear(this.chip);
    if (choice === null) {
      const host = this.defaultHost();
      const name = host?.name ?? (this.only ? HOST_INFO[this.only.hostId].name : HOST_INFO.t3.name);
      this.chip.append(h('span', { class: 'agc-name' }, `${name} default`), icon('chevron', 12));
      this.chip.title = `The agent ${name} begins with by itself`;
    } else {
      const name = model ? chipModelName(model.name) : choice.model ? choice.model : `${found?.provider.name ?? choice.instanceId} default`;
      this.chip.append(providerMark(choice.instanceId, 15, found?.provider.name), h('span', { class: 'agc-name' }, name));
      if (choice.effort) this.chip.append(h('span', { class: 'agc-sub' }, choice.effort.toLowerCase()));
      this.chip.append(icon('chevron', 12));
      this.chip.title = `${found?.provider.name ?? choice.instanceId} · ${model?.name ?? choice.model ?? 'its default model'} through ${found?.catalog.name ?? HOST_INFO[choice.hostId].name}`;
    }
    this.chip.setAttribute('aria-label', `Agent: ${this.chip.title}`);
    const why = this.whyNot();
    this.whyEl.textContent = why ?? '';
    this.whyEl.hidden = why === null;
    this.chip.classList.toggle('agc-cannot', why !== null);
  }

  private open(): void {
    const byKey = keyboardDriven();
    this.viewing = this.choice ? { hostId: this.choice.hostId, instanceId: this.choice.instanceId } : null;
    this.menu.hidden = false;
    this.chip.setAttribute('aria-expanded', 'true');
    this.side = null;
    window.addEventListener('resize', this.replace);
    this.drawMenu();
    // Eased in by a press only: a key's menu is simply there (motion-review: keyboard-driven changes never animate).
    this.menu.classList.toggle('agc-still', byKey);
    this.menu.classList.remove('agc-in');
    void this.menu.offsetWidth;
    this.menu.classList.add('agc-in');
    this.focusChosen();
    void this.refresh();
  }

  /**
   * The room the menu may take: the window, cut by every box around the chip that clips or scrolls (the desk scrolls, a
   * pane clips). Read from the boxes' own rectangles; the menu's size from its offsets, never its rectangle, which is
   * at its opening scale (0.97) for 160 ms.
   */
  private room(): { left: number; top: number; right: number; bottom: number } {
    const room = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (let box = this.el.parentElement; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const rect = box.getBoundingClientRect();
      room.left = Math.max(room.left, rect.left + box.clientLeft);
      room.top = Math.max(room.top, rect.top + box.clientTop);
      room.right = Math.min(room.right, rect.left + box.clientLeft + box.clientWidth);
      room.bottom = Math.min(room.bottom, rect.top + box.clientTop + box.clientHeight);
    }
    return room;
  }

  /**
   * Under the chip where there is room, over it where there is more; then kept inside that room at every draw: moved
   * sideways, made narrower, and its lists given the height there is (they scroll). The side is chosen once per opening,
   * so that "N more models…" or another provider never throws the menu to the other side under the pointer.
   */
  private place(): void {
    const menu = this.menu;
    menu.style.removeProperty('--agc-room');
    menu.style.removeProperty('left');
    menu.style.removeProperty('max-width');
    const anchor = this.el.getBoundingClientRect();
    const room = this.room();
    const wide = room.right - room.left - 2 * MENU_MARGIN;
    if (menu.offsetWidth > wide) menu.style.maxWidth = `${Math.max(0, Math.floor(wide))}px`;
    const x = Math.max(room.left + MENU_MARGIN, Math.min(anchor.left - 4, room.right - MENU_MARGIN - menu.offsetWidth));
    menu.style.left = `${Math.round(x - anchor.left)}px`;
    const below = room.bottom - anchor.bottom - MENU_GAP - MENU_MARGIN;
    const above = anchor.top - room.top - MENU_GAP - MENU_MARGIN;
    const natural = menu.offsetHeight;
    this.side ??= natural <= below || below >= above ? 'down' : 'up';
    menu.classList.toggle('agc-up', this.side === 'up');
    const space = this.side === 'up' ? above : below;
    const cols = menu.querySelector<HTMLElement>('.agc-cols');
    if (natural > space && cols) menu.style.setProperty('--agc-room', `${Math.max(MENU_LIST_MIN, Math.floor(space - (natural - cols.offsetHeight)))}px`);
  }

  /** A row brought into sight inside its own column (which scrolls), and nothing around the menu moved. */
  private reveal(row: HTMLElement | null): void {
    const column = row?.closest<HTMLElement>('.agc-col');
    if (!row || !column) return;
    // Both measured from the menu (their offset parent): the row's place inside the column's scrolled content.
    const top = row.offsetTop - column.offsetTop;
    if (top < column.scrollTop) column.scrollTop = top;
    else if (top + row.offsetHeight > column.scrollTop + column.clientHeight) column.scrollTop = top + row.offsetHeight - column.clientHeight;
  }

  private focusChosen(): void {
    const target = this.menu.querySelector<HTMLElement>('.agc-model.on') ?? this.menu.querySelector<HTMLElement>('.agc-prov.on') ?? this.menu.querySelector<HTMLElement>('.agc-row');
    target?.focus({ preventScroll: true });
    this.reveal(target);
  }

  private viewed(): { catalog: HostModelCatalog; provider: HostProvider } | null {
    const want = this.viewing ?? (() => {
      const host = this.defaultHost();
      const first = host?.providers[0];
      return host && first ? { hostId: host.hostId, instanceId: first.instanceId } : null;
    })();
    if (!want) return null;
    const catalog = this.catalogs.find((one) => one.hostId === want.hostId);
    const provider = catalog?.providers.find((one) => one.instanceId === want.instanceId);
    return catalog && provider ? { catalog, provider } : null;
  }

  private drawMenu(): void {
    const had = document.activeElement instanceof HTMLElement && this.menu.contains(document.activeElement) ? document.activeElement : null;
    const hadKey = had?.dataset['key'] ?? null;
    clear(this.menu);
    const view = this.viewed();
    const hosts = h('div', { class: 'agc-col agc-hosts', attrs: { role: 'group', 'aria-label': 'Providers' } });
    for (const catalog of this.catalogs) {
      const mark = this.marks.get(catalog.hostId);
      hosts.append(h('div', { class: 'agc-head', dataset: { host: catalog.hostId } }, mark ? h('img', { class: 'agc-host-mark', attrs: { src: mark, alt: '', width: '14', height: '14', draggable: 'false' } }) : null, h('span', {}, catalog.name)));
      // Another host's agents cannot begin a project of this host: said, not offered.
      if (this.only !== null && catalog.hostId !== this.only.hostId) {
        hosts.append(h('p', { class: 'agc-off agc-other', dataset: { host: catalog.hostId } }, `${this.only.project} is ${HOST_INFO[this.only.hostId].name}’s project`));
        continue;
      }
      if (catalog.providers.length === 0) {
        hosts.append(h('p', { class: 'agc-off' }, catalog.off ? 'Off · turn it on in Settings' : (catalog.why ?? 'Nothing ready')));
        continue;
      }
      for (const provider of catalog.providers) {
        const on = view?.catalog.hostId === catalog.hostId && view.provider.instanceId === provider.instanceId;
        hosts.append(
          h(
            'button',
            {
              class: `agc-row agc-prov${on ? ' on' : ''}`,
              type: 'button',
              attrs: { 'aria-pressed': String(on) },
              dataset: { key: `p:${catalog.hostId}:${provider.instanceId}`, host: catalog.hostId, instance: provider.instanceId },
              on: {
                click: () => {
                  this.viewing = { hostId: catalog.hostId, instanceId: provider.instanceId };
                  this.drawMenu();
                  this.menu.querySelector<HTMLElement>(`[data-key="p:${CSS.escape(catalog.hostId)}:${CSS.escape(provider.instanceId)}"]`)?.focus({ preventScroll: true });
                },
              },
            },
            providerMark(provider.instanceId, 15, provider.name),
            h('span', { class: 'agc-row-name' }, provider.name),
          ),
        );
      }
    }
    const models = h('div', { class: 'agc-col agc-models', attrs: { role: 'group', 'aria-label': 'Models' } });
    if (view) {
      const chosenHere = this.choice !== null && this.choice.hostId === view.catalog.hostId && this.choice.instanceId === view.provider.instanceId;
      const chosenModel = chosenHere ? pickModel(view.provider.models, this.choice!.model) : null;
      const fold = shownModels(view.provider.models, [chosenModel]);
      const key = `${view.catalog.hostId}:${view.provider.instanceId}`;
      const list = this.unfolded.has(key) ? view.provider.models : fold.shown;
      for (const model of list) models.append(this.modelRow(view, model, model.id === chosenModel));
      if (!this.unfolded.has(key) && fold.more.length > 0)
        models.append(
          h(
            'button',
            {
              class: 'agc-row agc-more',
              type: 'button',
              dataset: { key: `more:${key}` },
              on: {
                click: () => {
                  this.unfolded.add(key);
                  this.drawMenu();
                  const first = fold.more[0];
                  const row = first ? this.menu.querySelector<HTMLElement>(`[data-key="m:${CSS.escape(first.id)}"]`) : null;
                  row?.focus({ preventScroll: true });
                  this.reveal(row);
                },
              },
            },
            h('span', { class: 'agc-row-name' }, `${fold.more.length} more ${fold.more.length === 1 ? 'model' : 'models'}…`),
          ),
        );
      // The chosen model's efforts, where it has them: a press changes the effort and leaves the menu open.
      const efforts = chosenHere ? (view.provider.models.find((one) => one.id === chosenModel)?.efforts ?? []) : [];
      if (efforts.length > 0) {
        const group = h('div', { class: 'agc-effort', attrs: { role: 'radiogroup', 'aria-label': 'Effort' } });
        group.style.setProperty('--agc-efforts', String(Math.min(3, efforts.length)));
        for (const effort of efforts) {
          const on = this.choice?.effort === effort;
          group.append(
            h(
              'button',
              {
                class: `agc-eff${on ? ' on' : ''}`,
                type: 'button',
                tabIndex: on || (this.choice?.effort == null && effort === efforts[0]) ? 0 : -1,
                attrs: { role: 'radio', 'aria-checked': String(on) },
                dataset: { key: `e:${effort}`, effort },
                on: { click: () => this.chooseEffort(effort) },
              },
              effortName(effort),
            ),
          );
        }
        models.append(group);
      }
    } else models.append(h('p', { class: 'agc-off' }, 'No host has a provider ready'));
    this.menu.append(h('div', { class: 'agc-cols' }, hosts, models), h('p', { class: 'agc-foot' }, this.options.keptFor));
    // Placed at every draw: more models unfolded, another provider's list, the catalogs read again.
    if (!this.menu.hidden) this.place();
    if (hadKey) {
      const again = this.menu.querySelector<HTMLElement>(`[data-key="${CSS.escape(hadKey)}"]`);
      again?.focus({ preventScroll: true });
      this.reveal(again);
    }
  }

  private modelRow(view: { catalog: HostModelCatalog; provider: HostProvider }, model: HostModel, on: boolean): HTMLElement {
    return h(
      'button',
      {
        class: `agc-row agc-model${on ? ' on' : ''}`,
        type: 'button',
        attrs: { 'aria-pressed': String(on) },
        dataset: { key: `m:${model.id}`, model: model.id },
        on: { click: () => this.chooseModel(view, model) },
      },
      h('span', { class: 'agc-row-name' }, model.name),
      model.isDefault ? h('span', { class: 'agc-row-sub' }, 'default') : null,
      on ? h('span', { class: 'agc-tick', attrs: { 'aria-hidden': 'true' } }, icon('check', 13)) : null,
    );
  }

  private chooseModel(view: { catalog: HostModelCatalog; provider: HostProvider }, model: HostModel): void {
    // The effort stays where the new model takes it; else the model's own (nothing is guessed for it).
    const effort = this.choice?.effort && model.efforts.includes(this.choice.effort) ? this.choice.effort : null;
    this.choice = { hostId: view.catalog.hostId, instanceId: view.provider.instanceId, model: model.id, effort };
    this.drawChip();
    this.close(true);
    this.options.onChoose(this.choice);
  }

  private chooseEffort(effort: string): void {
    if (!this.choice) return;
    this.choice = { ...this.choice, effort };
    this.drawChip();
    this.drawMenu();
    this.menu.querySelector<HTMLElement>(`[data-key="e:${CSS.escape(effort)}"]`)?.focus({ preventScroll: true });
    this.options.onChoose(this.choice);
  }

  private key(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      // Only the menu: the page's own Escape (the desk's, a covering page's) must not hear it.
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    const at = event.target instanceof HTMLElement ? event.target : null;
    if (!at) return;
    const inEffort = at.classList.contains('agc-eff');
    if (inEffort && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const all = [...this.menu.querySelectorAll<HTMLElement>('.agc-eff')];
      const next = all[(all.indexOf(at) + (event.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      if (next?.dataset['effort']) this.chooseEffort(next.dataset['effort']);
      return;
    }
    const column = at.closest('.agc-col');
    if (!column) return;
    const rows = (col: Element): HTMLElement[] => [...col.querySelectorAll<HTMLElement>('.agc-row, .agc-eff[tabindex="0"]')];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const list = rows(column);
      const i = list.indexOf(at);
      const next = event.key === 'Home' ? list[0] : event.key === 'End' ? list.at(-1) : list[Math.max(0, Math.min(list.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))];
      next?.focus({ preventScroll: true });
      this.reveal(next ?? null);
      return;
    }
    if (event.key === 'ArrowRight' && column.classList.contains('agc-hosts')) {
      event.preventDefault();
      // The provider under the keyboard is the one whose models are shown, then the keyboard goes there.
      if (at.dataset['host'] && at.dataset['instance'] && !at.classList.contains('on')) at.click();
      (this.menu.querySelector<HTMLElement>('.agc-model.on') ?? this.menu.querySelector<HTMLElement>('.agc-models .agc-row'))?.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'ArrowLeft' && column.classList.contains('agc-models')) {
      event.preventDefault();
      this.menu.querySelector<HTMLElement>('.agc-prov.on')?.focus({ preventScroll: true });
    }
  }
}

export interface StartFieldOptions {
  /** The surface the field is drawn as: one made here when absent (a form, the conversation's composer). */
  surface?: HTMLElement;
  /** The words (the textarea, or the box that holds it): put in the surface when it is made here. */
  field?: HTMLElement;
  chip: AgentChip;
  /** The button that begins (a round send, or Start). */
  action: HTMLElement;
}

/** The surface: the words, and at its foot the agent's chip and the button that begins. */
export class StartField {
  readonly el: HTMLElement;
  readonly foot: HTMLElement;

  constructor(options: StartFieldOptions) {
    this.el = options.surface ?? h('div', {});
    this.el.classList.add('stf');
    if (!options.surface && options.field) this.el.append(options.field);
    this.foot = h('div', { class: 'stf-foot' }, options.chip.el, h('span', { class: 'stf-spacer' }), options.action);
    this.el.append(this.foot);
  }
}

/** The round button that sends a quick chat's first message: an arrow up on the inverted ground. */
export function sendButton(onSend: () => void): HTMLButtonElement {
  return h('button', { class: 'stf-send', type: 'button', title: 'Send', on: { click: onSend } }, icon('arrowup', 15));
}
