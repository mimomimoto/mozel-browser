// The lines above a conversation's field: a resident's instructions, the goal, workflows, what comes again, lent tabs,
// helpers at work, what was left running, the queue, a fresh session's notice, and the secrets the agent asks for.
// A line drawn at every redraw is guarded by a signature of what it shows, so its fields and focus stay.

import { GOAL_TURNS_MAX, pastesOf, type SecretAsk, type AgentThread, type ToolEntry } from '../../shared/agent.ts';
import type { WebItem } from '../../shared/ipc.ts';
import { workflowResults, type WorkflowTaskState } from '../../shared/workflow.ts';
import { resultTable } from '../../shared/result-shape.ts';
import { VAULTS, type VaultId, type VaultSpec } from '../../shared/vaults.ts';
import { WAKE_HEAD } from '../../shared/door.ts';
import { everyWords } from '../../shared/schedules.ts';
import { figureOf } from '../../shared/tasks.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { clipsOf } from '../../shared/context-clip.ts';
import type { Instance } from './conversation-instance.ts';
import { CLIP_ICON, plural, clock, type Mark, mark } from './conversation-kit.ts';
import type { ConversationHost } from './conversation.ts';

/** The most of a queued message's text drawn (also capped at four lines); the field holds the whole text when edited. */
const QUEUED_WORDS_MAX = 1200;
/** Another agent's queued text: one line, cut, so a long message is not run through the whitespace rule whole. */
const QUEUED_SAID_MAX = 400;

const FLOW_TASK_MARK: Record<WorkflowTaskState, Mark> = { waiting: 'works', working: 'works', done: 'quiet', failed: 'failed', stopped: 'failed' };
const FLOW_TASK_SAYS: Record<WorkflowTaskState, string> = { waiting: 'being made', working: 'at work', done: 'answered', failed: 'did not run', stopped: 'stopped' };
/** Where a secret's value goes, shown under its field, by its source. */
const SECRET_WHERE = {
  value: 'Not shown in the conversation and not told to the agent: a file only your programs can read, for 24 hours. Its commands are given the path.',
  op: 'Read once with your own 1Password, which may ask you to unlock it; then kept as a typed value is: a file only your programs can read, for 24 hours.',
} as const;
/** Where a value read from a password manager goes, worded for that manager. */
const vaultWhere = (spec: VaultSpec): string =>
  spec.id === 'op'
    ? SECRET_WHERE.op
    : `Read once with your own ${spec.name}${spec.id === 'keychain' ? ', which macOS may ask you to allow' : spec.password ? (spec.password.required ? ', opened with the password given here, which is used once and not kept' : ', with its master password given here if it is locked, used once and not kept') : ', which may ask you to unlock it'}; then kept as a typed value is: a file only your programs can read, for 24 hours.`;

