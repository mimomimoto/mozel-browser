// The Launcher: the dashboard's one built-in part, where agents are started. The words in one line, the project of the
// tab in front (or of the last task) as a chip, the agent the rules chose (shared/quick-tasks.ts) as a chip in the
// accent, why in faint words, and Return keeps the task under its project, where ▷ starts it (or auto picks it up).
// "More choices" opens the desk (components/tasks.ts) with the words typed so far, for every choice: where it works, its
// leave, its model, plan first, later or again.

import type { AgentPreset } from '../../shared/ipc.ts';
import { chooseAgent, type AgentChoice, type TaskHistoryLine } from '../../shared/quick-tasks.ts';
import { teamFor } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { projectGlyph } from '../lib/kind-icon.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { providerMarkOf } from '../../shared/provider-marks.ts';
import { taskOfItem, taskStateIn, type Store } from '../store.ts';

export interface LauncherActions {
  /** The desk, with the words typed so far, for the project chosen here. */
  openDesk: (words: string, folder?: string) => void;
  report: (error: unknown) => void;
}

export class Launcher {
  readonly el: HTMLElement;
  private readonly store: Store;
  private readonly actions: LauncherActions;
  private readonly input: HTMLInputElement;
  private readonly fig: HTMLElement;
  private readonly under: HTMLElement;
  private readonly send: HTMLButtonElement;
  private presets: AgentPreset[] = [];
  private presetsAt = 0;
  /** The project of the tab in front, else of the task made last. */
  private root: string | null = null;
  private figKey = '';
  /** What the user chose in the chips since the last send (null: the rules choose). */
  private chosenProject: string | null = null;
  private chosenPreset: string | null = null;
  private pop: HTMLElement | null = null;
  private underSig = '';

