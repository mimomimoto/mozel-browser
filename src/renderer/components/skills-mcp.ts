// A project's skills and MCP servers on its Agent setup page (main/skills-mcp.ts): what the project gives its agents,
// in each provider's own files; one of yours brought in, or one taken out, shown as the exact change before anything is
// written, written on Apply, undone from the line that says it was done. Rare and pointer-driven, so nothing moves.

import { KIT_AGENT_NAME, KIT_AGENTS, cannotWrite, serverInProject, variablesOf, type KitAgent, type KitPlan, type KitServer, type KitSkill, type KitView, type SkillsDir } from '../../shared/skills-mcp.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

type Card =
  | { kind: 'add-skill'; skill: KitSkill; to: SkillsDir[] }
  | { kind: 'add-mcp'; server: KitServer; to: KitAgent[] }
  | { kind: 'remove-skill'; skill: KitSkill }
  | { kind: 'remove-mcp'; name: string; agents: KitAgent[] };

const DIR_READERS: Record<SkillsDir, KitAgent[]> = { '.claude/skills': ['claude', 'opencode'], '.agents/skills': ['codex', 'gemini', 'opencode'] };
const names = (agents: readonly KitAgent[]): string => agents.map((agent) => KIT_AGENT_NAME[agent]).join(', ');

export class SkillsMcpPanel {
  readonly el = h('div', { class: 'skm' });
  private groupId: string | null = null;
  private view: KitView | null = null;
  private adding: 'skills' | 'mcp' | null = null;
  private card: Card | null = null;
  private plan: KitPlan | null = null;
  private planAsk = 0;
  private busy = false;
  private done: { says: string; undoId: string } | null = null;
  private problem = '';

  private readonly deps: { report: (error: unknown) => void };

  constructor(deps: { report: (error: unknown) => void }) {
    this.deps = deps;
  }

  /** The project shown: read again whenever it is shown, since its files may have changed meanwhile. */
  show(groupId: string): void {
    if (groupId !== this.groupId) {
      this.groupId = groupId;
      this.view = null;
      this.adding = null;
      this.card = null;
      this.plan = null;
      this.done = null;
      this.problem = '';
      this.draw();
    }
    void this.load();
  }

  private async load(): Promise<void> {
    const groupId = this.groupId;
    if (groupId === null) return;
    try {
      const view = await api.invoke('kit:view', { groupId });
      if (groupId !== this.groupId) return;
      this.view = view;
      this.draw();
    } catch (error) {
      this.deps.report(error);
    }
  }

  private choose(card: Card | null): void {
    this.card = card;
    this.plan = null;
    this.problem = '';
    this.draw();
    if (card) void this.replan();
  }

  /** The change as it will be, asked again whenever the card's choices change; only the newest answer is drawn. */
  private async replan(): Promise<void> {
    const card = this.card;
    const groupId = this.groupId;
    if (!card || groupId === null) return;
    const ask = ++this.planAsk;
    const change =
      card.kind === 'add-skill'
        ? { kind: card.kind, from: card.skill.path, to: card.to }
        : card.kind === 'add-mcp'
          ? { kind: card.kind, from: { agent: card.server.agent, name: card.server.entry.name }, to: card.to }
          : card.kind === 'remove-skill'
            ? { kind: card.kind, dir: card.skill.dir as SkillsDir, name: card.skill.name }
            : { kind: card.kind, agents: card.agents, name: card.name };
    try {
      const plan = await api.invoke('kit:plan', { groupId, change });
      if (ask !== this.planAsk) return;
      this.plan = plan;
      this.problem = '';
    } catch (error) {
      if (ask !== this.planAsk) return;
      this.plan = null;
      this.problem = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
    }
    this.draw();
  }

  private async apply(): Promise<void> {
    const plan = this.plan;
    if (!plan || this.busy) return;
    this.busy = true;
    try {
      const { undoId } = await api.invoke('kit:apply', { planId: plan.id });
      this.done = { says: plan.says, undoId };
      this.card = null;
      this.plan = null;
      this.adding = null;
    } catch (error) {
      this.problem = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
    } finally {
      this.busy = false;
    }
    await this.load();
    this.el.querySelector<HTMLElement>('.skm-done')?.focus();
  }

  private async undo(): Promise<void> {
    const done = this.done;
    if (!done || this.busy) return;
    this.busy = true;
    try {
      await api.invoke('kit:undo', { undoId: done.undoId });
      this.done = null;
    } catch (error) {
      this.deps.report(error);
    } finally {
      this.busy = false;
    }
    await this.load();
  }