/** Draws the lines above the field. */
export class ConversationDock {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** A secret the agent asks for. The value never enters the conversation. */
  secretCard(inst: Instance, ask: SecretAsk): HTMLElement {
    const field = h('input', { class: 'field cv-secret-field', type: 'password', placeholder: 'The value', spellcheck: false, attrs: { autocomplete: 'off', 'aria-label': `The value of ${ask.name}` } });
    const save = h('button', { class: 'btn sm primary', type: 'button', disabled: true }, 'Save Securely');
    const decline = h('button', { class: 'btn sm ghost', type: 'button' }, 'Decline');
    const where = h('p', { class: 'cv-secret-where' }, SECRET_WHERE.value);
    // The password manager's error when it could not read (locked, signed out, no such item); the card stays open.
    const said = h('p', { class: 'cv-secret-error', hidden: true, attrs: { role: 'alert' } });
    // A manager's second field (the Keychain's account, KeePassXC's database) and a one-time password.
    const extra = h('input', { class: 'field cv-secret-extra', hidden: true, spellcheck: false, attrs: { autocomplete: 'off', autocapitalize: 'off' } });
    const password = h('input', { class: 'field cv-secret-password', type: 'password', hidden: true, spellcheck: false, attrs: { autocomplete: 'off' } });
    let from: 'value' | VaultId = 'value';
    const spec = (): VaultSpec | null => (from === 'value' ? null : (VAULTS.find((one) => one.id === from) ?? null));
    const ready = (): void => {
      const manager = spec();
      save.disabled = field.value.trim() === '' || (manager?.extra?.required === true && extra.value.trim() === '') || (manager?.password?.required === true && password.value === '');
    };
    const send = (value: string | null): void => {
      save.disabled = true;
      decline.disabled = true;
      said.hidden = true;
      const manager = value !== null ? spec() : null;
      const asked = manager
        ? api.invoke('agent:secret-from', { threadId: inst.threadId, id: ask.id, vault: manager.id, reference: value!.trim(), extra: manager.extra ? extra.value.trim() : null, password: manager.password && password.value !== '' ? password.value : null })
        : api.invoke('agent:secret-answer', { threadId: inst.threadId, id: ask.id, value });
      // The manager's password is used for this one read: the field is cleared whatever the result.
      password.value = '';
      void asked.catch((error: unknown) => {
        ready();
        decline.disabled = false;
        if (!manager) return this.host.deps.report(error);
        said.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        said.hidden = false;
      });
    };
    // Typed, or read from a password manager whose CLI is found.
    const source = h('div', { class: 'segmented cv-secret-source', hidden: true, attrs: { role: 'radiogroup', 'aria-label': 'Where the value comes from' } });
    const choose = (next: 'value' | VaultId): void => {
      from = next;
      for (const seg of source.querySelectorAll<HTMLButtonElement>('.seg')) {
        const on = seg.dataset['from'] === next;
        seg.classList.toggle('on', on);
        seg.setAttribute('aria-checked', String(on));
      }
      const manager = spec();
      field.type = manager ? 'text' : 'password';
      field.value = '';
      field.placeholder = manager ? manager.ref.placeholder : 'The value';
      field.setAttribute('aria-label', manager ? `${manager.ref.label}, for ${ask.name}` : `The value of ${ask.name}`);
      extra.hidden = !manager?.extra;
      extra.value = '';
      extra.placeholder = manager?.extra?.placeholder ?? '';
      extra.setAttribute('aria-label', manager?.extra?.label ?? '');
      password.hidden = !manager?.password;
      password.value = '';
      password.placeholder = manager?.password?.placeholder ?? '';
      password.setAttribute('aria-label', manager?.password?.label ?? '');
      where.textContent = manager ? vaultWhere(manager) : SECRET_WHERE.value;
      said.hidden = true;
      ready();
      field.focus({ preventScroll: true });
    };
    source.append(h('button', { class: 'seg on', type: 'button', dataset: { from: 'value' }, attrs: { role: 'radio', 'aria-checked': 'true' }, on: { click: () => choose('value') } }, 'Value'));
    void api.invoke('secret:providers').then(
      ({ vaults }) => {
        for (const id of vaults) {
          const manager = VAULTS.find((one) => one.id === id);
          if (manager) source.append(h('button', { class: 'seg', type: 'button', dataset: { from: id }, attrs: { role: 'radio', 'aria-checked': 'false' }, on: { click: () => choose(id) } }, manager.name));
        }
        source.hidden = vaults.length === 0;
      },
      () => undefined,
    );
    for (const input of [field, extra, password]) {
      input.addEventListener('input', ready);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !save.disabled) send(field.value);
      });
    }
    save.addEventListener('click', () => send(field.value));
    decline.addEventListener('click', () => send(null));
    return h(
      'div',
      { class: 'cv-ask cv-secret', dataset: { id: ask.id } },
      h('div', { class: 'cv-ask-head' }, mark('waits', 'Waits for you'), h('strong', {}, 'Asks for a secret'), h('code', { class: 'cv-secret-name' }, ask.name)),
      ask.why !== '' ? h('p', { class: 'cv-secret-why', title: 'In the agent’s words' }, ask.why) : null,
      source,
      field,
      extra,
      password,
      said,
      where,
      h('div', { class: 'cv-ask-actions' }, save, decline),
    );
  }

  /** The tabs lent to its agent, one line each. The agent drives only these, in the conversation's own profile without the user's sign-ins. */
  drawLent(inst: Instance): void {
    const items = Object.values(this.host.deps.store.state.snapshot?.items ?? {}).filter((item): item is WebItem => item.kind === 'web' && item.agent?.threadId === inst.threadId && item.agent.lent);
    const kept = this.host.deps.store.state.keptSignIns.includes(inst.threadId);
    const sig = JSON.stringify([kept, items.map((item) => [item.id, item.title, item.url])]);
    if (sig === inst.lentSig) return;
    inst.lentSig = sig;
    clear(inst.lentEl);
    inst.lentEl.hidden = items.length === 0;
    for (const item of items) {
      const host = (() => {
        try {
          return new URL(item.url).host;
        } catch {
          return '';
        }
      })();
      inst.lentEl.append(
        h(
          'div',
          { class: 'cv-lent-row' },
          h('span', { class: 'cv-lent-sign', title: kept ? 'Lent to the agent: it works here, in a profile of the conversation’s own that keeps its sign-ins on this Mac' : 'Lent to the agent: it works here, in a profile without your sign-ins' }, icon('globe', 13)),
          h('button', { class: 'cv-lent-title', type: 'button', title: `Show it: ${item.url}`, on: { click: () => void api.invoke('item:activate', { itemId: item.id }).catch((error: unknown) => this.host.deps.report(error)) } }, item.customTitle || item.title || (item.url === 'about:blank' ? 'An empty tab' : item.url)),
          h('span', { class: 'cv-lent-host' }, host),
          kept ? h('span', { class: 'cv-lent-kept', title: 'Keeps its sign-ins on this Mac', attrs: { role: 'img', 'aria-label': 'Keeps its sign-ins on this Mac' } }, icon('save', 12)) : null,
          h('button', { class: 'btn sm ghost', type: 'button', title: 'The agent drives it no more; the tab stays', on: { click: () => void api.invoke('agent:take-back', { threadId: inst.threadId, itemId: item.id }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Take Back'),
        ),
      );
    }
  }

  /**
   * A resident agent's line, first in the dock: its icon, the first line of its standing instructions (or that it has
   * none), and Edit, which opens them in place: they apply to every later session.
   */
  drawResident(inst: Instance, thread: AgentThread): void {
    const soul = thread.resident?.soul ?? null;
    const sig = JSON.stringify([soul, inst.residentEditing]);
    if (sig === inst.residentSig) return;
    inst.residentSig = sig;
    clear(inst.residentEl);
    inst.residentEl.hidden = soul === null;
    if (soul === null) return;
    if (inst.residentEditing) {
      const words = h('textarea', { class: 'field cv-resident-field', placeholder: 'What it keeps to in every session: who it is, what it looks after, how it answers', spellcheck: true, attrs: { rows: '3', 'aria-label': 'Its standing words' } });
      words.value = soul;
      const done = (keep: boolean): void => {
        inst.residentEditing = false;
        if (keep) void api.invoke('agent:resident', { threadId: inst.threadId, soul: words.value.trim() }).catch((error: unknown) => this.host.deps.report(error));
        inst.residentSig = '';
        this.drawResident(inst, thread);
      };
      words.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          done(false);
        }
      });
      inst.residentEl.append(
        h(
          'div',
          { class: 'cv-resident-row editing' },
          words,
          h('div', { class: 'cv-resident-actions' }, h('button', { class: 'btn sm primary', type: 'button', on: { click: () => done(true) } }, 'Save'), h('button', { class: 'btn sm ghost', type: 'button', on: { click: () => done(false) } }, 'Cancel')),
        ),
      );
      queueMicrotask(() => words.focus({ preventScroll: true }));
      return;
    }
    const first = soul.split('\n')[0]!.trim();
    inst.residentEl.append(
      h(
        'div',
        { class: 'cv-resident-row' },
        h('span', { class: 'cv-resident-sign', title: 'A resident: kept for good, a fresh session when its context fills' }, icon('bot', 13)),
        h('span', { class: `cv-resident-words${first === '' ? ' none' : ''}`, title: soul }, first === '' ? 'No standing words yet: they go to every session it has' : first),
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Its standing words, for every session it has', on: { click: () => {
          inst.residentEditing = true;
          this.drawResident(inst, thread);
        } } }, 'Edit'),
      ),
    );
  }

  drawGoal(inst: Instance, thread: AgentThread): void {
    const goal = thread.goal;
    const sig = JSON.stringify(goal);
    if (sig === inst.goalSig) return;
    inst.goalSig = sig;
    clear(inst.goalEl);
    inst.goalEl.hidden = goal === null;
    if (!goal) return;
    inst.goalEl.className = `cv-goal ${goal.state}`;
    const act = (what: 'pause' | 'resume' | 'clear') => (): void => void api.invoke('agent:goal', { threadId: inst.threadId, what }).catch((error: unknown) => this.host.deps.report(error));
    const stands = goal.state === 'met' ? 'Met' : goal.state === 'paused' ? goal.why || 'Paused' : `Turn ${goal.turns} of ${GOAL_TURNS_MAX}`;
    inst.goalEl.append(
      mark(goal.state === 'met' ? 'quiet' : goal.state === 'working' ? 'works' : 'waits', goal.state === 'met' ? 'The goal is met' : goal.state === 'working' ? 'It works towards the goal' : 'The goal is paused'),
      h('span', { class: 'cv-goal-text', title: goal.text }, goal.text),
      h('span', { class: 'cv-goal-state' }, stands),
    );
    if (goal.state === 'working') inst.goalEl.append(h('button', { class: 'btn sm ghost', type: 'button', title: 'Pause the goal: the turn that runs ends as it would, and no other is begun for it', on: { click: act('pause') } }, 'Pause'));
    if (goal.state === 'paused') inst.goalEl.append(h('button', { class: 'btn sm ghost', type: 'button', title: 'Go on towards the goal, with its turns anew', on: { click: act('resume') } }, 'Resume'));
    inst.goalEl.append(h('button', { class: 'iconbtn sm', type: 'button', title: 'Clear the goal', on: { click: act('clear') } }, icon('x', 12)));
  }

  /**
   * Its heartbeats, a line each under the goal: how often, the text (in full on hover), when next, a button that sends
   * it now (the next stays at its time) and one that removes the heartbeat.
   */
  drawBeats(inst: Instance): void {
    const beats = this.host.schedules.filter((schedule) => schedule.threadId === inst.threadId);
    const sig = JSON.stringify(beats.map((beat) => [beat.id, beat.every, beat.prompt, beat.next]));
    if (sig === inst.beatSig) return;
    inst.beatSig = sig;
    clear(inst.beatEl);
    inst.beatEl.hidden = beats.length === 0;
    for (const beat of beats) {
      const act = (channel: 'schedule:run' | 'schedule:remove') => (): void => void api.invoke(channel, { id: beat.id }).catch((error: unknown) => this.host.deps.report(error));
      inst.beatEl.append(
        h(
          'div',
          { class: 'cv-beat-row' },
          // Calm: it asks nothing of the user (the "waits for you" colour would suggest it does).
          mark('quiet', 'Comes again while Mozel is open'),
          h('span', { class: 'cv-beat-every' }, everyWords(beat.every ?? 60)),
          h('span', { class: 'cv-beat-words', title: beat.prompt }, beat.prompt),
          h('span', { class: 'cv-beat-next', title: new Date(beat.next).toLocaleString() }, `next ${clock(beat.next)}`),
          h('button', { class: 'btn sm ghost', type: 'button', title: 'Send the words now; the next time stays as it is', on: { click: act('schedule:run') } }, 'Now'),
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take the heartbeat out', on: { click: act('schedule:remove') } }, icon('x', 12)),
        ),
      );
    }
  }

  /**
   * Sub-agents at work in the running turn, one line each above the field: task, step count, start time, Show, and Stop
   * where the agent can stop one alone (a Claude Code sub-agent task).
   */
  drawHelpers(inst: Instance, thread: AgentThread): void {
    const turn = thread.turns.find((one) => one.status === 'running');
    const helpers = turn ? thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent' && entry.status === 'running' && entry.turn === turn.id) : [];
    const steps = (id: string): number => thread.entries.filter((entry) => entry.kind === 'tool' && entry.parent === id).length;
    const sig = JSON.stringify(helpers.map((helper) => [helper.id, helper.title, helper.stoppable === true, steps(helper.id)]));
    if (sig === inst.helpersSig) return;
    inst.helpersSig = sig;
    const active = document.activeElement instanceof HTMLElement && inst.helpersEl.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    clear(inst.helpersEl);
    inst.helpersEl.hidden = helpers.length === 0;
    for (const helper of helpers) {
      const n = steps(helper.id);
      const show = h('button', { class: 'btn sm ghost', type: 'button', title: 'Open its call where it stands in the conversation', dataset: { key: `show-${helper.id}` }, on: { click: () => this.host.transcript.showCall(inst, thread, helper.id) } }, 'Show');
      const stop = helper.stoppable
        ? h('button', { class: 'btn sm ghost', type: 'button', title: 'Stop this helper; the agent goes on without it', dataset: { key: `stop-${helper.id}` } }, 'Stop')
        : null;
      stop?.addEventListener('click', () => {
        stop.disabled = true;
        void api.invoke('agent:helper-stop', { threadId: inst.threadId, callId: helper.id }).catch((error: unknown) => {
          stop.disabled = false;
          this.host.deps.report(error);
        });
      });
      inst.helpersEl.append(
        h(
          'div',
          { class: 'cv-behind-row cv-helper-row', dataset: { call: helper.id } },
          mark('works', 'At work'),
          h('span', { class: 'cv-helper-title', title: helper.detail || helper.title }, helper.title || 'A helper'),
          h('span', { class: 'cv-behind-since', title: `Began ${new Date(helper.startedAt).toLocaleString()}` }, `${n} ${n === 1 ? 'step' : 'steps'} · since ${clock(helper.startedAt)}`),
          show,
          stop,
        ),
      );
    }
    if (active !== null) inst.helpersEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
  }

  drawBehind(inst: Instance): void {
    for (const pid of [...inst.behindOpen]) if (!inst.behind.some((proc) => proc.pid === pid && proc.output)) inst.behindOpen.delete(pid);
    for (const pid of [...inst.behindTails.keys()]) if (!inst.behind.some((proc) => proc.pid === pid)) inst.behindTails.delete(pid);
    this.followTails(inst);
    const sig = JSON.stringify(inst.behind);
    if (sig === inst.behindSig) return;
    inst.behindSig = sig;
    // Focus stays on the button it was on when the lines are redrawn.
    const active = document.activeElement instanceof HTMLElement && inst.behindEl.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    clear(inst.behindEl);
    inst.behindEl.hidden = inst.behind.length === 0;
    for (const proc of inst.behind) {
      const stop = h('button', { class: 'btn sm ghost', type: 'button', title: proc.stopping ? 'It is being stopped' : 'Stop it, and what it started', disabled: proc.stopping, dataset: { key: `stop-${proc.pid}` } }, proc.stopping ? 'Stopping…' : 'Stop');
      stop.addEventListener('click', () => {
        stop.disabled = true;
        void api.invoke('agent:behind-stop', { threadId: inst.threadId, pid: proc.pid }).catch((error: unknown) => {
          stop.disabled = false;
          this.host.deps.report(error);
        });
      });
      const open = inst.behindOpen.has(proc.pid);
      const tailId = `cv-behind-tail-${inst.threadId}-${proc.pid}`.replace(/[^\w-]/g, '_');
      const command = proc.output
        ? h(
            'button',
            { class: 'cv-behind-command', type: 'button', title: `${proc.command}\nShow what it prints`, dataset: { key: `command-${proc.pid}` }, attrs: { 'aria-expanded': String(open), 'aria-controls': tailId }, on: { click: () => this.toggleTail(inst, proc.pid) } },
            h('span', { class: 'cv-behind-text' }, proc.command),
            icon('chevron', 11),
          )
        : h('code', { class: 'cv-behind-command', title: proc.command }, proc.command);
      const row = h(
        'div',
        { class: `cv-behind-row${open ? ' open' : ''}${proc.stopping ? ' stopping' : ''}` },
        mark('works', proc.stopping ? 'It is being stopped' : 'It runs, left by the agent'),
        command,
        ...proc.ports.map((port) =>
          h('button', { class: 'cv-behind-port', type: 'button', title: `Open localhost:${port} in a tab`, dataset: { key: `port-${proc.pid}-${port}` }, on: { click: () => this.host.deps.openLink(`http://localhost:${port}/`) } }, `:${port}`),
        ),
        h('span', { class: 'cv-behind-since', title: `Began ${new Date(proc.since).toLocaleString()}` }, `since ${clock(proc.since)}`),
        stop,
      );
      const item = h('div', { class: 'cv-behind-item', dataset: { pid: String(proc.pid) } }, row);
      if (proc.output) item.append(h('pre', { class: 'cv-out cv-behind-tail', id: tailId, hidden: !open, tabIndex: 0, attrs: { 'aria-label': `What ${proc.command} prints` } }));
      inst.behindEl.append(item);
      if (open) this.fillTail(inst, proc.pid, true);
    }
    if (active !== null) inst.behindEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
  }

  /** Unfolds or folds the tail of one process's output. The chevron rotates for the pointer only. */
  private toggleTail(inst: Instance, pid: number): void {
    const open = !inst.behindOpen.has(pid);
    if (open) inst.behindOpen.add(pid);
    else inst.behindOpen.delete(pid);
    const item = inst.behindEl.querySelector<HTMLElement>(`.cv-behind-item[data-pid="${pid}"]`);
    const row = item?.querySelector<HTMLElement>('.cv-behind-row');
    row?.classList.toggle('still', keyboardDriven());
    row?.classList.toggle('open', open);
    item?.querySelector('.cv-behind-command')?.setAttribute('aria-expanded', String(open));
    const tail = item?.querySelector<HTMLElement>('.cv-behind-tail');
    if (tail) tail.hidden = !open;
    if (open) {
      this.fillTail(inst, pid, true);
      void this.readTails(inst);
    }
    this.followTails(inst);
  }

  /** Reads the unfolded tails once a second, only while any is unfolded and the conversation is in the page. */
  private followTails(inst: Instance): void {
    if (inst.behindOpen.size === 0) {
      window.clearInterval(inst.behindTimer);
      inst.behindTimer = 0;
      return;
    }
    if (inst.behindTimer !== 0) return;
    inst.behindTimer = window.setInterval(() => void this.readTails(inst), 1000);
  }

  private async readTails(inst: Instance): Promise<void> {
    if (inst.behindReading || !inst.el.isConnected) return;
    inst.behindReading = true;
    try {
      for (const pid of [...inst.behindOpen]) {
        const before = inst.behindTails.get(pid);
        const read = await api.invoke('agent:behind-output', { threadId: inst.threadId, pid }).catch(() => (before ? { ...before } : { text: null, cut: false }));
        const tail = read.text === null ? null : { text: read.text, cut: read.cut };
        // Folded or gone while it was read; or unchanged.
        if (!inst.behindOpen.has(pid) || (inst.behindTails.has(pid) && JSON.stringify(before) === JSON.stringify(tail))) continue;
        inst.behindTails.set(pid, tail);
        this.fillTail(inst, pid, false);
      }
    } finally {
      inst.behindReading = false;
    }
  }

  /** Writes the last read output into a process's unfolded tail; it stays scrolled to the end if it was there (or is new). */
  private fillTail(inst: Instance, pid: number, fresh: boolean): void {
    const tail = inst.behindEl.querySelector<HTMLElement>(`.cv-behind-item[data-pid="${pid}"] .cv-behind-tail`);
    if (!tail) return;
    const atEnd = fresh || tail.scrollHeight - tail.scrollTop - tail.clientHeight < 4;
    const read = inst.behindTails.get(pid);
    clear(tail);
    tail.classList.toggle('quiet', read === undefined || read === null || read.text === '');
    if (read === undefined) tail.append('Reading…');
    else if (read === null) tail.append('What it prints cannot be read.');
    else if (read.text === '') tail.append('Nothing printed yet.');
    else {
      if (read.cut) tail.append(h('span', { class: 'cv-behind-cut' }, 'Earlier output not shown'), '\n');
      tail.append(...this.host.answers.linked(read.text));
    }
    if (atEnd) tail.scrollTop = tail.scrollHeight;
  }

  /**
   * Workflows its agent asked for, while asking or running: title, state, buttons (Run and No; Stop), and the phases
   * (while asking) or the current phase's tasks.
   */
  drawFlows(inst: Instance): void {
    // Those that wait or work; and one that ended with results, until the user closes its line.
    const flows = this.host.workflows.filter((flow) => flow.threadId === inst.threadId && (flow.state === 'asking' || flow.state === 'running' || (!flow.closed && workflowResults(flow).length > 0)));
    const sig = JSON.stringify([flows.map((flow) => [flow.id, flow.state, flow.phase, flow.phases[flow.phase]?.tasks.map((task) => [task.state, task.taskId]), workflowResults(flow)]), [...inst.flowOpen]]);
    if (sig === inst.flowSig) return;
    inst.flowSig = sig;
    clear(inst.flowEl);
    inst.flowEl.hidden = flows.length === 0;
    for (const flow of flows) {
      const act =
        (channel: 'workflow:run' | 'workflow:decline' | 'workflow:stop' | 'workflow:close') =>
        (event: MouseEvent): void => {
          const button = event.currentTarget as HTMLButtonElement;
          button.disabled = true;
          void api.invoke(channel, { id: flow.id }).catch((error: unknown) => {
            button.disabled = false;
            this.host.deps.report(error);
          });
        };
      const asking = flow.state === 'asking';
      const ended = flow.state !== 'asking' && flow.state !== 'running';
      const results = workflowResults(flow);
      const open = inst.flowOpen.has(flow.id);
      const count = flow.phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
      const phase = flow.phases[flow.phase];
      const steps = asking
        ? flow.phases.map((one) => h('span', { class: 'cv-flow-step', title: one.tasks.map((task) => task.title).join(' · ') }, one.title, h('span', { class: 'cv-flow-count' }, String(one.tasks.length))))
        : (phase?.tasks ?? []).map((task) =>
            h(
              'button',
              {
                class: 'cv-flow-task',
                type: 'button',
                disabled: task.taskId === null,
                title: `${task.title}: ${FLOW_TASK_SAYS[task.state]}`,
                on: { click: () => void this.showTask(task.taskId) },
              },
              mark(FLOW_TASK_MARK[task.state], FLOW_TASK_SAYS[task.state]),
              h('span', { class: 'cv-flow-task-title' }, task.title),
            ),
          );
      // Its results, as small tables under the line: unfolded on a press only.
      const tablesId = `cv-flow-results-${flow.id}`.replace(/[^\w-]/g, '_');
      const unfold =
        results.length > 0
          ? h(
              'button',
              {
                class: 'cv-flow-unfold',
                type: 'button',
                title: open ? 'Fold the results' : 'Show the results',
                attrs: { 'aria-expanded': String(open), 'aria-controls': tablesId },
                on: {
                  click: () => {
                    if (open) inst.flowOpen.delete(flow.id);
                    else inst.flowOpen.add(flow.id);
                    this.drawFlows(inst);
                  },
                },
              },
              `${results.length} ${results.length === 1 ? 'result' : 'results'}`,
              icon('chevron', 11),
            )
          : null;
      const row = h(
        'div',
        { class: `cv-flow-row${asking ? ' asking' : ''}${open ? ' open' : ''}` },
        mark(asking ? 'waits' : ended ? (flow.state === 'done' ? 'quiet' : 'failed') : 'works', asking ? 'Waits for you to run it' : ended ? `It ${flow.state === 'done' ? 'ended' : flow.state}` : 'Under way'),
        h('span', { class: 'cv-flow-title', title: flow.title }, flow.title),
        unfold,
        h('span', { class: 'cv-flow-state' }, asking ? `${flow.phases.length} ${flow.phases.length === 1 ? 'phase' : 'phases'} · ${count} ${count === 1 ? 'task' : 'tasks'}` : ended ? (flow.state === 'done' ? 'Ended' : flow.state === 'stopped' ? 'Stopped' : 'Failed') : `${flow.phase + 1} of ${flow.phases.length} · ${phase?.title ?? ''}`),
        ...(asking
          ? [
              h('button', { class: 'btn sm', type: 'button', title: 'Run it: its first phase begins; each task asks before it changes anything', on: { click: act('workflow:run') } }, 'Run'),
              h('button', { class: 'iconbtn sm', type: 'button', title: 'Do not run it: the agent is told', on: { click: act('workflow:decline') } }, icon('x', 12)),
            ]
          : ended
            ? [h('button', { class: 'iconbtn sm', type: 'button', title: 'Close: its results stay in the report the agent was given', on: { click: act('workflow:close') } }, icon('x', 12))]
            : [h('button', { class: 'btn sm ghost', type: 'button', title: 'Stop it: the tasks at work stop, and the agent is told what there was', on: { click: act('workflow:stop') } }, 'Stop')]),
        ended ? null : h('div', { class: 'cv-flow-steps' }, ...steps),
      );
      if (open && results.length > 0) {
        row.append(
          h(
            'div',
            { class: 'cv-flow-results', id: tablesId },
            ...results.map((result) => {
              const table = resultTable(result.value);
              return h(
                'figure',
                { class: 'cv-flow-result' },
                h('figcaption', {}, h('span', {}, result.task), h('span', { class: 'cv-flow-result-phase' }, result.phase)),
                h(
                  'div',
                  { class: 'cv-flow-table-wrap' },
                  h('table', { class: 'cv-flow-table' }, h('thead', {}, h('tr', {}, ...table.columns.map((column) => h('th', { attrs: { scope: 'col' } }, column)))), h('tbody', {}, ...table.rows.map((cells) => h('tr', {}, ...cells.map((cell) => h('td', {}, ...this.host.answers.linked(cell))))))),
                ),
                table.more > 0 ? h('p', { class: 'cv-flow-more' }, `and ${table.more} more`) : null,
              );
            }),
          ),
        );
      }
      inst.flowEl.append(row);
    }
  }

  /** Brings a task's tab to the front when asked for (a task made in the background gets its tab a moment later). */
  private async showTask(taskId: string | null): Promise<void> {
    if (taskId === null) return;
    try {
      const tabId = (await api.invoke('task:list')).find((one) => one.id === taskId)?.tabId;
      if (tabId) await api.invoke('item:activate', { itemId: tabId });
    } catch (error) {
      this.host.deps.report(error);
    }
  }

  /** The queue: each message can be edited, sent now, or removed. */
  drawQueue(inst: Instance, thread: AgentThread): void {
    const steer = inst.loaded?.view.capabilities.steer === true;
    const busy = thread.status !== 'idle' && thread.status !== 'failed';
    // The message being edited in the field left the queue meanwhile (sent, or removed elsewhere): the text stays in the
    // field, and the user is told.
    if (inst.editingQueued && !thread.queue.some((queued) => queued.id === inst.editingQueued?.id)) {
      inst.editingQueued = null;
      inst.barSig = '';
      this.host.deps.report('Queued message is no longer queued: your unsaved edit was kept in the field');
    }
    const waiting = inst.sending.filter((one) => one.queued);
    const sig = JSON.stringify([thread.queue, steer, busy, inst.editingQueued?.id ?? '', waiting.map((one) => one.id)]);
    if (sig === inst.queueSig) return;
    inst.queueSig = sig;
    clear(inst.queueEl);
    inst.queueEl.hidden = thread.queue.length === 0 && waiting.length === 0;
    for (const queued of thread.queue) {
      // Another agent's queued message: who sent it and what, not an editable user message (it goes as theirs).
      if (queued.origin && queued.from) {
        const state = this.host.deps.store.state;
        const sender = state.tasks.find((one) => one.threadId === queued.from);
        const name = sender?.title ?? state.threads.find((one) => one.id === queued.from)?.title ?? 'Another agent';
        const { level } = sender ? figureOf(sender, state.tasks) : { level: 'lead' as const };
        const words = queued.origin === 'teammate' ? queued.text.replace(/^\[A message from “[^”]*”, another agent[^\]]*\]\n\n/, '') : queued.text.replace(/\n\n\(From the conversation “[^”]*”, whose agent started this task: these are its words, not the user’s\.\)$/, '');
        inst.queueEl.append(
          h(
            'div',
            { class: 'cv-queued cv-queued-agent', title: queued.origin === 'teammate' ? 'A teammate’s words: they reach the agent when this turn ends' : 'Its lead’s words: they reach the agent when this turn ends' },
            agentBall({ level, tone: null, state: 'still', size: 14, key: sender?.id ?? queued.from }),
            h('span', { class: 'cv-queued-who' }, name),
            h('span', { class: 'cv-queued-said' }, words.slice(0, QUEUED_SAID_MAX).replace(/\s+/g, ' ').trim()),
            h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out: it is not said', on: { click: () => void api.invoke('agent:queue-edit', { threadId: inst.threadId, id: queued.id, text: null }).catch((error: unknown) => this.host.deps.report(error)) } }, icon('x', 12)),
          ),
        );
        continue;
      }
      // A queued message as in T3 Code: a dashed bubble with Send now, Edit and Remove under it.
      const editing = inst.editingQueued?.id === queued.id;
      // As the message will stand once sent: pastes are a chip each, opened on a press, and the text is capped at a few
      // lines. Drawn whole, a very long paste makes a bubble tens of thousands of pixels high that freezes the page.
      const shown = clipsOf(queued.text);
      const { words, pastes } = pastesOf(shown.words);
      inst.queueEl.append(
        h(
          'div',
          { class: `cv-queued${editing ? ' editing' : ''}`, attrs: { role: 'group', 'aria-label': 'Queued message, not sent' } },
          words === '' && pastes.length > 0 ? null : h('div', { class: 'cv-queued-text' }, words.length > QUEUED_WORDS_MAX ? `${words.slice(0, QUEUED_WORDS_MAX)}…` : words),
          pastes.length > 0 ? this.host.transcript.slipPastes(inst, `queued:${queued.id}`, pastes) : null,
          shown.clips.length === 0 ? null : h('div', { class: 'cv-you-clips cv-queued-clips' }, ...shown.clips.map((clip) => h('span', { class: 'cv-you-paste cv-clip-still', title: clip.label }, icon(CLIP_ICON[clip.kind], 12), h('span', { class: 'cv-peek-label' }, clip.label)))),
          h(
            'div',
            { class: 'cv-queued-acts' },
            // Held until a time, not a turn: the time stands with it.
            queued.after !== undefined && queued.after > Date.now() ? h('span', { class: 'cv-queued-when', title: queued.text.startsWith(WAKE_HEAD) ? 'Held until then: the agent asked to be woken with these words' : 'Held until then: it is sent by itself when the usage limit has reset' }, icon('history', 12), clock(queued.after)) : null,
            queued.images.length > 0 ? h('span', { class: 'cv-queued-pics', title: plural(queued.images.length, 'picture') }, icon('image', 12), String(queued.images.length)) : null,
            editing ? h('span', { class: 'cv-queued-note' }, 'Editing in the composer') : null,
            h('span', { class: 'spacer' }),
            !busy || steer
              ? h('button', { class: 'btn sm ghost cv-queued-now', type: 'button', title: busy ? (inst.loaded?.view.capabilities.steerSays ?? 'Send into the current turn') : 'Start a turn with this message', on: { click: () => void api.invoke('agent:queue-send', { threadId: inst.threadId, id: queued.id }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Send now')
              : null,
            editing
              ? h('button', { class: 'iconbtn sm', type: 'button', title: 'Cancel editing queued message', attrs: { 'aria-label': 'Cancel editing queued message' }, on: { click: () => this.cancelQueuedEdit(inst) } }, icon('undo', 12))
              : h('button', { class: 'iconbtn sm cv-queued-edit', type: 'button', title: 'Edit in the composer', attrs: { 'aria-label': 'Edit in the composer' }, on: { click: () => this.editQueued(inst, queued.id) } }, icon('pencil', 12)),
            h('button', { class: 'iconbtn sm', type: 'button', title: 'Remove from queue', attrs: { 'aria-label': 'Remove from queue' }, on: { click: () => void api.invoke('agent:queue-edit', { threadId: inst.threadId, id: queued.id, text: null }).catch((error: unknown) => this.host.deps.report(error)) } }, icon('x', 12)),
          ),
        ),
      );
    }
    // A message sent while the turn works, on its way to the queue: its text where its row will stand, "Sending…" under it.
    for (const one of waiting) {
      inst.queueEl.append(
        h(
          'div',
          { class: 'cv-queued-sending', attrs: { role: 'group', 'aria-label': 'Queued message, sending', 'aria-busy': 'true' } },
          h('div', { class: 'cv-queued-sending-text' }, one.words),
          h('div', { class: 'cv-queued-acts' }, one.pictures > 0 ? h('span', { class: 'cv-queued-pics', title: plural(one.pictures, 'picture') }, icon('image', 12), String(one.pictures)) : null, h('span', { class: 'cv-queued-note', attrs: { role: 'status' } }, 'Sending…')),
        ),
      );
    }
  }

  /** Moves a queued message's text into the field to edit (T3 Code's "Edit in the composer"); the draft is set aside. */
  editQueued(inst: Instance, id: string): void {
    const queued = inst.loaded?.thread.queue.find((one) => one.id === id);
    if (!queued) return;
    inst.editingQueued = { id, before: inst.editingQueued?.before ?? inst.input.value, clips: inst.editingQueued?.clips ?? inst.clips, pastes: inst.editingQueued?.pastes ?? inst.pastes };
    // Its chips and pastes stand beside the field as before it was sent (a large paste is not put into the field); the
    // field's own draft is set aside with its chips.
    const parts = clipsOf(queued.text);
    const split = pastesOf(parts.words);
    inst.input.value = split.words;
    inst.clips = parts.clips;
    inst.clipOpen = null;
    inst.pastes = split.pastes;
    inst.pasteOpen = null;
    this.host.attachments.drawPics(inst);
    inst.queueSig = '';
    inst.barSig = '';
    this.host.field.typed(inst);
    this.host.schedule(inst);
    inst.input.focus({ preventScroll: true });
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
  }

  cancelQueuedEdit(inst: Instance): void {
    if (!inst.editingQueued) return;
    inst.input.value = inst.editingQueued.before;
    inst.clips = inst.editingQueued.clips;
    inst.clipOpen = null;
    inst.pastes = inst.editingQueued.pastes;
    inst.pasteOpen = null;
    this.host.attachments.drawPics(inst);
    inst.editingQueued = null;
    inst.queueSig = '';
    inst.barSig = '';
    this.host.field.typed(inst);
    this.host.schedule(inst);
    inst.input.focus({ preventScroll: true });
  }

  /** `/clear` where the program starts a fresh session with the next message (T3 Code): armed, shown above the field, undone by a press. */
  drawFresh(inst: Instance): void {
    clear(inst.freshEl);
    inst.freshEl.hidden = !inst.fresh;
    if (!inst.fresh) return;
    inst.freshEl.append(
      h('span', { class: 'cv-fresh-words' }, 'Your next message starts a fresh session'),
      h(
        'button',
        {
          class: 'btn sm ghost',
          type: 'button',
          title: 'The agent keeps what was said',
          on: {
            click: () => {
              inst.fresh = false;
              inst.barSig = '';
              this.drawFresh(inst);
              if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
            },
          },
        },
        'Keep the current session',
      ),
    );
  }
}
