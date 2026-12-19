// The desk's lists (components/tasks.ts) that open from its quiet line and from All projects…: past sessions of the
// agents' own programs to go on with, the branch a worktree starts from, the project's issues and pull requests to
// begin from, and folders the agents worked in that are not projects here.

import { agentWords } from '../../shared/host-words.ts';
import type { PullRequestLine } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import { taskIssueFrom } from '../../shared/task-issue.ts';
import type { TaskComposer } from './tasks.ts';

/** What the part reads and calls on the desk. */
type Host = Pick<TaskComposer, 'agentChip' | 'closePop' | 'context' | 'deps' | 'draw' | 'failure' | 'folder' | 'fromBranch' | 'hostMakesWorktrees' | 'openPop' | 'pickedIssue' | 'promptEl' | 'refreshContext' | 'scratch' | 'withoutProject'>;

export class ComposerLists {
  private readonly host: Host;
  branchesAnswer: { folder: string; list: string[] } | 'asking' | null = null;
  readonly branchBtn = h('button', { class: 'desk-how-act desk-from-branch', type: 'button', title: 'The branch it starts from, in a worktree of its own', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
  readonly branchesPop = h('div', { class: 'desk-pop desk-branches-pop', hidden: true });
  pullsAnswer: { folder: string; list: PullRequestLine[]; message: string; issues: Array<{ number: number; name?: string; title: string; body: string; url: string }>; issueMessage: string } | 'asking' | null = null;
  readonly pullBtn = h('button', { class: 'desk-quiet-btn desk-from-pull', type: 'button', title: 'Begin from an issue or a pull request of the project: it goes into the field, for the agent to read', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, 'From an issue or PR…');
  readonly pullsPop = h('div', { class: 'desk-pop desk-pulls-pop', hidden: true });
  /** Folders the agents' own programs worked in that are not projects here, listed under the projects. */
  readonly foundEl = h('div', { class: 'desk-chips desk-found-list', attrs: { role: 'group', 'aria-label': 'Folders your agents worked in' } });
  private pastAnswer: Array<{ program: 'claude' | 'codex'; id: string; cwd: string; title: string; at: number }> | 'asking' | null = null;
  /** The host a past session goes to, or why none can take it (asked with the list). */
  private pastTo: { hostId: AgentHostId | null; name: string | null; why: string | null } | null = null;
  /** The session a host is importing now; the list waits. */
  private pastBusy: string | null = null;
  readonly pastBtn = h('button', { class: 'desk-how-act desk-from-past', type: 'button', title: 'A session of Claude Code or Codex from their own history on this Mac, brought in to go on with', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, icon('history', 13), h('span', {}, 'Past sessions…'));
  readonly pastPop = h('div', { class: 'desk-pop desk-past-pop', hidden: true });

  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Projects the agents worked in, from their own history, that are not open: a chip each under the open projects,
   * choosing the folder as Another folder… would. Drawn in a list of its own so the chips above (and their focus) stay
   * when the answer comes.
   */
  async askFound(): Promise<void> {
    const found = await api.invoke('agent:cli-folders').catch(() => []);
    clear(this.foundEl);
    if (this.host.openPop !== 'project') return;
    for (const one of found) {
      const name = one.folder.split(/[\\/]/).filter(Boolean).pop() ?? one.folder;
      const by = [...new Set(one.programs.map((program) => agentWords(program)))].join(', ');
      this.foundEl.append(
        h(
          'button',
          {
            class: 'desk-chip desk-found',
            type: 'button',
            title: `${shortenPath(one.folder, this.host.deps.homeDir())}: ${by} worked here (${one.sessions} ${one.sessions === 1 ? 'session' : 'sessions'}), not open in Mozel`,
            dataset: { folder: one.folder },
            on: {
              click: () => {
                this.host.scratch = false;
                this.host.folder = one.folder;
                this.host.failure = '';
                this.host.closePop();
                void this.host.refreshContext();
              },
            },
          },
          icon('history', 13),
          h('span', { class: 'desk-name' }, name),
          h('span', { class: 'desk-sub' }, `${by} · ${one.sessions}`),
        ),
      );
    }
  }

  /** Asks for the sessions the agents' own programs kept, when the list opens. */
  async askPast(): Promise<void> {
    this.pastAnswer = 'asking';
    this.pastTo = null;
    this.drawPast();
    const [sessions, to] = await Promise.all([
      api.invoke('agent:cli-sessions').catch(() => []),
      api.invoke('agent:cli-import-to', { hostId: this.host.agentChip.value?.hostId ?? null }).catch((error: unknown) => ({ hostId: null, name: null, why: error instanceof Error ? error.message : String(error) })),
    ]);
    this.pastAnswer = sessions;
    this.pastTo = to;
    this.drawPast();
  }

  /** The list of past sessions: each by its words, program, folder and time; a press imports it. */
  drawPast(): void {
    this.pastPop.hidden = this.host.openPop !== 'past';
    this.pastBtn.setAttribute('aria-expanded', String(this.host.openPop === 'past'));
    if (this.host.openPop !== 'past') return;
    clear(this.pastPop);
    const answer = this.pastAnswer;
    if (answer === null || answer === 'asking') {
      this.pastPop.append(h('p', { class: 'desk-pop-note' }, 'Reading their history…'));
      return;
    }
    if (answer.length === 0) {
      this.pastPop.append(h('p', { class: 'desk-pop-note' }, 'Neither Claude Code nor Codex has kept a session on this Mac.'));
      return;
    }
    // Where a pick goes: a linked host imports the session, or none can yet.
    const to = this.pastTo;
    const host = to?.hostId ? to.name : null;
    const busy = this.pastBusy !== null;
    this.pastPop.append(h('p', { class: 'desk-pop-note desk-past-to', attrs: { role: 'status' } }, busy ? `${host ?? 'The host'} is taking it in…` : host ? `Goes on in ${host}, which takes the session in itself` : (to?.why ?? '')));
    const list = h('div', { class: 'desk-past-list', attrs: { role: 'listbox', 'aria-label': 'Past sessions' } });
    for (const session of answer) {
      const folder = session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? session.cwd;
      list.append(
        h(
          'button',
          {
            class: 'desk-past',
            type: 'button',
            title: `${session.title}\n${session.cwd}`,
            dataset: { id: session.id },
            disabled: host === null || busy,
            attrs: { role: 'option', 'aria-selected': String(this.pastBusy === session.id), 'aria-disabled': String(host === null || busy) },
            on: {
              click: () => {
                if (host === null || this.pastBusy !== null) return;
                this.pastBusy = session.id;
                this.drawPast();
                void api
                  .invoke('agent:cli-import', { program: session.program, id: session.id, hostId: to?.hostId ?? null })
                  .then(() => {
                    this.pastBusy = null;
                    this.host.closePop();
                    this.host.deps.close();
                  })
                  .catch((error: unknown) => {
                    this.pastBusy = null;
                    this.drawPast();
                    this.host.deps.report(error);
                  });
              },
            },
          },
          h('span', { class: 'desk-past-title' }, session.title),
          h('span', { class: 'desk-past-where' }, `${agentWords(session.program)} · ${folder} · ${new Date(session.at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`),
        ),
      );
    }
    this.pastPop.append(list);
  }

  /** Asks for the project's branches when the list opens (local first, then remote, newest first). */
  async askBranches(): Promise<void> {
    const folder = this.host.withoutProject() ? null : (this.host.context?.folder ?? null);
    if (folder === null) return;
    this.branchesAnswer = 'asking';
    this.drawBranches();
    const { list } = await api.invoke('task:branches', { folder }).catch(() => ({ list: [] as string[] }));
    this.branchesAnswer = { folder, list };
    this.drawBranches();
  }

  /** Fetches a pull request's branch from origin as the next task's starting point. */
  private async startFromPull(branch: string): Promise<void> {
    const folder = this.host.withoutProject() ? null : (this.host.context?.folder ?? null);
    if (folder === null || this.host.context?.canIsolate !== true || !this.host.hostMakesWorktrees()) return;
    const fetched = await api.invoke('task:fetch-branch', { folder, branch }).catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }));
    if (!fetched.ok) {
      this.host.failure = fetched.message;
      this.host.draw(true);
      return;
    }
    this.host.fromBranch = fetched.ref;
    this.host.draw(true);
  }

  /** "from …" on the line under the field, and its list: the project's own branch first, then the others. */
  drawBranches(): void {
    const context = this.host.context;
    // A starting branch belongs to a worktree: not offered where the host makes none for a chat (Orca), whose chat begins
    // in the project's own checkout on its current branch.
    const shown = context !== null && !this.host.withoutProject() && context.canIsolate === true && context.repository === true && this.host.hostMakesWorktrees();
    this.branchBtn.hidden = !shown;
    this.branchesPop.hidden = this.host.openPop !== 'branch';
    this.branchBtn.setAttribute('aria-expanded', String(this.host.openPop === 'branch'));
    const current = context?.branch ?? null;
    this.branchBtn.replaceChildren(icon('branch', 13), h('span', {}, `from ${this.host.fromBranch ?? current ?? 'HEAD'}`), icon('chevron', 11));
    if (this.host.openPop !== 'branch') return;
    clear(this.branchesPop);
    const answer = this.branchesAnswer;
    if (answer === null || answer === 'asking') {
      this.branchesPop.append(h('p', { class: 'desk-pop-note' }, 'Reading the branches…'));
      return;
    }
    const names = [...new Set([...(current ? [current] : []), ...answer.list])].slice(0, 30);
    const list = h('div', { class: 'desk-chips', attrs: { role: 'listbox', 'aria-label': 'Branches' } });
    for (const name of names) {
      const on = (this.host.fromBranch ?? current) === name;
      list.append(
        h(
          'button',
          {
            class: `desk-chip desk-branch${on ? ' on' : ''}`,
            type: 'button',
            dataset: { branch: name },
            attrs: { role: 'option', 'aria-selected': String(on) },
            on: {
              click: () => {
                this.host.fromBranch = name === current ? null : name;
                this.host.closePop();
                this.host.draw(true);
              },
            },
          },
          icon('branch', 12),
          h('span', { class: 'desk-name' }, name),
          name === current ? h('span', { class: 'desk-sub' }, 'the project’s') : null,
        ),
      );
    }
    this.branchesPop.append(names.length > 0 ? list : h('p', { class: 'desk-pop-note' }, 'No branch to start from.'));
  }

  /** Asks the host's program for the project's pull requests (cached a minute by main), then draws the list. */
  async askPulls(): Promise<void> {
    const folder = this.host.withoutProject() ? null : (this.host.context?.folder ?? null);
    if (folder === null) return;
    if (this.pullsAnswer !== null && this.pullsAnswer !== 'asking' && this.pullsAnswer.folder === folder) return this.drawPulls();
    this.pullsAnswer = 'asking';
    this.drawPulls();
    const failed = (error: unknown): { list: never[]; message: string } => ({ list: [], message: error instanceof Error ? error.message : String(error) });
    const [pullsFound, issuesFound] = await Promise.all([api.invoke('task:pulls', { folder }).catch(failed), api.invoke('task:issues', { folder }).catch(failed)]);
    this.pullsAnswer = { folder, ...pullsFound, issues: issuesFound.list, issueMessage: issuesFound.message };
    this.drawPulls();
  }

  /** The list of pull requests, open ones first; a chosen one goes into the field above what is there. */
  drawPulls(): void {
    const scratch = this.host.withoutProject();
    this.pullBtn.hidden = scratch || this.host.context?.repository !== true;
    this.drawPast();
    this.pullBtn.setAttribute('aria-expanded', String(this.host.openPop === 'pull'));
    this.pullsPop.hidden = this.host.openPop !== 'pull';
    if (this.host.openPop !== 'pull') return;
    clear(this.pullsPop);
    const answer = this.pullsAnswer;
    if (answer === null || answer === 'asking') {
      this.pullsPop.append(h('p', { class: 'desk-pop-note' }, 'Asking the host…'));
      return;
    }
    // Open issues first, each with its words; then the pull requests.
    const issues = h('div', { class: 'desk-chips', attrs: { role: 'listbox', 'aria-label': 'Issues' } });
    for (const issue of answer.issues.slice(0, 12)) {
      const name = issue.name ?? `#${issue.number}`;
      issues.append(
        h(
          'button',
          {
            class: 'desk-chip desk-issue',
            type: 'button',
            title: issue.url,
            dataset: { number: String(issue.number) },
            on: {
              click: () => {
                const body = issue.body.trim();
                this.host.promptEl.value = `Issue ${name}: ${issue.title}\n${issue.url}${body ? `\n\n${body}` : ''}\n\n` + this.host.promptEl.value;
                this.host.pickedIssue = taskIssueFrom({ name, title: issue.title, url: issue.url });
                this.host.closePop();
                this.host.promptEl.dispatchEvent(new Event('input'));
                this.host.promptEl.focus({ preventScroll: true });
              },
            },
          },
          icon('circle', 12),
          h('span', { class: 'desk-sub' }, name),
          h('span', { class: 'desk-name' }, issue.title),
        ),
      );
    }
    this.pullsPop.append(answer.issues.length > 0 ? issues : h('p', { class: 'desk-pop-note desk-issues-note' }, answer.issueMessage || 'No open issue.'));
    if (answer.list.length === 0) {
      this.pullsPop.append(h('p', { class: 'desk-pop-note desk-pulls-note' }, answer.message || 'No pull request.'));
      return;
    }
    const rank = { open: 0, merged: 1, closed: 2 } as const;
    const list = h('div', { class: 'desk-chips desk-pulls-list', attrs: { role: 'listbox', 'aria-label': 'Pull requests' } });
    for (const pull of [...answer.list].sort((a, b) => rank[a.state] - rank[b.state]).slice(0, 12)) {
      list.append(
        h(
          'button',
          {
            class: 'desk-chip desk-pull',
            type: 'button',
            title: `${pull.head} → ${pull.base}`,
            dataset: { number: String(pull.number) },
            on: {
              click: () => {
                const words = `Pull request #${pull.number}: ${pull.title} (${pull.head} → ${pull.base})\n${pull.url}\n\n`;
                this.host.promptEl.value = words + this.host.promptEl.value;
                this.host.closePop();
                // It starts from the pull request's branch, fetched now.
                if (pull.state === 'open') void this.startFromPull(pull.head);
                this.host.promptEl.dispatchEvent(new Event('input'));
                this.host.promptEl.focus({ preventScroll: true });
              },
            },
          },
          icon('branch', 12),
          h('span', { class: 'desk-sub' }, `#${pull.number}`),
          h('span', { class: 'desk-name' }, pull.title),
          h('span', { class: 'desk-sub' }, pull.draft ? 'draft' : pull.state),
        ),
      );
    }
    this.pullsPop.append(list);
  }
}