  private draw(): void {
    const view = this.view;
    if (!view) {
      this.el.replaceChildren(h('p', { class: 'skm-quiet' }, 'Reading the project’s skills and MCP servers…'));
      return;
    }
    const parts: HTMLElement[] = [];
    if (this.done)
      parts.push(
        h(
          'p',
          { class: 'skm-done', role: 'status', tabIndex: -1 },
          icon('check', 13),
          h('span', {}, `${this.done.says}: written.`),
          h('button', { class: 'skm-link', type: 'button', title: 'Put the files back as they were', on: { click: () => void this.undo() } }, 'Undo'),
        ),
      );
    parts.push(this.skillsSection(view), this.mcpSection(view));
    this.el.replaceChildren(...parts);
  }

  private head(words: string, count: number): HTMLElement {
    return h('h2', { class: 'pj-shelf-head' }, words, h('span', { class: 'n' }, String(count)));
  }

  private skillsSection(view: KitView): HTMLElement {
    const rows = h('ul', { class: 'pj-rows skm-rows' });
    for (const skill of view.projectSkills) {
      rows.append(
        h(
          'li',
          { class: 'pj-row skm-row' },
          icon('puzzle', 15),
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, skill.name), h('span', { class: 'skm-sub' }, `${skill.dir} · ${names(DIR_READERS[skill.dir as SkillsDir] ?? skill.readBy)}`)),
          h('button', { class: 'skm-link', type: 'button', title: `Take ${skill.name} out of ${skill.dir} (it is moved aside, and can be put back)`, on: { click: () => this.choose({ kind: 'remove-skill', skill }) } }, 'Take out'),
        ),
      );
    }
    const section = h('section', { class: 'skm-section', attrs: { 'aria-label': 'Skills' } }, this.head('Skills', view.projectSkills.length));
    if (view.projectSkills.length === 0) section.append(h('p', { class: 'skm-quiet' }, 'None in this project yet.'));
    else section.append(rows);
    if (this.card && (this.card.kind === 'add-skill' || this.card.kind === 'remove-skill')) section.append(this.cardEl(view));
    else if (this.adding === 'skills') section.append(this.yourSkills(view));
    else section.append(this.addButton('skills', 'Add one of yours', view.yourSkills.length === 0 ? 'None of your skills on this Mac' : `Copy one of your ${view.yourSkills.length} skills into the project`, view.yourSkills.length === 0));
    return section;
  }

  private mcpSection(view: KitView): HTMLElement {
    const byName = new Map<string, KitServer[]>();
    for (const server of view.projectServers) byName.set(server.entry.name, [...(byName.get(server.entry.name) ?? []), server]);
    const rows = h('ul', { class: 'pj-rows skm-rows' });
    for (const [name, servers] of byName) {
      const agents = servers.map((one) => one.agent);
      const first = servers[0]!.entry;
      rows.append(
        h(
          'li',
          { class: 'pj-row skm-row' },
          icon('cube', 15),
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, name), h('span', { class: 'skm-sub' }, `${first.transport === 'stdio' ? first.command : first.url} · ${names(agents)}`)),
          h('button', { class: 'skm-link', type: 'button', title: `Take ${name} out of ${servers.map((one) => one.file).join(', ')}`, on: { click: () => this.choose({ kind: 'remove-mcp', name, agents }) } }, 'Take out'),
        ),
      );
    }
    const section = h('section', { class: 'skm-section', attrs: { 'aria-label': 'MCP servers' } }, this.head('MCP servers', byName.size));
    if (byName.size === 0) section.append(h('p', { class: 'skm-quiet' }, 'None in this project yet.'));
    else section.append(rows);
    if (this.card && (this.card.kind === 'add-mcp' || this.card.kind === 'remove-mcp')) section.append(this.cardEl(view));
    else if (this.adding === 'mcp') section.append(this.yourServers(view));
    else {
      // Counted as they can be added: one the project holds for every provider here is not one to copy (the list says so).
      const addable = view.yourServers.filter((server) => {
        const { has, missing } = serverInProject(server.entry, view.projectServers, view.present);
        return has.length === 0 || missing.length > 0;
      }).length;
      const title = view.yourServers.length === 0 ? 'None of your MCP servers on this Mac' : addable === 0 ? `Your ${view.yourServers.length === 1 ? 'MCP server is' : `${view.yourServers.length} MCP servers are`} in the project already` : `Copy one of your ${addable} MCP ${addable === 1 ? 'server' : 'servers'} into the project`;
      section.append(this.addButton('mcp', 'Add one of yours', title, view.yourServers.length === 0));
    }
    return section;
  }

  private addButton(what: 'skills' | 'mcp', words: string, title: string, disabled: boolean): HTMLElement {
    return h(
      'button',
      {
        class: 'skm-add',
        type: 'button',
        title,
        disabled,
        on: {
          click: () => {
            this.adding = what;
            this.draw();
            // The first that can be pressed (one in the project already cannot), else Cancel.
            this.el.querySelector<HTMLElement>('.skm-pick button:not(:disabled)')?.focus();
          },
        },
      },
      icon('plus', 13),
      h('span', {}, words),
    );
  }

  private picker(label: string, items: HTMLElement[]): HTMLElement {
    const close = h('button', { class: 'skm-link', type: 'button', title: 'Close the list', on: { click: () => { this.adding = null; this.draw(); } } }, 'Cancel');
    return h('div', { class: 'skm-pick', role: 'group', attrs: { 'aria-label': label } }, h('ul', { class: 'pj-rows' }, ...items), close);
  }

  private yourSkills(view: KitView): HTMLElement {
    const here = new Set(view.projectSkills.map((one) => one.name));
    const items = view.yourSkills.map((skill) => {
      const has = here.has(skill.name);
      return h(
        'li',
        {},
        h(
          'button',
          {
            class: 'pj-row skm-row',
            type: 'button',
            disabled: has,
            title: has ? `${skill.name} is in the project already` : `Copy ${skill.name} into the project`,
            on: { click: () => this.choose({ kind: 'add-skill', skill, to: defaultDirs(view) }) },
          },
          icon('puzzle', 15),
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, skill.name), h('span', { class: 'skm-sub' }, has ? 'In the project' : skill.description || skill.dir)),
        ),
      );
    });
    return this.picker('Your skills', items);
  }

  /**
   * Yours, as the skills are: one the project holds already (the same command or address, under any name) is said so and
   * not offered again; one some of its providers have is offered for the rest only. Those that can be added come first.
   */
  private yourServers(view: KitView): HTMLElement {
    const rows = view.yourServers.map((server) => ({ server, ...serverInProject(server.entry, view.projectServers, view.present) }));
    const whole = (row: { has: KitAgent[]; missing: KitAgent[] }): boolean => row.has.length > 0 && row.missing.length === 0;
    const items = [...rows.filter((row) => !whole(row)), ...rows.filter(whole)].map(({ server, has, missing }) => {
      const where = `${server.entry.transport === 'stdio' ? server.entry.command : server.entry.url} · ${server.file}`;
      const full = has.length > 0 && missing.length === 0;
      const part = has.length > 0 && missing.length > 0;
      return h(
        'li',
        {},
        h(
          'button',
          {
            class: 'pj-row skm-row',
            type: 'button',
            disabled: full,
            title: full ? `${server.entry.name} is in the project already` : part ? `Give ${server.entry.name} to ${names(missing)} as well` : `Copy ${server.entry.name} into the project`,
            dataset: { state: full ? 'in' : part ? 'part' : 'out' },
            on: { click: () => this.choose({ kind: 'add-mcp', server, to: has.length > 0 ? missing : view.present.filter((agent) => cannotWrite(agent, server.entry) === null) }) },
          },
          icon('cube', 15),
          h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, server.entry.name), h('span', { class: 'skm-sub' }, full ? 'In the project' : part ? `In the project for ${names(has)} · not for ${names(missing)}` : where)),
        ),
      );
    });
    return this.picker('Your MCP servers', items);
  }

  /** The change, exactly: which files and folders, the lines each file gets and loses, and what stays the user's. */
  private cardEl(view: KitView): HTMLElement {
    const card = this.card!;
    const plan = this.plan;
    const body: HTMLElement[] = [];
    const toggle = (on: boolean, words: string, note: string, flip: () => void, disabled = false): HTMLElement => {
      const box = h('input', { type: 'checkbox', checked: on, disabled, on: { change: () => { flip(); void this.replan(); } } });
      return h('label', { class: `skm-to${disabled ? ' off' : ''}`, title: note }, box, h('span', {}, words));
    };
    if (card.kind === 'add-skill') {
      const dirs: SkillsDir[] = ['.claude/skills', '.agents/skills'];
      body.push(
        h(
          'div',
          { class: 'skm-tos', role: 'group', attrs: { 'aria-label': 'Copy it into' } },
          ...dirs.map((dir) =>
            toggle(card.to.includes(dir), names(DIR_READERS[dir]), `Into ${dir}`, () => {
              card.to = card.to.includes(dir) ? card.to.filter((one) => one !== dir) : [...card.to, dir];
            }),
          ),
        ),
      );
    } else if (card.kind === 'add-mcp') {
      body.push(
        h(
          'div',
          { class: 'skm-tos', role: 'group', attrs: { 'aria-label': 'Give it to' } },
          ...KIT_AGENTS.map((agent) => {
            const why = cannotWrite(agent, card.server.entry);
            return toggle(card.to.includes(agent), KIT_AGENT_NAME[agent], why ?? (view.present.includes(agent) ? `Into ${agent === 'claude' ? '.mcp.json' : agent === 'codex' ? '.codex/config.toml' : agent === 'gemini' ? '.gemini/settings.json' : 'opencode.json'}` : `${KIT_AGENT_NAME[agent]}’s settings are not on this Mac`), () => {
              card.to = card.to.includes(agent) ? card.to.filter((one) => one !== agent) : [...card.to, agent];
            }, why !== null);
          }),
        ),
      );
      const vars = variablesOf(card.server.entry);
      if (vars.length)
        body.push(h('p', { class: 'skm-note' }, icon('key', 13), h('span', {}, `Read from your environment when the agent starts: ${vars.join(', ')}. The values in ${card.server.file} are not copied.`)));
    }
    if (plan) {
      for (const file of plan.files)
        body.push(
          h(
            'figure',
            { class: 'skm-file' },
            h('figcaption', {}, file.file, file.created ? h('span', { class: 'skm-new' }, 'new file') : null),
            h('pre', { class: 'skm-diff' }, ...file.diff.map((line) => h('span', { class: `skm-l${line.kind === '+' ? ' add' : line.kind === '-' ? ' del' : line.kind === '…' ? ' fold' : ''}` }, line.kind === '…' ? '…' : `${line.kind} ${line.text}`))),
          ),
        );
      for (const folder of plan.folders)
        body.push(h('p', { class: 'skm-folder' }, icon(folder.act === 'copy' ? 'folder' : 'archive', 13), h('span', {}, folder.act === 'copy' ? `${folder.folder} · ${folder.files} file${folder.files === 1 ? '' : 's'} copied in` : `${folder.folder} · moved aside into Mozel’s profile`)));
      for (const skip of plan.skipped) body.push(h('p', { class: 'skm-skip' }, icon('alert', 13), h('span', {}, `${KIT_AGENT_NAME[skip.agent]}: ${skip.why}`)));
      if (plan.files.length + plan.folders.length > 0) body.push(h('p', { class: 'skm-quiet' }, 'These are the project’s own files: git sees them, and so do others who work on it.'));
      else if (plan.skipped.length === 0) body.push(h('p', { class: 'skm-quiet' }, 'Nothing to change.'));
    } else if (!this.problem) body.push(h('p', { class: 'skm-quiet' }, 'Reading the files…'));
    if (this.problem) body.push(h('p', { class: 'skm-skip', role: 'alert' }, icon('alert', 13), h('span', {}, this.problem)));
    const can = !!plan && plan.files.length + plan.folders.length > 0 && !this.busy;
    const title = card.kind === 'add-skill' ? `Add ${card.skill.name}` : card.kind === 'add-mcp' ? `Add ${card.server.entry.name}` : card.kind === 'remove-skill' ? `Take ${card.skill.name} out` : `Take ${card.name} out`;
    return h(
      'div',
      { class: 'skm-card', role: 'group', attrs: { 'aria-label': title } },
      h('p', { class: 'skm-card-title' }, title),
      ...body,
      h(
        'div',
        { class: 'skm-card-foot' },
        h('button', { class: 'btn', type: 'button', on: { click: () => this.choose(null) } }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', disabled: !can, on: { click: () => void this.apply() } }, 'Apply'),
      ),
    );
  }
}

/** The folders a skill goes into by default: those whose readers have settings on this Mac. */
function defaultDirs(view: KitView): SkillsDir[] {
  return (['.claude/skills', '.agents/skills'] as const).filter((dir) => DIR_READERS[dir].some((agent) => view.present.includes(agent)));
}
