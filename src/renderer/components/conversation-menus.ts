// A conversation's menus: More for each kind of conversation (T3 Code, Orca, one kept in Mozel), snoozing, the plan's
// limits, and the small menu itself, which opens above its button where there is room.

import { compactWay, compactWords, snoozeTimes } from '../../shared/agent.ts';
import { readSnoozeUntil } from '../../shared/t3-shell.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import { botOfChat } from '../../shared/orca-bots.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { conversationWord, hostOfConversation } from '../../shared/agent-hosts.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { taskOfItem } from '../store.ts';
import type { Instance } from './conversation-instance.ts';
import { fmtCount } from './conversation-kit.ts';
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

  /** The find bar is the main window's: a conversation's own window has none. */
  private findRow(label: string): Array<{ label: string; run: () => void }> {
    return this.host.deps.solo ? [] : [{ label, run: () => this.host.deps.find() }];
  }

  moreMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    if (isT3Thread(thread.id)) return this.t3Menu(inst, anchor);
    if (hostOfConversation(thread.id)?.hostId === 'orca') return this.orcaMenu(inst, anchor);
    const item = this.host.deps.store.state.snapshot?.items[inst.itemId];
    const task = taskOfItem(this.host.deps.store.state.tasks, item);
    const fail = (error: unknown): void => this.host.deps.report(error);
    menu(inst, anchor, [
      ...this.findRow('Find in thread'),
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      { label: 'Save as JSON…', says: 'Everything it holds, for a program', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'json' }).catch(fail) },
      ...(task ? [{ label: 'Archive', says: 'The tab goes; the work is kept under Archived', rule: true, run: () => void api.invoke('agent:settle', { itemId: inst.itemId }).catch(fail) }] : []),
    ]);
  }

  /** Snooze, in Mozel alone: its mark does not call until then, and its host goes on listing it as it was. */
  private snoozeRow(inst: Instance, anchor: HTMLElement): { label: string; says: string; run: () => void } {
    const until = this.sleepsUntil(inst);
    return { label: 'Snooze…', says: until !== null ? `Asleep until ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}: wake it, or choose another time` : 'Its mark does not call until then', run: () => this.snoozeMenu(inst, anchor) };
  }

  private sleepsUntil(inst: Instance): number | null {
    const until = this.host.deps.store.state.threads.find((one) => one.id === inst.threadId)?.snooze ?? null;
    return until !== null && until > Date.now() ? until : null;
  }

  /** The More menu of a T3 Code thread: what Mozel can do with it, and T3 Code itself for rewinding and the agent's settings. */
  private t3Menu(inst: Instance, anchor: HTMLElement): void {
    const fail = (error: unknown): void => this.host.deps.report(error);
    const line = this.host.deps.store.state.threads.find((one) => one.id === inst.threadId);
    const unseen = line?.unseen ?? false;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      ...this.findRow(`Find in ${conversationWord('t3')}`),
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.host.deps.simulator!() }] : []),
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      // T3 Code only: Orca's quick chats live in Mozel's Orca project, which Orca cannot move a chat out of.
      ...(isT3Thread(inst.threadId) && this.host.deps.store.state.tasks.find((candidate) => candidate.threadId === inst.threadId)?.quick ? [{ label: 'Make It a Project', says: 'A project of T3 Code’s own, under its folder; the thread goes with it', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'make-project' }).catch(fail) }] : []),
      { label: 'Branch off', says: 'A new thread of T3 Code’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) },
      this.snoozeRow(inst, anchor),
      ...(unseen ? [] : [{ label: 'Mark as Unread', says: 'Its row calls until it is opened again, here and in T3 Code', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'mark-unread' }).catch(fail) }]),
      { label: 'Copy Path', says: 'Its folder', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Thread ID', says: 'T3 Code’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      { label: 'Archive', says: 'It leaves Mozel’s list; T3 Code keeps it as it was', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) },
      { label: 'Open T3 Code', says: 'Going back and the agent’s own settings are T3 Code’s', rule: true, run: () => void api.invoke('t3:open').catch(fail) },
    ];
    menu(inst, anchor, items);
  }

  /**
   * The More menu of an Orca chat: what Orca carries out.
   */
  private orcaMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    const fail = (error: unknown): void => this.host.deps.report(error);
    const busy = thread.turns.some((turn) => turn.status === 'running');
    const said = thread.entries.some((entry) => entry.kind === 'user');
    const compact = (inst.loaded?.view.catalog.commands ?? []).some((one) => one.name === 'compact');
    // A bot's chat stands under its bot: it is no row of the list's own.
    const bots = botOfChat(this.host.deps.store.state.orcaBots, thread.id) !== null;
    const items: Array<{ label: string; says?: string; rule?: boolean; checked?: boolean; run: () => void }> = [
      ...this.findRow(`Find in ${conversationWord('orca')}`),
      { label: 'Open the folder in…', says: 'An editor, a terminal or a Git app of yours', run: () => void api.invoke('agent:open-in', { threadId: inst.threadId }).catch(fail) },
      ...(this.host.deps.simulator ? [{ label: 'iOS Simulator', says: 'Its screen beside the conversation, to give it as a picture', run: () => this.host.deps.simulator!() }] : []),
      ...(this.host.deps.solo ? [] : [{ label: 'Open in New Window', says: 'This conversation in a window of its own; it stays a tab here', run: () => void api.invoke('conversation:window', { itemId: inst.itemId }).catch(fail) }]),
      { label: 'Save as Markdown…', says: 'What was said and done, to read', run: () => void api.invoke('agent:export', { threadId: inst.threadId, format: 'markdown' }).catch(fail) },
      this.keepSignInsRow(inst),
      ...(inst.loaded?.view.capabilities.fork === true ? [{ label: 'Branch off', says: 'A new chat of Orca’s that knows all of this', rule: true, run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: null }).catch(fail) }] : []),
      ...(compact && said && !busy ? [{ label: 'Make it shorter', says: 'Orca’s /compact: the agent sums up what was said', run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch(fail) }] : []),
      { label: 'Copy Path', says: 'Its folder', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-path' }).catch(fail) },
      { label: 'Copy Chat ID', says: 'Orca’s own id of it', run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'copy-id' }).catch(fail) },
      ...(bots ? [] : [this.snoozeRow(inst, anchor), { label: 'Archive', says: 'It leaves Mozel’s list; Orca keeps it as it was', rule: true, run: () => void api.invoke('t3:thread', { itemId: inst.itemId, action: 'archive' }).catch(fail) }]),
      { label: 'Open Orca', says: 'Going back and the agent’s own settings are Orca’s', rule: true, run: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch(fail) },
    ];
    menu(inst, anchor, items);
  }

  /** The times to sleep until, Wake while it sleeps, and a field that takes "in 2 hours", "tomorrow 9:00", "friday 14:00" or "YYYY-MM-DD HH:MM". */
  snoozeMenu(inst: Instance, anchor: HTMLElement): void {
    if (!inst.loaded?.thread) return;
    const fail = (error: unknown): void => this.host.deps.report(error);
    const sleep = (until: number | null): void => void api.invoke('agent:snooze', { threadId: inst.threadId, until }).catch(fail);
    const sleeping = this.sleepsUntil(inst) !== null;
    const items: Array<{ label: string; says?: string; rule?: boolean; run: () => void }> = [
      ...(sleeping ? [{ label: 'Wake', says: 'Its mark calls again', run: () => sleep(null) }] : []),
      ...snoozeTimes(Date.now()).map((time, index) => ({ label: time.name, says: new Date(time.until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }), rule: sleeping && index === 0, run: () => sleep(time.until) })),
    ];
    menu(inst, anchor, items, {
      label: 'Until a time of yours',
      placeholder: 'in 2 hours, tomorrow 9:00, friday 14:00',
      run: (value) => {
        const until = readSnoozeUntil(value, Date.now());
        if (until === null) return this.host.deps.report('A time after now: in 2 hours, tomorrow 9:00, friday 14:00, or 2026-11-25 09:00');
        sleep(until);
      },
    });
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
    if (this.canCompact(inst)) rows.push(
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
        : { label: 'Make it shorter', says: compactWords(way), run: () => void api.invoke('agent:compact', { threadId: inst.threadId }).catch((error: unknown) => this.host.deps.report(error)) },
    );
    menu(inst, anchor, rows);
  }

  /** A host's conversation is made shorter only by a command its agent has. */
  private canCompact(inst: Instance): boolean {
    return hostOfConversation(inst.threadId) === null || (inst.loaded?.view.catalog.commands ?? []).some((one) => one.name === 'compact');
  }

  compactMenu(inst: Instance, anchor: HTMLElement): void {
    const thread = inst.loaded?.thread;
    if (!thread) return;
    if (!this.canCompact(inst)) return this.limitsMenu(inst, anchor);
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.turns.some((turn) => turn.status === 'running');
    const way = compactWay(thread.driver, inst.loaded?.view.catalog.commands ?? []);
    menu(inst, anchor, [
      busy
        ? { label: 'Make it shorter', says: 'When the turn has ended', inert: true, run: () => undefined }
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
  // Its lists were asked for first, and an agent at work has the bar drawn again meanwhile: the button there now.
  if (!anchor.isConnected) {
    const now = inst.el.querySelector<HTMLElement>(`.${[...anchor.classList].map((name) => CSS.escape(name)).join('.')}`);
    if (!now) return;
    anchor = now;
  }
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
