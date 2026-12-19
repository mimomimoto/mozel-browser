// A conversation's menus: More for each kind of conversation (Mozel's own agents, T3 Code, Orca), snoozing, the plan
// model, the token limit, the plan's limits and its usage card, and the small menu itself, which opens above its
// button where there is room.

import { compactWay, compactWords, parseTokens, tokensUsed, tokenWords, usageHot, type AgentDriverId, snoozeTimes } from '../../shared/agent.ts';
import { readSnoozeUntil } from '../../shared/t3-shell.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import { botOfChat } from '../../shared/orca-bots.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { conversationWord, hostOfConversation } from '../../shared/agent-hosts.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { taskOfItem } from '../store.ts';
import type { Instance } from './conversation-instance.ts';
import { fmtCount, clock } from './conversation-kit.ts';
import { USAGE_HOVER_MS, CLAUDE_USAGE_URL, usageProgram, usageRowName, usageBar } from './conversation-usage.ts';
import type { ConversationHost } from './conversation.ts';

/** Opens the conversation's menus. */
export class ConversationMenus {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /**
   * Keep Sign-ins: lent tabs keep their sign-ins after quit, in the conversation's own profile. When turned off, main
   * asks before signing them out. The globe's menu has the same switch.
   */
  private keepSignInsRow(inst: Instance): { label: string; says: string; checked: boolean; rule: boolean; run: () => void } {
    const on = this.host.deps.store.state.keptSignIns.includes(inst.threadId);
    return {
      label: 'Keep Sign-ins',
      says: 'Its tabs stay signed in after Mozel quits; the agent can use them while you are away',
      checked: on,
      rule: true,
      run: () => void api.invoke('agent:keep-sign-ins', { threadId: inst.threadId, on: !on }).catch((error: unknown) => this.host.deps.report(error)),
    };
  }

  async secondOpinion(inst: Instance, anchor: HTMLElement): Promise<void> {
    const others = await api.invoke('agent:others', { threadId: inst.threadId }).catch(() => []);
    if (others.length === 0) return this.host.deps.report('No other agent is on this machine to ask: add one in Settings › Agents');
    menu(
      inst,
      anchor,
      others.map((other) => ({
        label: other.name,
        says: 'Reads the work in a branch beside this one and says what it thinks; it changes nothing',
        run: () => void api.invoke('agent:second-opinion', { threadId: inst.threadId, presetId: other.presetId }).catch((error: unknown) => this.host.deps.report(error)),
      })),
    );
  }

  /** Hands the conversation to another agent (main/agent/engine.ts `handOver`). */
  async handOver(inst: Instance, presetId: string): Promise<void> {
    try {
      await api.invoke('agent:hand-over', { threadId: inst.threadId, presetId });
      this.host.deps.threads.refresh(inst.threadId);
    } catch (error) {
      this.host.deps.report(error);
    }
  }

  moreMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    if (isT3Thread(thread.id)) return this.t3Menu(inst, anchor);
    if (hostOfConversation(thread.id)?.hostId === 'orca') return this.orcaMenu(inst, anchor);
    const item = this.host.deps.store.state.snapshot?.items[inst.itemId];
    const task = taskOfItem(this.host.deps.store.state.tasks, item);
    const busy = thread.turns.some((turn) => turn.status === 'running');
    const last = busy ? null : (thread.turns.at(-1) ?? null);
    const answered = last !== null && thread.entries.some((entry) => entry.turn === last.id && entry.kind === 'text' && entry.parent === null);
    const sleeping = thread.snooze !== null && thread.snooze > Date.now();
    const fail = (error: unknown): void => this.host.deps.report(error);
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: 'Changes and review', says: task ? 'Commit, merge, a pull request' : 'What the last message changed', run: () => this.host.deps.review(inst.itemId, inst.threadId, thread.turns.at(-1)?.id ?? null) },
      { label: 'Agent setup', says: 'What it is given before your words', run: () => this.host.deps.agentSetup(inst.itemId) },
      { label: 'Find in thread', run: () => this.host.deps.find() },
      // The agent's new name replaces a hand-given one too: the user asked for it explicitly.
      ...(task && answered
        ? [
            {
              label: 'Write a Title',
              says: task.branch ? 'Its agent names it from the work, and its branch while that is only on this Mac' : 'Its agent names it from the work',
              run: () =>
                void api
                  .invoke('task:name', { taskId: task.id })
                  .then((result) => (result.ok ? undefined : this.host.deps.report(result.message)))
                  .catch(fail),
            },
          ]
        : []),
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.host.deps.simulator!() }] : []),
      ...((): Array<{ label: string; says: string; run: () => void }> => {
        const task = this.host.deps.store.state.tasks.find((candidate) => candidate.threadId === inst.threadId);
        const scratch = this.host.deps.store.state.info?.scratch;
        return task && scratch && task.root === scratch && !task.repository ? [{ label: 'Make It a Project…', says: 'A project of its own: what it made committed, branched and reviewed', run: () => this.host.deps.review(inst.itemId, inst.threadId, null) }] : [];
      })(),
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      // The agent's own sandbox: writes only to its folders, every site asked for (Claude Code), no network (Codex).
      {
        label: 'Run in a Sandbox',
        says: thread.sandboxed ? 'Writes only to its folders; each site is asked for first' : 'Its agent’s own sandbox: writes only to its folders, each site asked for first',
        checked: thread.sandboxed === true,
        run: () => void api.invoke('agent:sandbox', { threadId: inst.threadId, on: thread.sandboxed !== true }).catch(fail),
      },
      this.keepSignInsRow(inst),
      // Only from the project's own checkout; main asks before moving it to a worktree.
      ...(task && task.isolation === 'local' && task.repository && !busy
        ? [{ label: 'Move to a Worktree…', says: 'A branch of its own beside your folder; the conversation goes on there', run: () => void api.invoke('task:to-worktree', { taskId: task.id }).catch(fail) }]
        : []),
      { label: 'Give It Another Folder…', says: (thread.dirs ?? []).length > 0 ? `It works in ${1 + (thread.dirs ?? []).length} folders` : 'A folder it may work in besides its own', run: () => void api.invoke('agent:add-dir', { threadId: inst.threadId }).catch(fail) },
      ...(thread.dirs ?? []).map((dir) => ({ label: `Take Back ${dir.split('/').filter(Boolean).pop() ?? dir}`, says: shortenPath(dir, this.host.deps.store.state.info?.homeDir), run: () => void api.invoke('agent:remove-dir', { threadId: inst.threadId, dir }).catch(fail) })),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      { label: 'Save as JSON…', says: 'Everything it holds, for a program', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'json' }).catch(fail) },
    ];
    const back: typeof items = [];
    if (last !== null) {
      back.push({ label: 'Take back your last message', says: 'Back into the field; the files stay', run: () => void this.host.transcript.rewind(inst, last.id, false) });
      if (last.before) back.push({ label: 'Take it back with its files', says: 'The folder too, as it was before', run: () => void this.host.transcript.rewind(inst, last.id, true) });
    }
    back.push({ label: 'Branch off', says: 'A new conversation that knows all of this', run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) });
    // The state before each rewind is kept for a week and opens as a conversation of its own.
    for (const aside of inst.asides) {
      const when = new Date(aside.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const until = new Date(aside.until).toLocaleDateString([], { month: 'short', day: 'numeric' });
      back.push({ label: 'Bring back what was put aside', says: `${aside.turns} ${aside.turns === 1 ? 'message' : 'messages'} from before ${when}; kept until ${until}`, run: () => void api.invoke('score:bring-back', { asideId: aside.id }).catch(fail) });
    }
    if (!busy && thread.handoff === null && thread.entries.some((entry) => entry.kind === 'user')) back.push({ label: 'Make it shorter', says: compactWords(compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? [])), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch(fail) });
    if (answered) back.push({ label: 'A second opinion', says: 'Another agent reads it, changing nothing', run: () => void this.secondOpinion(inst, anchor) });
    const later: typeof items = sleeping
      ? [{ label: 'Wake', says: 'Its mark calls again', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: null }).catch(fail) }]
      : snoozeTimes(Date.now()).map((time) => ({ label: `Snooze ${time.name.toLowerCase()}`, says: '', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: time.until }).catch(fail) }));
    if (inst.loaded?.view.capabilities.plan) later.push({ label: 'Plan with…', says: thread.planModel ? `${thread.planModel}, then it builds with its own` : 'The same model it builds with', run: () => this.planModelMenu(inst, anchor) });
    later.push({ label: 'Token limit…', says: thread.tokenLimit ? `${tokenWords(tokensUsed(thread))} of ${tokenWords(thread.tokenLimit)} used` : 'No limit: how many tokens it may use', run: () => this.limitMenu(inst, anchor) });
    if (task && !thread.resident) later.push({ label: 'Archive', says: 'The tab goes; the work is kept under Archived', run: () => void api.invoke('agent:settle', { itemId: inst.itemId }).catch(fail) });
    const ruled = (group: typeof items): typeof items => group.map((entry, index) => (index === 0 ? { ...entry, rule: true } : entry));
    menu(inst, anchor, [...items, ...ruled(back), ...ruled(later)]);
  }

  /** The More menu of a T3 Code thread: what Mozel can do with it, settling it, and T3 Code itself for branching, rewinding and settings. */
  private t3Menu(inst: Instance, anchor: HTMLElement): void {
    const fail = (error: unknown): void => this.host.deps.report(error);
    const line = this.host.deps.store.state.threads.find((one) => one.id === inst.threadId);
    const sleeping = line?.snooze !== null && line?.snooze !== undefined && line.snooze > Date.now();
    const unseen = line?.unseen ?? false;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: `Find in ${conversationWord('t3')}`, run: () => this.host.deps.find() },
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.host.deps.simulator!() }] : []),
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      // T3 Code only: Orca's quick chats live in Mozel's Orca project, which Orca cannot move a chat out of.
      ...(isT3Thread(inst.threadId) && this.host.deps.store.state.tasks.find((candidate) => candidate.threadId === inst.threadId)?.quick ? [{ label: 'Make It a Project', says: 'A project of T3 Code’s own, under its folder; the thread goes with it', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'make-project' }).catch(fail) }] : []),
      { label: 'Branch off', says: 'A new thread of T3 Code’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) },
      { label: 'Snooze…', says: sleeping ? `Asleep until ${new Date(line?.snooze ?? 0).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}: wake it, or choose another time` : 'T3 Code’s own times, or one of yours; it sleeps in both', run: () => void this.t3SnoozeMenu(inst, anchor) },
      ...(unseen ? [] : [{ label: 'Mark as Unread', says: 'Its row calls until it is opened again, here and in T3 Code', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'mark-unread' }).catch(fail) }]),
      { label: 'Copy Path', says: 'Its folder', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Thread ID', says: 'T3 Code’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      { label: 'Archive', says: 'Kept in T3 Code’s Archived list; its project’s folder brings it back', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) },
      { label: 'Open T3 Code', says: 'Going back and the agent’s own settings are T3 Code’s', rule: true, run: () => void api.invoke('t3:open').catch(fail) },
    ];
    menu(inst, anchor, items);
  }

  /**
   * The More menu of an Orca chat. Entries for Mozel's own agents (the harness, a sandbox, a token limit, snoozing,
   * a second opinion) are left out: Orca would not carry them out.
   */
  private orcaMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const fail = (error: unknown): void => this.host.deps.report(error);
    const busy = thread.turns.some((turn) => turn.status === 'running');
    const said = thread.entries.some((entry) => entry.kind === 'user');
    const compact = (inst.loaded?.view.catalog.commands ?? []).some((one) => one.name === 'compact');
    // A bot's chat belongs to the bot in Orca: it is not closed from here.
    const bots = botOfChat(this.host.deps.store.state.orcaBots, thread.id) !== null;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      { label: `Find in ${conversationWord('orca')}`, run: () => this.host.deps.find() },
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.host.deps.simulator!() }] : []),
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      ...(inst.loaded?.view.capabilities.fork === true ? [{ label: 'Branch off', says: 'A new chat of Orca’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) }] : []),
      ...(compact && said && !busy ? [{ label: 'Make it shorter', says: 'Orca’s /compact: the agent sums up what was said', run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch(fail) }] : []),
      { label: 'Copy Path', says: 'Its folder', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Chat ID', says: 'Orca’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      ...(bots ? [] : [{ label: 'Close in Orca', says: 'It leaves Orca’s tabs and list; Orca keeps it', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) }]),
      { label: 'Open Orca', says: 'Going back and the agent’s own settings are Orca’s', rule: true, run: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch(fail) },
    ];
    menu(inst, anchor, items);
  }

  /**
   * Snooze for a T3 Code thread: T3 Code's own presets from its settings, Wake while snoozed, and a field that takes
   * "in 2 hours", "tomorrow 9:00", "friday 14:00" or "YYYY-MM-DD HH:MM".
   */
  async t3SnoozeMenu(inst: Instance, anchor: HTMLElement): Promise<void> {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const fail = (error: unknown): void => this.host.deps.report(error);
    const times = await api.invoke('t3:snooze-times').catch((error: unknown) => {
      fail(error);
      return [];
    });
    if (!this.host.instances.has(inst.itemId)) return;
    const snooze = this.host.deps.store.state.threads.find((one) => one.id === inst.threadId)?.snooze ?? null;
    const sleeping = snooze !== null && snooze > Date.now();
    const items: Array<{ label: string; says?: string; rule?: boolean; run: () => void }> = [
      ...(sleeping ? [{ label: 'Wake', says: 'Its mark calls again, here and in T3 Code', run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: null }).catch(fail) }] : []),
      ...times.map((time, index) => ({ label: time.label, says: time.when, rule: sleeping && index === 0, run: () => void api.invoke('agent:snooze', { threadId: inst.threadId, until: time.until }).catch(fail) })),
    ];
    menu(inst, anchor, items, {
      label: 'Until a time of yours',
      placeholder: 'in 2 hours, tomorrow 9:00, friday 14:00',
      run: (value) => {
        const until = readSnoozeUntil(value, Date.now());
        if (until === null) return this.host.deps.report('A time after now: in 2 hours, tomorrow 9:00, friday 14:00, or 2026-11-25 09:00');
        void api.invoke('agent:snooze', { threadId: inst.threadId, until }).catch(fail);
      },
    });
  }

  /** The model a conversation plans with: one of its agent's models, or its build model. */
  private planModelMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const set = (model: string | null): void => void api.invoke('agent:plan-model', { threadId: inst.threadId, model }).catch((error: unknown) => this.host.deps.report(error));
    const models = inst.loaded?.view.catalog.models ?? [];
    menu(
      inst,
      anchor,
      [
        { label: 'The model it builds with', says: 'One model plans and builds', checked: !thread.planModel, run: () => set(null) },
        ...models.map((model, index) => ({ label: model.name, says: model.id === thread.model ? 'Also the one it builds with' : '', checked: thread.planModel === model.id, rule: index === 0, run: () => set(model.id) })),
      ],
      { label: 'Another model', placeholder: 'Its name, as the agent knows it', run: (name) => set(name) },
    );
  }

  /** A conversation's token limit: what it used, removing the limit, or a new one (2M, 500k). */
  private limitMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const used = tokensUsed(thread);
    const set = (tokens: number | null): void => void api.invoke('agent:token-limit', { threadId: inst.threadId, tokens }).catch((error: unknown) => this.host.deps.report(error));
    menu(
      inst,
      anchor,
      [
        { label: `${tokenWords(used)} used`, says: thread.tokenLimit ? `Its limit: ${tokenWords(thread.tokenLimit)} tokens, in and out` : 'In and out, as its agent reported them; no limit', inert: true, run: () => undefined },
        ...(thread.tokenLimit ? [{ label: 'Take the limit off', says: 'It begins turns again however many it uses', rule: true, run: () => set(null) }] : []),
      ],
      {
        label: thread.tokenLimit ? 'Another limit' : 'A limit',
        placeholder: '2M or 500k tokens',
        run: (value) => {
          const tokens = parseTokens(value);
          if (tokens === null) return this.host.deps.report('A limit is a number of tokens from 1k: 2M, 500k or 750000');
          set(tokens);
        },
      },
    );
  }

  /**
   * Hovering the usage meter opens its detail. Only the meter's content is redrawn, so it keeps hearing the pointer, and
   * the pointer is tracked as a point: an element redrawn under a resting pointer never gets an enter event.
   */
  usageHover(inst: Instance): void {
    let timer = 0;
    let at = { x: -1, y: -1 };
    inst.usageEl.addEventListener('pointerover', (event) => {
      at = { x: event.clientX, y: event.clientY };
      if (!(event.target instanceof Element) || !event.target.closest('.cv-usage') || inst.menu) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const meter = inst.usageEl.querySelector<HTMLButtonElement>('.cv-usage');
        const r = meter?.getBoundingClientRect();
        if (meter && r && !inst.menu && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) this.usageCard(inst, meter, false);
      }, USAGE_HOVER_MS);
    });
    inst.usageEl.addEventListener('pointermove', (event) => {
      at = { x: event.clientX, y: event.clientY };
    });
    inst.usageEl.addEventListener('pointerleave', () => window.clearTimeout(timer));
  }

  /**
   * The plan's usage over the bar: every window the program named, how much is used and when it resets. Opened by hover
   * it closes when the pointer leaves; opened by a press it stays until a press elsewhere or Escape. Opening asks the
   * program again (its driver throttles the requests).
   */
  usageCard(inst: Instance, anchor: HTMLButtonElement, pressed: boolean): void {
    const open = inst.menu?.el.classList.contains('cv-usage-card') ? inst.menu : null;
    const ask = (): void => void api.invoke('agent:usage-ask', { threadId: inst.threadId, press: pressed }).catch(() => undefined);
    if (open) {
      if (!pressed) return;
      if (open.el.dataset['pinned'] === 'true') {
        open.close();
        return;
      }
      open.el.dataset['pinned'] = 'true';
      open.el.focus({ preventScroll: true });
      ask();
      return;
    }
    inst.menu?.close();
    const driver = (anchor.dataset['driver'] ?? 'claude') as AgentDriverId;
    const el = h('div', { class: `cv-menu cv-usage-card${keyboardDriven() ? ' still' : ''}`, dataset: { driver, pinned: String(pressed) }, attrs: { role: 'dialog', 'aria-label': 'The plan’s usage', tabindex: '-1' } });
    const meterNow = (): HTMLElement | null => inst.usageEl.querySelector<HTMLElement>('.cv-usage');
    const close = (): void => {
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('pointermove', moved, true);
      meterNow()?.setAttribute('aria-expanded', 'false');
      if (inst.menu?.el === el) inst.menu = null;
    };
    const outside = (event: PointerEvent): void => {
      const meter = meterNow();
      if (!(event.target instanceof Node) || (!el.contains(event.target) && !(meter?.contains(event.target) ?? false))) close();
    };
    // Hover-opened: closes when the pointer is outside the meter, the card and the gap between them.
    const moved = (event: PointerEvent): void => {
      if (el.dataset['pinned'] === 'true') return;
      const a = meterNow()?.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      const box = a ? { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) } : b;
      if (event.clientX < box.left - 6 || event.clientX > box.right + 6 || event.clientY < box.top - 6 || event.clientY > box.bottom + 6) close();
    };
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      meterNow()?.focus({ preventScroll: true });
    });
    this.fillUsageCard(inst, el, driver);
    inst.el.append(el);
    const host = inst.el.getBoundingClientRect();
    const from = anchor.getBoundingClientRect();
    const top = from.top;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const above = top - host.top >= size.height + 12;
    el.style.top = `${Math.max(8, above ? top - host.top - size.height - 6 : from.bottom - host.top + 6)}px`;
    el.style.left = `${Math.max(8, Math.min(host.width - size.width - 8, from.right - host.left - size.width))}px`;
    inst.menu = { el, close };
    anchor.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('pointermove', moved, true);
    if (pressed) el.focus({ preventScroll: true });
    ask();
  }

  fillUsageCard(inst: Instance, el: HTMLElement, driver: AgentDriverId): void {
    const usage = this.host.usage.find((one) => one.driver === driver);
    const program = usageProgram(driver, usage);
    const now = Date.now();
    const windows = (usage?.windows ?? [])
      .filter((window) => (window.resetsAt === null || window.resetsAt > now) && (window.used !== null || window.state !== 'ok'))
      .map((window, index) => ({ window, index }))
      .sort((a, b) => Number(a.window.scoped) - Number(b.window.scoped) || (a.window.minutes ?? Infinity) - (b.window.minutes ?? Infinity) || a.index - b.index)
      .map((entry) => entry.window);
    const plan = usage?.plan ? `${usage.plan.charAt(0).toUpperCase()}${usage.plan.slice(1)} plan` : null;
    clear(el);
    el.append(h('div', { class: 'cv-usage-head' }, h('span', { class: 'cv-usage-title' }, program), plan ? h('span', { class: 'cv-usage-plan' }, plan) : null));
    if (usage?.unavailable) el.append(h('p', { class: 'cv-usage-none' }, `${program} reports no plan usage for how it is signed in.`));
    else if (windows.length === 0) el.append(h('p', { class: 'cv-usage-none' }, `${program} has not said how much is used yet.`));
    else
      el.append(
        h(
          'div',
          { class: 'cv-usage-rows' },
          ...windows.map((window) =>
            h(
              'div',
              { class: `cv-usage-row${usageHot(window) ? ' hot' : ''}${window.state === 'reached' ? ' reached' : ''}`, dataset: { key: window.key } },
              h('span', { class: 'cv-usage-rname' }, usageRowName(window)),
              usageBar(window, true),
              h('span', { class: 'cv-usage-pct' }, window.state === 'reached' ? 'Reached' : window.used !== null ? `${window.used}%` : 'Near its end'),
              h('span', { class: 'cv-usage-reset' }, window.resetsAt !== null ? `Resets ${clock(window.resetsAt)}` : ''),
            ),
          ),
        ),
      );
    el.append(h('p', { class: 'cv-usage-said' }, usage ? `As ${program} reports it · ${clock(usage.at)}` : `As ${program} reports it`));
    if (driver === 'claude')
      el.append(
        h(
          'button',
          {
            class: 'cv-usage-open',
            type: 'button',
            on: {
              click: () => {
                inst.menu?.close();
                this.host.deps.openLink(CLAUDE_USAGE_URL);
              },
            },
          },
          h('span', {}, 'See your usage on claude.ai'),
          icon('external', 12),
        ),
      );
  }

  /** The plan's limits per window, the context fill, and compacting it. */
  limitsMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const when = (at: number | null): string => (at ? `resets ${new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '');
    const rows: Array<{ label: string; says?: string; inert?: boolean; rule?: boolean; run: () => void }> = (inst.limits?.windows ?? []).map((window) => ({ label: `${Math.round(window.usedPercent)}% · ${window.label}`, says: when(window.resetsAt), inert: true, run: () => undefined }));
    if (thread.context && thread.context.window > 0) rows.push({ label: `${Math.round((Math.min(1, thread.context.used / thread.context.window)) * 100)}% · the context`, says: `${fmtCount(thread.context.used)} of ${fmtCount(thread.context.window)} tokens`, inert: true, rule: true, run: () => undefined });
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.turns.some((turn) => turn.status === 'running');
    const way = compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? []);
    rows.push(
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
        : thread.handoff !== null
          ? { label: 'Make it shorter', says: 'Its next message begins a fresh session already', inert: true, run: () => undefined }
          : { label: 'Make it shorter', says: compactWords(way), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch((error: unknown) => this.host.deps.report(error)) },
    );
    menu(inst, anchor, rows);
  }

  compactMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.turns.some((turn) => turn.status === 'running');
    const way = compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? []);
    menu(inst, anchor, [
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
        : thread.handoff !== null
          ? { label: 'Make it shorter', says: 'Its next message begins a fresh session already', inert: true, run: () => undefined }
          : { label: 'Make it shorter', says: compactWords(way), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch((error: unknown) => this.host.deps.report(error)) },
    ]);
  }
}

/** A menu that opens from a conversation's button, above it where there is room. */
export function menu(
  inst: Instance,
  anchor: HTMLElement,
  items: Array<{ label: string; says?: string; checked?: boolean; pic?: string; mark?: string; run: () => void; drop?: { title: string; run: () => void }; rule?: boolean; inert?: boolean }>,
  field?: { label: string; placeholder: string; run: (value: string) => void },
): void {
  inst.menu?.close();
  if (items.length === 0) return;
  // Opened by a key, it appears without animation.
  const el = h('div', { class: `cv-menu${keyboardDriven() ? ' still' : ''}`, attrs: { role: 'menu' } });
  const close = (): void => {
    el.remove();
    document.removeEventListener('pointerdown', outside, true);
    inst.menu = null;
  };
  const outside = (event: PointerEvent): void => {
    if (!(event.target instanceof Node) || (!el.contains(event.target) && !anchor.contains(event.target))) close();
  };
  for (const item of items) {
    el.append(
      h(
        'button',
        {
          class: `cv-menu-row${item.checked ? ' on' : ''}${item.rule ? ' rule' : ''}${item.inert ? ' inert' : ''}`,
          type: 'button',
          // An informational row is announced but does nothing.
          attrs: item.inert ? { role: 'menuitem', 'aria-disabled': 'true' } : { role: 'menuitemradio', 'aria-checked': String(item.checked === true) },
          on: {
            click: () => {
              if (item.inert) return;
              close();
              item.run();
              anchor.focus({ preventScroll: true });
            },
          },
        },
        item.pic ? h('img', { class: 'cv-menu-pic', attrs: { src: item.pic, alt: '' } }) : h('span', { class: 'cv-menu-check' }, item.checked ? icon('check', 12) : null),
        h('span', { class: 'cv-menu-words' }, h('span', { class: 'cv-menu-label' }, item.mark ? providerMark(item.mark, 13) : null, item.label), item.says ? h('span', { class: 'cv-menu-says' }, item.says) : null),
        item.drop
          ? h(
              'span',
              {
                class: 'iconbtn sm cv-menu-drop',
                title: item.drop.title,
                attrs: { role: 'button', tabindex: '-1', 'aria-label': item.drop.title },
                on: {
                  click: (event) => {
                    event.stopPropagation();
                    close();
                    item.drop!.run();
                    anchor.focus({ preventScroll: true });
                  },
                },
              },
              icon('x', 11),
            )
          : null,
      ),
    );
  }
  if (field) {
    // An optional last row is a field: what is typed and confirmed is the choice.
    const input = h('input', { class: 'cv-menu-row cv-menu-field', type: 'text', placeholder: field.placeholder, spellcheck: false, attrs: { 'aria-label': field.label, autocomplete: 'off' } });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      const value = input.value.trim();
      if (value === '') return;
      close();
      field.run(value);
      anchor.focus({ preventScroll: true });
    });
    el.append(input);
  }
  el.addEventListener('keydown', (event) => {
    const rows = [...el.querySelectorAll<HTMLElement>('.cv-menu-row')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      rows[(at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus({ preventScroll: true });
    }
  });
  inst.el.append(el);
  // A button on the field's own bar opens the menu above the whole field: laid over the field's top, the field would
  // cover the menu's last rows.
  const host = inst.el.getBoundingClientRect();
  const from = anchor.getBoundingClientRect();
  const top = (anchor.closest('.cv-composer') ?? anchor).getBoundingClientRect().top;
  // The laid-out size: measured during the opening scale (0.97), it would come out short and end over the field.
  const size = { width: el.offsetWidth, height: el.offsetHeight };
  const above = top - host.top >= size.height + 12;
  el.style.top = `${Math.max(8, above ? top - host.top - size.height - 6 : from.bottom - host.top + 6)}px`;
  el.style.left = `${Math.max(8, Math.min(host.width - size.width - 8, from.right - host.left - size.width))}px`;
  inst.menu = { el, close };
  document.addEventListener('pointerdown', outside, true);
  (el.querySelector<HTMLElement>('.cv-menu-row.on') ?? el.querySelector<HTMLElement>('.cv-menu-row'))?.focus({ preventScroll: true });
}
