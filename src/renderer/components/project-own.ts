// A project's own scripts and variables, on the page its row's ⚙ opens: its scripts (offered with the terminal of its
// conversations; one may be its dev server, which Preview starts) and its variables (given to what Mozel starts in its
// folder). Both are kept in the settings file for the project's folder, never in the project, and saved through main
// (settings:set).

import type { Settings } from '../../shared/ipc.ts';
import type { OwnScript } from '../../shared/tasks.ts';
import { cleanProjectEnv, projectVariables } from '../../shared/project-env.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

/** What a script of one's own does by itself, said after its command in its row. */
const OWN_ALSO_WORDS: Record<'none' | 'worktree' | 'settle' | 'preview', string> = { none: '', worktree: ' · also when a worktree is made', settle: ' · also when a task settles', preview: ' · its dev server: Preview in a conversation’s bar' };

export class ProjectOwnPanel {
  readonly el = h('div', { class: 'pjo' });
  private root: string | null = null;
  private settings: Settings | null = null;
  private readonly deps: { report: (error: unknown) => void };

  constructor(deps: { report: (error: unknown) => void }) {
    this.deps = deps;
  }

  /** The settings changed elsewhere (another window, Settings): shown, unless the keyboard is in one of the fields here. */
  setSettings(settings: Settings): void {
    const before = this.settings;
    this.settings = settings;
    if (before && JSON.stringify(this.mine(before)) === JSON.stringify(this.mine(settings))) return;
    if (!this.typing()) this.draw();
  }

  /** The project shown: its scripts and variables are read again whenever it is shown. */
  show(root: string): void {
    const changed = root !== this.root;
    this.root = root;
    if (changed || !this.settings) this.draw();
    void api.invoke('settings:get').then(
      (settings) => {
        const before = this.settings;
        this.settings = settings;
        if (changed || !before || JSON.stringify(this.mine(before)) !== JSON.stringify(this.mine(settings))) {
          if (!this.typing()) this.draw();
        }
      },
      (error: unknown) => this.deps.report(error),
    );
  }

  /** What of the settings this panel shows: the project's scripts and variables. */
  private mine(settings: Settings): unknown {
    return [settings.ownScripts.filter((script) => script.root === this.root), settings.projectEnv.find((entry) => entry.root === this.root)?.env ?? []];
  }

  private typing(): boolean {
    const active = document.activeElement;
    return active instanceof HTMLElement && this.el.contains(active) && active.matches('input, textarea, select');
  }

  private async save(patch: Partial<Pick<Settings, 'ownScripts' | 'projectEnv'>>, refocus: string | null = null): Promise<void> {
    try {
      this.settings = await api.invoke('settings:set', patch);
      this.draw();
      if (refocus) this.el.querySelector<HTMLElement>(refocus)?.focus({ preventScroll: true });
    } catch (error) {
      this.deps.report(error);
    }
  }

  private draw(): void {
    const settings = this.settings;
    const root = this.root;
    if (!settings || root === null) {
      this.el.replaceChildren(h('p', { class: 'skm-quiet' }, 'Reading the project’s scripts and variables…'));
      return;
    }
    this.el.replaceChildren(this.scriptsSection(settings, root), this.variablesSection(settings, root));
  }

  private head(words: string, count: number): HTMLElement {
    return h('h2', { class: 'pj-shelf-head' }, words, h('span', { class: 'n' }, String(count)));
  }