  constructor(store: Store, actions: LauncherActions) {
    this.store = store;
    this.actions = actions;
    this.fig = h('span', { class: 'launcher-fig', attrs: { 'aria-hidden': 'true' } });
    this.input = h('input', { class: 'launcher-input', placeholder: 'What should the agent do?', spellcheck: true, attrs: { 'aria-label': 'A task for a new agent, in a line', autocomplete: 'off' } });
    this.send = h('button', { class: 'launcher-send', type: 'button', title: 'Keep it under the project', disabled: true, on: { click: () => void this.keep() } }, icon('arrowup', 14));
    this.under = h('div', { class: 'launcher-under', attrs: { role: 'group', 'aria-label': 'Where the task goes, and to whom' } });
    this.input.addEventListener('input', () => this.drawUnder());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void this.keep();
      }
    });
    this.el = h('div', { class: 'launcher' }, h('div', { class: 'launcher-field', on: { pointerdown: (event) => { if (event.target === event.currentTarget) { event.preventDefault(); this.input.focus(); } } } }, this.fig, this.input, this.send), this.under);
    this.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || this.pop === null) return;
      // An open list closes, and only the list: the page under it stays.
      event.preventDefault();
      event.stopPropagation();
      const kind = this.pop.dataset['pop'];
      this.closePop();
      this.under.querySelector<HTMLElement>(`.launcher-chip.${kind === 'project' ? 'proj' : 'agent'}`)?.focus({ preventScroll: true });
    });
    void this.loadPresets();
  }

  /** The keyboard comes to the field, the words selected (one press of the Dashboard row, New Task). */
  focus(): void {
    void this.loadPresets();
    this.drawUnder();
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  words(): string {
    return this.input.value;
  }

  /** The presets as Settings has them now (app.ts hands them over at boot and whenever they change). */
  setPresets(presets: AgentPreset[]): void {
    this.presets = presets;
    this.presetsAt = performance.now();
    this.drawUnder();
  }

  private async loadPresets(): Promise<void> {
    if (performance.now() - this.presetsAt < 30_000 && this.presets.length > 0) return;
    this.presetsAt = performance.now();
    try {
      this.setPresets(await api.invoke('agent:presets'));
    } catch {
      /* main is not there yet: the names come with the next look */
    }
  }

  /** The project in front and the Lead a press would start, in its colour; drawn again only when one of them changes. */
  render(): void {
    const state = this.store.state;
    const front = this.store.activeItem();
    const root = taskOfItem(state.tasks, front)?.root ?? [...state.tasks].sort((a, b) => b.createdAt - a.createdAt).find((task) => task.phase === 'ready')?.root ?? null;
    if (root !== this.root) {
      this.root = root;
      this.drawUnder();
    }
    const team = root === null ? 0 : teamFor(state.tasks, root);
    if (`${team}` !== this.figKey) {
      this.figKey = `${team}`;
      this.fig.replaceChildren(agentBall({ level: 'lead', tone: null, state: 'ready', size: 16, key: 'next-lead' }));
    }
  }

  /** The projects a task may go to: the open space's folders that are projects, and the projects of every task. */
  private projects(): Array<{ root: string; name: string }> {
    const out = new Map<string, string>();
    for (const group of this.store.activeSpace()?.groups ?? []) if (group.root !== null) out.set(group.root, group.name);
    for (const task of this.store.state.tasks) if (!out.has(task.root)) out.set(task.root, task.root.split(/[\\/]/).filter(Boolean).pop() ?? task.root);
    return [...out].map(([root, name]) => ({ root, name }));
  }

  /** The project the typed task goes to: the one chosen in the chip, else the one in front. */
  private projectRoot(): string | null {
    const projects = this.projects();
    if (this.chosenProject !== null && projects.some((project) => project.root === this.chosenProject)) return this.chosenProject;
    return this.root ?? (projects.length === 1 ? projects[0]!.root : null);
  }

  /** The agent the typed task goes to and why: the user's own choice, else the rules of shared/quick-tasks.ts. */
  private choice(words: string, root: string | null): AgentChoice | null {
    const state = this.store.state;
    if (this.chosenPreset !== null && this.presets.some((preset) => preset.id === this.chosenPreset)) return { presetId: this.chosenPreset, why: 'chosen by you', rule: 'named' };
    const history: TaskHistoryLine[] = state.tasks.map((task) => ({ presetId: task.presetId, root: task.root, finished: ['landed', 'review', 'idle'].includes(taskStateIn(state, task).status.kind), createdAt: task.createdAt }));
    const last = [...state.tasks].sort((a, b) => b.createdAt - a.createdAt)[0]?.presetId ?? null;
    return chooseAgent(words, this.presets, history, root, last);
  }

  /** The row under the field: the project chip, the agent chip, why (faint), and More choices. Drawn again only on change. */
  private drawUnder(): void {
    const words = this.input.value;
    const root = this.projectRoot();
    const project = this.projects().find((one) => one.root === root) ?? null;
    const choice = this.choice(words, root);
    const agent = choice ? (this.presets.find((preset) => preset.id === choice.presetId)?.name ?? 'its agent') : null;
    this.send.disabled = words.trim() === '';
    this.send.title = project ? `Keep it under ${project.name}: it waits there for your press, or starts by itself where auto is on` : 'Keep it under a project';
    const sig = JSON.stringify([project?.root ?? null, agent, choice?.why ?? null, this.pop?.dataset['pop'] ?? null, project ? this.store.state.projectIcons[project.root] ?? null : null]);
    if (sig === this.underSig) return;
    this.underSig = sig;
    const focused = document.activeElement instanceof HTMLElement && this.under.contains(document.activeElement) ? (document.activeElement.dataset['part'] ?? null) : null;
    clear(this.under);
    this.under.append(
      h(
        'button',
        { class: `fchip launcher-chip proj${project ? '' : ' empty'}`, type: 'button', dataset: { part: 'project' }, title: project ? `Goes to ${project.name}. Press to choose another project` : 'No project in front: press to choose one', attrs: { 'aria-haspopup': 'listbox', 'aria-expanded': String(this.pop?.dataset['pop'] === 'project') }, on: { click: () => this.openPop('project') } },
        project ? projectMarkOf(this.store.state.projectIcons, project.root, 11) : projectGlyph(11),
        h('span', { class: 'launcher-chip-name' }, project?.name ?? 'No project'),
        icon('chevron', 9),
      ),
      h(
        'button',
        { class: `fchip launcher-chip agent${agent ? '' : ' empty'}`, type: 'button', dataset: { part: 'agent' }, title: agent ? `${agent} would take it${choice?.why ? ` (${choice.why})` : ''}. Press to choose another agent` : 'No agent can take a task: add one in Settings › Agents', attrs: { 'aria-haspopup': 'listbox', 'aria-expanded': String(this.pop?.dataset['pop'] === 'agent') }, on: { click: () => this.openPop('agent') } },
        h('span', { class: 'launcher-chip-name' }, agent ?? 'No agent'),
        icon('chevron', 9),
      ),
      ...(choice ? [h('span', { class: 'launcher-why', title: `Why ${agent}: ${choice.why}` }, choice.why)] : []),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm ghost launcher-more', type: 'button', dataset: { part: 'more' }, title: 'Every choice for a new task: where it works, its leave, its model, plan first, later or again', attrs: { 'aria-haspopup': 'dialog' }, on: { click: () => this.actions.openDesk(this.input.value, this.chosenProject ?? undefined) } }, 'More choices', icon('chevron', 10)),
    );
    if (focused) this.under.querySelector<HTMLElement>(`[data-part="${focused}"]`)?.focus({ preventScroll: true });
  }

  /** Return, or the send sign: the words become a task kept under the project, with the chosen agent and why. */
  private async keep(): Promise<void> {
    const words = this.input.value.trim();
    if (words === '') return;
    const root = this.projectRoot();
    if (root === null) {
      // No project in front: choose one, or, with none to choose from, the desk (which offers a folder).
      if (this.projects().length > 0) this.openPop('project');
      else this.actions.openDesk(words);
      return;
    }
    const choice = this.choice(words, root);
    if (!choice) {
      this.actions.openDesk(words, root);
      return;
    }
    try {
      await api.invoke('draft:add', { prompt: words, presetId: choice.presetId, folder: root, why: choice.why });
    } catch (error) {
      this.actions.report(error);
      return;
    }
    this.input.value = '';
    this.chosenPreset = null;
    this.chosenProject = null;
    this.drawUnder();
    this.input.focus({ preventScroll: true });
  }

  /** The list under a chip: the projects, or the agents that can take a task. A press chooses; Escape or a press outside closes. */
  private openPop(kind: 'project' | 'agent'): void {
    if (this.pop?.dataset['pop'] === kind) return this.closePop();
    this.closePop();
    const root = this.projectRoot();
    const choice = this.choice(this.input.value, root);
    const rows: HTMLElement[] = [];
    const pick = (then: () => void) => (): void => {
      then();
      this.closePop();
      this.input.focus({ preventScroll: true });
    };
    if (kind === 'project') {
      for (const project of this.projects())
        rows.push(
          h(
            'button',
            { class: `launcher-pop-row${project.root === root ? ' on' : ''}`, type: 'button', attrs: { role: 'option', 'aria-selected': String(project.root === root) }, on: { click: pick(() => (this.chosenProject = project.root)) } },
            projectMarkOf(this.store.state.projectIcons, project.root, 12),
            h('span', { class: 'launcher-pop-name' }, project.name),
          ),
        );
      if (rows.length === 0) rows.push(h('div', { class: 'launcher-pop-empty' }, 'No project yet: More choices takes a folder'));
    } else {
      for (const preset of this.presets.filter((one) => one.kind === 'agent' && one.command.trim() !== ''))
        rows.push(
          h(
            'button',
            { class: `launcher-pop-row${preset.id === choice?.presetId ? ' on' : ''}`, type: 'button', attrs: { role: 'option', 'aria-selected': String(preset.id === choice?.presetId) }, on: { click: pick(() => (this.chosenPreset = preset.id)) } },
            // The agent's provider's own mark where one is known; a custom agent has none.
            providerMarkOf(preset.command) ?? providerMarkOf(preset.name) ? providerMark(providerMarkOf(preset.command) ?? preset.name, 12) : null,
            h('span', { class: 'launcher-pop-name' }, preset.name),
            preset.use ? h('span', { class: 'launcher-pop-note' }, preset.use) : null,
          ),
        );
      if (rows.length === 0) rows.push(h('div', { class: 'launcher-pop-empty' }, 'No agent can take a task yet'));
    }
    const pop = h('div', { class: 'launcher-pop', dataset: { pop: kind }, attrs: { role: 'listbox', 'aria-label': kind === 'project' ? 'Projects' : 'Agents' } }, ...rows);
    this.pop = pop;
    this.el.append(pop);
    this.el.classList.add('popped');
    pop.style.top = `${this.under.offsetTop + this.under.offsetHeight + 4}px`;
    this.underSig = '';
    this.drawUnder();
    (pop.querySelector<HTMLElement>('.launcher-pop-row.on') ?? pop.querySelector<HTMLElement>('.launcher-pop-row'))?.focus({ preventScroll: true });
    const outside = (event: PointerEvent): void => {
      if (pop.contains(event.target as Node) || this.under.contains(event.target as Node)) return;
      document.removeEventListener('pointerdown', outside, true);
      if (this.pop === pop) this.closePop();
    };
    document.addEventListener('pointerdown', outside, true);
  }

  private closePop(): void {
    if (!this.pop) return;
    this.pop.remove();
    this.pop = null;
    this.el.classList.remove('popped');
    this.underSig = '';
    this.drawUnder();
  }
}
