// The row above the desk's field (components/tasks.ts) for a project that is not here yet: a repository cloned from
// its address, or a new project of a name, made in a folder of the user's choosing and then the task's folder.

import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import type { TaskComposer } from './tasks.ts';

/** What the part reads and calls on the desk. */
type Host = Pick<TaskComposer, 'context' | 'deps' | 'failure' | 'folder' | 'refreshContext' | 'scratch'>;

export class ComposerClone {
  private readonly host: Host;
  /** A repository from elsewhere: its address and target folder, in a row above the field while open. */
  private readonly cloneField = h('input', { class: 'task-clone-field', type: 'text', spellcheck: false, placeholder: 'https://…, git@host:owner/repo, or owner/repo', attrs: { 'aria-label': 'The address of the repository to clone' } });
  private readonly cloneIntoBtn = h('button', { class: 'btn sm ghost task-clone-into', type: 'button', title: 'The folder the clone goes into' });
  private readonly cloneBtn = h('button', { class: 'btn sm primary task-clone-go', type: 'button' }, 'Clone');
  private readonly cloneSaysEl = h('p', { class: 'task-clone-says', attrs: { role: 'status' } });
  readonly cloneEl = h('div', { class: 'task-clone', hidden: true }, h('div', { class: 'task-clone-row' }, this.cloneField, this.cloneIntoBtn, this.cloneBtn), this.cloneSaysEl);
  private cloneOpen = false;
  /** What the row above the field makes: a clone of an address, or a new project of a name. */
  private rowFor: 'clone' | 'new' = 'clone';
  private cloneInto: string | null = null;
  private cloning = false;
  private cloneSays = '';

  constructor(host: Host) {
    this.host = host;
    this.cloneBtn.addEventListener('click', () => void (this.rowFor === 'new' ? this.createHere() : this.cloneHere()));
    this.cloneField.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void (this.rowFor === 'new' ? this.createHere() : this.cloneHere());
      }
    });
    this.cloneIntoBtn.addEventListener('click', () => {
      void api.invoke('agent:pick-cwd').then(({ path: chosen }) => {
        if (chosen) this.cloneInto = chosen;
        this.drawClone();
      }, this.host.deps.report);
    });
  }

  /** Opens the row for a clone or a new project, with the field focused; its folder is at first the one the project is in. */
  open(rowFor: 'clone' | 'new'): void {
    this.cloneOpen = true;
    this.rowFor = rowFor;
    this.cloneSays = '';
    const here = this.host.context?.folder ?? null;
    this.cloneInto ??= here ? here.replace(/\/[^/]+\/?$/, '') || null : (this.host.deps.homeDir() ?? null);
    this.drawClone();
    this.cloneField.focus();
  }

  /** Clones the address in the clone row into its chosen folder, and makes the clone this task's folder. */
  private async cloneHere(): Promise<void> {
    const url = this.cloneField.value.trim();
    const parent = this.cloneInto;
    if (url === '' || parent === null || this.cloning) return;
    this.cloning = true;
    this.cloneSays = `Cloning into ${shortenPath(parent, this.host.deps.homeDir())}…`;
    this.drawClone();
    try {
      const { folder } = await api.invoke('project:clone', { url, parent });
      this.cloneOpen = false;
      this.cloneField.value = '';
      this.cloneSays = '';
      this.host.scratch = false;
      this.host.folder = folder;
      this.host.failure = '';
      await this.host.refreshContext();
    } catch (error) {
      this.cloneSays = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      this.cloning = false;
      this.drawClone();
    }
  }

  /** Makes a new project of the row's name in its chosen folder (a repository with a first commit), and makes it this task's folder. */
  private async createHere(): Promise<void> {
    const name = this.cloneField.value.trim();
    const parent = this.cloneInto;
    if (name === '' || parent === null || this.cloning) return;
    this.cloning = true;
    this.drawClone();
    try {
      const { folder } = await api.invoke('project:create', { name, parent });
      this.cloneOpen = false;
      this.cloneField.value = '';
      this.cloneSays = '';
      this.host.scratch = false;
      this.host.folder = folder;
      this.host.failure = '';
      await this.host.refreshContext();
    } catch (error) {
      this.cloneSays = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      this.cloning = false;
      this.drawClone();
    }
  }

  /** The clone row: an address, its target folder (another on a press), and Clone, with its status under it. */
  private drawClone(): void {
    this.cloneEl.hidden = !this.cloneOpen;
    if (!this.cloneOpen) return;
    clear(this.cloneIntoBtn);
    this.cloneIntoBtn.append(icon('folder', 12), h('span', {}, this.cloneInto ? `into ${shortenPath(this.cloneInto, this.host.deps.homeDir())}` : 'Choose where…'));
    this.cloneBtn.disabled = this.cloning || this.cloneInto === null;
    const fresh = this.rowFor === 'new';
    this.cloneBtn.textContent = this.cloning ? (fresh ? 'Creating…' : 'Cloning…') : fresh ? 'Create' : 'Clone';
    this.cloneField.placeholder = fresh ? 'The new project’s name' : 'https://…, git@host:owner/repo, or owner/repo';
    this.cloneField.setAttribute('aria-label', fresh ? 'The new project’s name' : 'The address of the repository to clone');
    this.cloneIntoBtn.title = fresh ? 'The folder the new project goes into' : 'The folder the clone goes into';
    this.cloneSaysEl.textContent = this.cloneSays;
    this.cloneSaysEl.hidden = this.cloneSays === '';
  }
}