  /** Its scripts, each with its command, taken out by its sign; under them, a new one is added. */
  private scriptsSection(settings: Settings, root: string): HTMLElement {
    const all = settings.ownScripts;
    const scripts = all.filter((script) => script.root === root);
    const keep = (next: OwnScript[], refocus: string | null = null): void => void this.save({ ownScripts: next }, refocus);
    const section = h(
      'section',
      { class: 'skm-section pjo-scripts', attrs: { 'aria-label': 'Scripts' } },
      this.head('Scripts', scripts.length),
      h('p', { class: 'pjo-says' }, 'Commands of your own for this project, as you would type them in a terminal. They are offered with the terminal of the project’s conversations and run in a terminal beside the conversation. One may also be the project’s dev server, which Preview starts.'),
    );
    const list = h('div', { class: 'door-rows own-scripts' });
    for (const script of scripts) {
      list.append(
        h(
          'div',
          { class: 'door-row' },
          h('div', { class: 'door-words' }, h('span', { class: 'door-title' }, script.name), h('span', { class: 'hint', title: script.command }, `${script.command}${OWN_ALSO_WORDS[script.also ?? 'none']}`)),
          h('button', { class: 'iconbtn sm', type: 'button', title: `Take ${script.name} out`, on: { click: () => keep(all.filter((candidate) => candidate.id !== script.id), '.own-script-name') } }, icon('x', 12)),
        ),
      );
    }
    const name = h('input', { class: 'field own-script-name', placeholder: 'Name: Clean', spellcheck: false, attrs: { 'aria-label': 'What the script is called', maxlength: '40' } });
    const command = h('input', { class: 'field own-script-command', placeholder: 'Command: npm run clean', spellcheck: false, attrs: { 'aria-label': 'The command, as typed in a terminal', maxlength: '2000' } });
    const also = h(
      'select',
      { class: 'field own-script-also', attrs: { 'aria-label': 'Whether it also runs by itself' } },
      h('option', { attrs: { value: '' } }, 'When asked'),
      h('option', { attrs: { value: 'preview' } }, 'Its dev server (Preview)'),
    );
    const add = h('button', { class: 'btn sm', type: 'button' }, 'Add');
    const make = (): void => {
      if (name.value.trim() === '' || command.value.trim() === '') return (name.value.trim() === '' ? name : command).focus();
      const when = also.value === 'preview' ? 'preview' : null;
      keep([...all, { id: `own-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, root, name: name.value.trim(), command: command.value.trim(), also: when }], '.own-script-name');
    };
    add.addEventListener('click', make);
    for (const field of [name, command]) {
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) make();
      });
    }
    list.append(h('div', { class: 'door-row own-script-new' }, name, command, also, add));
    section.append(list);
    return section;
  }

  /** Its variables: its lines, how many, and how many a password manager keeps; saved when the field is left. */
  private variablesSection(settings: Settings, root: string): HTMLElement {
    const kept = settings.projectEnv;
    const lines = kept.find((entry) => entry.root === root)?.env ?? [];
    const field = h('textarea', { class: 'field setting-words project-env-lines', spellcheck: false, placeholder: 'KEY=value, one a line\nAPI_TOKEN=op://Private/API/token', attrs: { rows: '5', 'aria-label': 'Its variables, one a line' } });
    field.value = lines.join('\n');
    const said = h('p', { class: 'hint project-env-said' });
    const count = (): void => {
      const variables = projectVariables(cleanProjectEnv(field.value));
      const vaulted = variables.filter((variable) => variable.from !== null).length;
      said.textContent = variables.length === 0 ? 'None for this project.' : `${variables.length} ${variables.length === 1 ? 'variable' : 'variables'}${vaulted > 0 ? `, ${vaulted} read from a password manager when a program starts` : ''}`;
    };
    field.addEventListener('input', count);
    field.addEventListener('change', () => {
      const next = cleanProjectEnv(field.value);
      void this.save({ projectEnv: [...kept.filter((entry) => entry.root !== root), ...(next.length > 0 ? [{ root, env: next }] : [])] });
    });
    count();
    return h(
      'section',
      { class: 'skm-section pjo-variables', attrs: { 'aria-label': 'Variables' } },
      this.head('Variables', projectVariables(lines).length),
      h('p', { class: 'pjo-says' }, 'Given to what Mozel starts in the project: a terminal, a ! command, its dev server. Kept by Mozel for the project’s folder, never in the project. A value may be where your password manager keeps it (op://…, pass://…, dl://…, keychain:Service, bw:Item, lpass:Item): read by its program when one starts, and kept nowhere. Saved when you leave the field.'),
      h('div', { class: 'project-env' }, field, said),
    );
  }
}
