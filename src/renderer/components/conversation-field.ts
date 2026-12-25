// A conversation's field: the text with its marks drawn behind it, the placeholder and the agent's guess at the next
// message, the bar under it (the agent, its model and access, tools, the context and the plan's usage), and the keys
// the field and the conversation answer.

import { AGENT_ACCESS, PERMISSION_WORDS, fieldMarks, fieldStyles, type AgentAccess, type FieldStyle, type AgentThread, type UserEntry, HOST_CARD_KINDS, type AgentProviderChoices } from '../../shared/agent.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import { markdownKey } from '../../shared/compose.ts';
import { hueOfTone, toneOf } from '../lib/team-hue.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, type IconName } from '../lib/dom.ts';
import { composingKey } from '../lib/composing.ts';
import { discMeter, ringMeter } from '../lib/dots.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import { providerMark } from '../lib/provider-mark.ts';
import type { LoadedThread } from '../lib/threads.ts';
import type { Instance } from './conversation-instance.ts';
import { OWN_COMMANDS, fmtCount, put } from './conversation-kit.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** How often a conversation asks its host for the plan's limits. */
const LIMITS_EVERY_MS = 60_000;

/** Draws the field and its bar, and answers their keys. */
export class ConversationField {
  private readonly host: ConversationHost;
  /** A canvas to measure text in the field's font (italics widened to their upright width). */
  private measure: CanvasRenderingContext2D | null = null;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  writeIn(inst: Instance, words: string): void {
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    input.setRangeText(`${before === '' || /\s$/.test(before) ? '' : ' '}${words}`, at, input.selectionEnd ?? at, 'end');
    this.typed(inst);
  }

  redrawBar(inst: Instance): void {
    inst.barSig = '';
    if (inst.loaded) this.drawBar(inst, inst.loaded);
  }

  private lendButton(threadId: string): HTMLButtonElement {
    const button = h('button', { class: 'iconbtn sm cv-tool cv-lend', type: 'button', title: 'Lend it a page to work in: a tab of its own, without your sign-ins', attrs: { 'aria-haspopup': 'menu' } }, icon('globe', 14));
    button.addEventListener('click', () => {
      const r = button.getBoundingClientRect();
      void api.invoke('agent:lend-menu', { threadId, x: Math.round(r.left), y: Math.round(r.bottom + 4) }).catch((error: unknown) => this.host.deps.report(error));
    });
    return button;
  }

  placeholder(inst: Instance, thread: AgentThread): void {
    // A proposal card does not change what the field says.
    const asking = this.host.asks.asked(inst, thread);
    const request = asking?.kind === 'proposal' ? undefined : asking;
    // The placeholder uses T3 Code's words: its three triggers where the program has commands and skills, what Return does
    // during a run, and what a question's answer is for.
    const catalogued = (inst.loaded?.view.catalog.skills?.length ?? 0) > 0 || isT3Thread(thread.id);
    const question = request?.kind === 'question' ? this.host.asks.questionShown(inst, request)?.question : undefined;
    inst.input.placeholder = inst.editingQueued
      ? ''
      : question
        ? question.custom === false
          ? 'Choose an option above'
          : question.options.length === 0
            ? 'Type your answer'
            : 'Type your own answer, or leave this blank to use the selected option'
        : request
          ? inst.loaded?.view.capabilities.refusalWords && isT3Thread(thread.id)
            ? 'Send feedback to decline this request'
            : 'Or say what to do instead'
          : thread.turns.length === 0
            ? inst.page
              ? this.host.pane?.page?.board
                ? 'Think out loud: the AI sees the board'
                : 'Ask about this page'
              : catalogued
                ? 'Ask anything. @ files, $ skills, / commands'
                : 'What should be done?'
            : thread.status === 'working' || thread.status === 'starting'
              ? this.host.asks.steerFirst(inst)
                ? 'Say more: it goes into this turn'
                : 'Say more: it is sent when this turn is done'
              : catalogued
                ? 'Ask anything. @ files, $ skills, / commands'
                : 'Say more';
  }

  /** Under the field: what goes with the message, what the agent is, what it may do, and the button that sends or stops. */
  drawBar(inst: Instance, loaded: LoadedThread): void {
    const { thread, view } = loaded;
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const words = inst.input.value.trim() !== '';
    // A card its host draws (a secret, a link, a report) is answered on the card: the field sends as it would without it.
    const asking = this.host.asks.asked(inst, thread);
    const request = asking && HOST_CARD_KINDS.has(asking.kind) ? undefined : asking;
    const draft = words || this.host.attachments.holds(inst, !request);
    // Text longer than the program accepts is flagged under the field and not sent (T3 Code's 120,000 characters).
    const limit = view.capabilities.limit ?? Infinity;
    const over = Math.max(0, inst.input.value.length - limit);
    // The agent's program, by the host's id for it where the host gave one (T3 Code's `claudeAgent`), else Mozel's own:
    // its mark stands on the model chip and before each model and agent in its picker.
    const listedMark = this.host.deps.store.state.threads.find((one) => one.id === thread.id)?.runsOn?.agent ?? (thread.driver === 'acp' ? thread.presetId : thread.driver);
    // A host that runs several providers names the one whose models the chip holds (a T3 Code instance; a pick held for
    // the next message is already that one). Moved by another of the host's clients, the catalog is requested again.
    const shownProvider = view.catalog.provider ?? null;
    const agentMark = shownProvider?.mark ?? listedMark;
    if (shownProvider && !shownProvider.pending && shownProvider.instanceId !== listedMark && inst.providerAsked !== listedMark) {
      inst.providerAsked = listedMark;
      this.host.deps.threads.refresh(inst.threadId);
    }
    // The agent's own colour (its team's, as its figure wears it) tints its marks of work in the conversation; with no
    // team, the accent.
    {
      const state = this.host.deps.store.state;
      const task = state.tasks.find((one) => one.threadId === thread.id);
      const tone = task ? toneOf(state, task) : null;
      if (tone === null) inst.el.style.removeProperty('--cv-agent');
      else inst.el.style.setProperty('--cv-agent', `var(--team-${String(hueOfTone(tone))})`);
    }
    // The plan's limits, asked of the host at most once a minute (it reads them from the provider: T3 Code's `usageLimits`).
    if (Date.now() - inst.limitsAt > LIMITS_EVERY_MS) {
      inst.limitsAt = Date.now();
      void api
        .invoke('agent:limits', { threadId: inst.threadId })
        .then((limits) => {
          if (JSON.stringify(limits) === JSON.stringify(inst.limits)) return;
          inst.limits = limits;
          this.host.schedule(inst);
        })
        .catch(() => undefined);
    }
    const sig = JSON.stringify([inst.limits, agentMark, shownProvider, thread.model, thread.effort, thread.runningModel, thread.access, thread.plan, thread.context, busy, draft, words, this.host.stashes.length, request?.id ?? '', request?.kind ?? '', view.catalog.models.length, view.capabilities, thread.status, inst.editingQueued?.id ?? '', inst.fresh, over]);
    if (sig === inst.barSig) return;
    inst.barSig = sig;
    clear(inst.barEl);
    inst.limitEl.hidden = over === 0;
    inst.limitEl.textContent = over === 0 ? '' : `Prompt is ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${limit.toLocaleString('en-US')}-character limit. Shorten or split it before sending.`;
    const models = view.catalog.models;
    const model = models.find((entry) => entry.id === thread.model) ?? null;
    // With no model chosen, the model the agent reports it runs (one it picked itself) is named.
    const running = model === null && thread.runningModel !== null ? (models.find((entry) => entry.id === thread.runningModel && entry.id !== 'default') ?? null) : null;
    const efforts = (model ?? running ?? models.find((entry) => entry.id === 'default') ?? models[0])?.efforts ?? [];
    const tool = (glyph: IconName, title: string, run: () => void): HTMLButtonElement => h('button', { class: 'iconbtn sm cv-tool', type: 'button', title, on: { click: run } }, icon(glyph, 14));
    const pick = (name: string, title: string, label: string, glyph: IconName | null, open: (anchor: HTMLElement) => void): HTMLButtonElement => {
      const button = h('button', { class: `cv-pick ${name}`, type: 'button', title, attrs: { 'aria-haspopup': 'menu' } }, glyph ? icon(glyph, 12) : null, h('span', {}, label));
      button.addEventListener('click', () => open(button));
      return button;
    };
    const orca = hostOfConversation(thread.id)?.hostId === 'orca';
    const configure =(patch: { model?: string | null; effort?: string | null; access?: AgentAccess; plan?: boolean; mode?: string; instance?: string }): void => {
      // A pick that changes the chip's provider changes its models too: the catalog is reread after it.
      const moves = patch.instance !== undefined && patch.instance !== shownProvider?.instanceId;
      api.invoke('agent:configure', { threadId: inst.threadId, ...patch }).then(
        () => (moves ? this.host.deps.threads.refresh(inst.threadId) : undefined),
        (error: unknown) => this.host.deps.report(error),
      );
    };
    // A model of the chip's provider goes with that provider's name where the host has several (T3 Code).
    const own = shownProvider ? { instance: shownProvider.instanceId } : {};
    // A page's own conversation keeps to what a question about a page needs: its model, its context fill, and the
    // send/stop button.
    if (inst.page) put(inst.barEl, h('span', { class: 'spacer' }));
    else put(
      inst.barEl,
      // While the agent asks a question, any file can go with the answer (not to a host: it takes the words alone); else
      // pictures for the message.
      request?.kind === 'question'
        ? hostOfConversation(thread.id) !== null ? null : tool('plus', 'Attach files to your answer', () => void this.host.attachments.pickAnswerFiles(inst))
        : view.capabilities.images
          ? ((): HTMLButtonElement => {
              // A "+" menu: a picture from disk, another app's window, or a file for the agent to read.
              const add: HTMLButtonElement = tool('plus', 'Add a picture, a window or a file', () =>
                menu(inst, add, [
                  { label: 'A Picture…', says: 'From the disk; or paste or drop one in the field', run: () => this.host.attachments.pickImages(inst) },
                  { label: 'A Window…', says: 'Another app’s window, as it is now', run: () => void this.host.attachments.pickWindow(inst, add) },
                  { label: 'A File…', says: 'Named for the agent to read', run: () => this.host.completion.startCompletion(inst, '@') },
                ]),
              );
              add.classList.add('cv-add');
              return add;
            })()
          : null,
      tool('at', 'Name a file', () => this.host.completion.startCompletion(inst, '@')),
      tool('slash', 'A command', () => this.host.completion.startCompletion(inst, '/')),
      // Lends the agent a page to work in (a tab of its own, without the user's sign-ins). A T3 thread's agent drives it
      // through Mozel's bridge when the user turned the bridge on.
      this.lendButton(thread.id),
      // T3 Code's stash: its badge while anything is stashed; else, with text in the field, the button that stashes it.
      this.host.stashes.length > 0 ? this.host.send.stashBadge(inst) : words ? tool('archive', 'Stash', () => this.host.send.putAside(inst)) : null,
      // The conversation's other actions (also on hover and right-click).
      ((): HTMLButtonElement => {
        const more: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-tool cv-more-menu', type: 'button', title: 'More for this conversation', attrs: { 'aria-haspopup': 'menu', 'aria-label': 'More for this conversation' }, on: { click: () => this.host.menus.moreMenu(inst, more) } }, icon('more', 14));
        return more;
      })(),
      h('span', { class: 'spacer' }),
    );
    // One chip and one picker for the model and its effort, as in T3 Code's composer: the models first (or, for an agent
    // that names none, the other agents the conversation can be handed to), then the efforts of the model in use.
    {
      const effortWord = (effort: string): string => effort[0]!.toUpperCase() + effort.slice(1);
      const withEffort = efforts.length > 0 && !inst.page;
      // The effort's word after the model's name where one was chosen ("Claude Haiku 5.5 High"); the default shows nothing.
      const label = `${model?.name ?? thread.model ?? running?.name ?? 'Default model'}${withEffort && thread.effort ? ` ${effortWord(thread.effort)}` : ''}`;
      const chip = pick('model', withEffort ? 'The model and how hard it thinks, or another agent to hand the conversation to' : 'The model, or another agent to hand the conversation to', label, null, (anchor) =>
          // The host's other providers (T3 Code instances that are on and ready), or why the conversation cannot move, are
          // asked for when the menu opens.
          void api.invoke('agent:providers', { threadId: inst.threadId }).catch((): AgentProviderChoices => ({ offered: [], why: null })).then((providers) => menu(
            inst,
            anchor,
            [
              // (Orca takes a model by its name only: from one that was chosen there is no way back to its default.)
              ...(orca && thread.model !== null ? [] : [{ label: 'Default model', says: running ? `What the agent itself uses: ${running.name} now` : 'What the agent itself would use', checked: thread.model === null, mark: agentMark, run: () => configure({ model: null, ...own }) }]),
              ...models
                .filter((entry) => entry.id !== 'default')
                .map((entry) => ({
                  label: entry.name,
                  says: entry.says,
                  checked: thread.model === entry.id,
                  mark: agentMark,
                  run: () => configure({ model: entry.id, ...own }),
                })),
              // Another of the host's providers, under its name and mark: the conversation moves to it with the next message, and
              // the host hands it the history (T3 Code's handoff). Where the host does not allow the move, its reason, read-only.
              ...providers.offered.flatMap((provider) => [
                { label: provider.name, says: 'Your next message goes to it, with what was said here', rule: true, inert: true, mark: provider.mark, run: (): void => undefined },
                ...provider.models.map((entry) => ({ label: entry.name, says: entry.says, mark: provider.mark, run: () => configure({ model: entry.id, instance: provider.instanceId }) })),
              ]),
              ...(providers.why ? [{ label: 'Another provider', says: providers.why, rule: true, inert: true, run: (): void => undefined }] : []),
              // The effort, under a rule: the same picker (T3 Code's model menu holds its effort levels).
              ...(withEffort
                ? [
                    ...(orca && thread.effort !== null ? [] : [{ label: 'Default effort', says: 'How hard it thinks', rule: true, checked: thread.effort === null, run: () => configure({ effort: null }) }]),
                    ...efforts.map((effort, index) => ({ label: effortWord(effort), says: '', rule: index === 0 && orca && thread.effort !== null, checked: thread.effort === effort, run: () => configure({ effort }) })),
                  ]
                : []),
            ],
            // A model the list does not hold: once named here, it is used and offered from then on.
            {
              label: 'Another model',
              placeholder: 'Its name, as the agent knows it',
              run: (name) => void api.invoke('agent:configure', { threadId: inst.threadId, model: name }).then(() => this.host.deps.threads.refresh(inst.threadId), (error: unknown) => this.host.deps.report(error)),
            },
          )),
      );
      chip.prepend(providerMark(agentMark, 13));
      inst.barEl.append(chip);
    }
    // The permissions chip in T3 Code's words: Supervised, Auto-accept edits, Auto, Full access, with a lock; its picker
    // "Permissions". The four map one to one to T3 Code's four runtime modes.
    if (view.capabilities.access.length > 1 && !inst.page) {
      inst.barEl.append(
        pick(`access ${thread.access}`, `Permissions: ${PERMISSION_WORDS[thread.access].name}`, PERMISSION_WORDS[thread.access].name, 'lock', (anchor) =>
          menu(
            inst,
            anchor,
            AGENT_ACCESS.filter((entry) => view.capabilities.access.includes(entry.id)).map((entry) => ({ label: PERMISSION_WORDS[entry.id].name, says: PERMISSION_WORDS[entry.id].says, checked: thread.access === entry.id, run: () => configure({ access: entry.id }) })),
          ),
        ),
      );
    }
    // No Plan switch here: plan mode is chosen in the host.
    // The ring shows how much of the plan's weekly limit is used, with the number in the middle; a press shows every
    // limit and the context fill. Where the host reports no weekly limit, the ring shows the context.
    const weekly = inst.limits?.windows.find((window) => window.kind === 'weekly') ?? null;
    if (weekly) {
      const share = weekly.usedPercent / 100;
      const pct = Math.round(weekly.usedPercent);
      // 28 cells around a square, lit clockwise from the top middle, the number inside.
      const meter = h('span', { class: `cv-meter cv-meter-week${share >= 0.9 ? ' full' : ''}` }, ringMeter(share), h('span', { class: 'cv-meter-n' }, String(pct)));
      meter.style.setProperty('--share', String(share));
      const resets = weekly.resetsAt ? ` · resets ${new Date(weekly.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
      const says = `${pct}% of ${weekly.label} used${resets}`;
      const meterBtn: HTMLButtonElement = h('button', { class: 'cv-meter-btn wide', type: 'button', title: says, attrs: { 'aria-haspopup': 'menu', 'aria-label': says } }, meter);
      meterBtn.addEventListener('click', () => this.host.menus.limitsMenu(inst, meterBtn));
      inst.barEl.append(meterBtn);
    } else if (thread.context && thread.context.window > 0) {
      const share = Math.min(1, thread.context.used / thread.context.window);
      // A disc of 21 cells, filled from below.
      const meter = h('span', { class: `cv-meter${share > 0.8 ? ' full' : ''}` }, discMeter(share));
      meter.style.setProperty('--share', String(share));
      // Where its fill shows, it can be compacted: one press opens the one action for it.
      const says = `${Math.round(share * 100)}% of what the model can hold is in use (${fmtCount(thread.context.used)} of ${fmtCount(thread.context.window)} tokens)`;
      const meterBtn: HTMLButtonElement = h('button', { class: 'cv-meter-btn', type: 'button', title: says, attrs: { 'aria-haspopup': 'menu', 'aria-label': `${Math.round(share * 100)}% of the context in use` } }, meter);
      meterBtn.addEventListener('click', () => this.host.menus.compactMenu(inst, meterBtn));
      inst.barEl.append(meterBtn);
    } else if (thread.id.startsWith('orca-') && !inst.page) {
      // Orca reports the context when a turn ends: until then the ring's slot stays empty, so the chips and the send
      // button do not shift when it arrives.
      inst.barEl.append(h('span', { class: 'cv-meter-slot', attrs: { 'aria-hidden': 'true' } }));
    }
    // One button: it sends; while the agent works and nothing is written, it stops (also while an approval waits, like
    // T3 Code's Stop).
    const editing = inst.editingQueued !== null;
    const stops = busy && !draft && !editing;
    const asked = request !== undefined;
    const steerFirst = this.host.asks.steerFirst(inst);
    clear(inst.sendBtn);
    inst.sendBtn.append(icon(stops ? 'stop' : editing ? 'check' : 'arrowup', 14));
    // While it works the button does what Return does: the message is queued, or goes into the running turn where that
    // is the program's way (T3 Code); the button beside it does the other. While a queued message is edited: it saves it.
    inst.sendBtn.title = stops
      ? 'Stop'
      : editing
        ? 'Update queued message'
        : asked
          ? request.kind === 'question'
            ? request.questions.length > 1 && inst.qIndex < request.questions.length - 1
              ? 'Next question'
              : 'Submit answer'
            : 'Refuse, and say this instead'
          : busy
            ? steerFirst
              ? 'Send into this turn'
              : 'Send when this turn is done'
            : inst.fresh
              ? 'Send, and begin a fresh session'
              : 'Send';
    inst.sendBtn.setAttribute('aria-label', inst.sendBtn.title);
    inst.sendBtn.dataset['does'] = stops ? 'stop' : editing ? 'update' : 'send';
    inst.sendBtn.disabled = (!stops && !draft && !(asked && request.kind === 'question')) || over > 0;
    inst.steerBtn.hidden = !(busy && draft && !asked && !editing && view.capabilities.steer && thread.status === 'working' && !inst.fresh);
    inst.steerBtn.textContent = steerFirst ? 'Queue' : 'Send now';
    inst.steerBtn.title = steerFirst ? 'Send when this turn is done' : (view.capabilities.steerSays ?? 'Send into this turn: the agent takes it up at its next step');
    inst.barEl.append(inst.steerBtn, inst.sendBtn);
  }

  typed(inst: Instance): void {
    this.grow(inst);
    inst.recall = -1;
    inst.lastKeyAt = Date.now();
    if (inst.held.size > 0) this.host.asks.holdLater(inst);
    // The field's text is the shown question's own answer as it is typed: the options show unselected while there is text.
    if (inst.loaded && inst.qFor !== '') {
      const request = this.host.asks.asked(inst, inst.loaded.thread);
      const shown = request?.kind === 'question' ? this.host.asks.questionShown(inst, request) : null;
      if (shown) inst.qWords.set(shown.question.id, inst.input.value);
      inst.askSig = '';
      this.host.asks.drawAsk(inst, inst.loaded.thread);
    }
    this.host.keepDraft(inst);
    this.host.completion.complete(inst);
    if (inst.loaded) {
      this.drawBar(inst, inst.loaded);
      this.placeholder(inst, inst.loaded.thread);
    }
  }

  grow(inst: Instance): void {
    const input = inst.input;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, Math.max(120, Math.round(inst.el.clientHeight * 0.4)))}px`;
    this.drawMarks(inst);
  }

  /**
   * Highlights what the field understands: a known command at the start, a file named with @, code, a fenced block.
   * The text itself is the field's own (so typing, selecting and IME composition stay native); behind it lies the same
   * text, invisible, with highlights under the meaningful parts.
   */
  drawMarks(inst: Instance): void {
    const text = inst.input.value;
    const commands = [...OWN_COMMANDS, ...(inst.loaded?.view.catalog.commands ?? [])].map((entry) => entry.name);
    const marks = fieldMarks(
      text,
      commands,
      inst.marks.map((mark) => mark.n),
      inst.pulls.map((pull) => pull.number),
    );
    // Inline formatting (bold, italic, a link, a heading, strikethrough) is drawn here, under the field's letters (the
    // field's own text is transparent, its caret and selection are not), in ways that keep every letter where the field
    // puts it: a stroke, a line, a colour; italics widened to their upright width.
    const styles = fieldStyles(text, marks);
    // Markdown syntax is dimmed while the caret is outside what it marks (as in T3 Code), plain while it is inside.
    const focused = document.activeElement === inst.input;
    const [selFrom, selTo] = [inst.input.selectionStart, inst.input.selectionEnd];
    const awake = (style: FieldStyle): boolean => focused && style.around !== undefined && selFrom <= style.around.to && selTo >= style.around.from;
    const asleep = styles.filter((style) => style.kind === 'sign' && !awake(style));
    // The signature holds the text, not only its length: IME composition, conversion and typing over a selection change
    // letters without changing the length, and the layer would keep the old text.
    const sig = `${marks.map((mark) => `${mark.kind}${mark.from}-${mark.to}`).join(',')}|${styles.map((style) => `${style.kind}${style.from}-${style.to}`).join(',')}|${asleep.map((style) => style.from).join(',')}|${text}`;
    const el = inst.marksEl;
    if (sig !== inst.marksSig || marks.length > 0 || styles.length > 0) {
      inst.marksSig = sig;
      clear(el);
      /** The text between two offsets, each run wrapped in the styles that cover it. */
      const styled = (from: number, to: number): Array<Node | string> => {
        const cuts = new Set([from, to]);
        for (const style of styles) {
          if (style.from > from && style.from < to) cuts.add(style.from);
          if (style.to > from && style.to < to) cuts.add(style.to);
        }
        const points = [...cuts].sort((a, b) => a - b);
        const out: Array<Node | string> = [];
        for (let i = 0; i < points.length - 1; i += 1) {
          const a = points[i]!;
          const b = points[i + 1]!;
          const kinds = [...new Set(styles.filter((style) => style.from <= a && style.to >= b && (style.kind !== 'sign' || asleep.includes(style))).map((style) => style.kind))];
          if (kinds.length === 0) {
            out.push(text.slice(a, b));
            continue;
          }
          const span = h('span', { class: kinds.map((kind) => `cv-st-${kind}`).join(' ') }, text.slice(a, b));
          // A slanted letter is a little wider than an upright one (about 0.2 % in the field's font): the run is widened to
          // the upright width, so lines break where the field's do and the caret stays on its letter.
          if (kinds.includes('em')) span.style.letterSpacing = `${this.italicMakeUp(inst.input, text.slice(a, b))}px`;
          out.push(span);
        }
        return out;
      };
      let at = 0;
      for (const mark of marks) {
        if (mark.from > at) el.append(...styled(at, mark.from));
        el.append(h('mark', { class: mark.kind }, ...styled(mark.from, mark.to)));
        at = mark.to;
      }
      // An empty last line still has its height in the field, so it gets one here too.
      el.append(...styled(at, text.length), '\u200b');
    }
    // A scrollbar that takes room in the field takes it here too, or the lines would break elsewhere.
    el.style.paddingRight = `${inst.input.offsetWidth - inst.input.clientWidth}px`;
    el.scrollTop = inst.input.scrollTop;
  }

  /** The letter spacing that widens an italic run to its upright width (px per letter; 0 where they are equal). */
  private italicMakeUp(input: HTMLTextAreaElement, words: string): number {
    const letters = [...words].length;
    if (letters === 0) return 0;
    this.measure ??= document.createElement('canvas').getContext('2d');
    const ctx = this.measure;
    if (!ctx) return 0;
    const style = getComputedStyle(input);
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    const upright = ctx.measureText(words).width;
    ctx.font = `italic ${style.fontSize} ${style.fontFamily}`;
    const slanted = ctx.measureText(words).width;
    return (upright - slanted) / letters;
  }

  key(inst: Instance, event: KeyboardEvent): void {
    if (composingKey(event)) return;
    const completion = inst.completion;
    if (completion && completion.items.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        completion.index = (completion.index + (event.key === 'ArrowDown' ? 1 : completion.items.length - 1)) % completion.items.length;
        this.host.completion.drawCompletion(inst);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const item = completion.items[completion.index]!;
        // A command already written out in full is sent by Return, not completed again.
        const written = inst.input.value.slice(completion.from, inst.input.selectionStart ?? inst.input.value.length);
        if (!(event.key === 'Enter' && completion.kind === 'command' && written === item.value.trim())) {
          event.preventDefault();
          this.host.completion.accept(inst, item);
          return;
        }
        this.host.completion.endCompletion(inst);
      }
    }
    if (event.key === 'Escape' && completion) {
      event.preventDefault();
      event.stopPropagation();
      this.host.completion.endCompletion(inst);
      return;
    }
    if (event.key === 'Escape' && inst.editingQueued) {
      event.preventDefault();
      event.stopPropagation();
      this.host.dock.cancelQueuedEdit(inst);
      return;
    }
    // A paste open beside the field: Escape closes it, and focus stays in the field.
    const peeking = event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey ? inst.picsEl.querySelector<HTMLButtonElement>('.cv-peek-words[aria-expanded="true"]') : null;
    if (peeking) {
      event.preventDefault();
      event.stopPropagation();
      peeking.click();
      return;
    }
    if (this.composerKey(inst, event)) return;
    // A file named by choosing it is one unit: Backspace deletes the whole name.
    if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey && inst.input.selectionStart === inst.input.selectionEnd) {
      const end = inst.input.selectionStart ?? 0;
      const before = inst.input.value.slice(0, end);
      const name = /(?:^|[\s(])(@[^\s@`]+) ?$/.exec(before)?.[1];
      if (name && inst.named.has(name)) {
        event.preventDefault();
        const from = before.lastIndexOf(name);
        inst.input.setRangeText('', from, end, 'end');
        this.typed(inst);
        return;
      }
    }
    // Markdown as one writes it: a list continues, an item nests, a fenced block opens and keeps its lines.
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const input = inst.input;
      const edit = markdownKey(input.value, input.selectionStart, input.selectionEnd, event.key, event.shiftKey);
      if (edit) {
        event.preventDefault();
        input.setSelectionRange(edit.from, edit.to);
        // Inserted as typing would be: the field's own undo keeps it, and input events fire.
        if (!document.execCommand('insertText', false, edit.insert)) input.setRangeText(edit.insert, edit.from, edit.to, 'end');
        input.setSelectionRange(edit.selectFrom, edit.selectTo);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && this.host.sendKey === 'command-return') {
      // ⌘Return sends (after the running turn); a plain Return is a new line, as in a document.
      if (!event.metaKey && !event.ctrlKey) return;
      event.preventDefault();
      void this.host.send.submit(inst, false);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      // Return queues the message, and with ⌘ (or ⌃) it goes into the running turn; where the program does the opposite
      // (T3 Code: Return steers), ⌘ queues it.
      void this.host.send.submit(inst, (event.metaKey || event.ctrlKey) !== this.host.asks.steerFirst(inst));
      return;
    }
    // At the top of an empty field, or of a recalled message: earlier messages, one by one. Not while a question has the
    // field: its text is the answer.
    const input = inst.input;
    const asking = inst.loaded ? this.host.asks.asked(inst, inst.loaded.thread)?.kind === 'question' : false;
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.metaKey && !event.altKey && !asking && (input.value === '' || inst.recall !== -1)) {
      const mine = (inst.loaded?.thread.entries ?? []).filter((entry): entry is UserEntry => entry.kind === 'user' && !entry.origin).map((entry) => entry.text);
      // Then messages from the other conversations, newest nearest (asked of main once per walk).
      const sent = [...(inst.recallOthers ?? []).filter((text) => !mine.includes(text)), ...mine];
      if (inst.recall === -1 && event.key === 'ArrowUp') {
        inst.recallOthers = null;
        void api
          .invoke('agent:sent')
          .then((all) => {
            // The walk moved on meanwhile: its position is kept by counting from the end.
            const before = sent.length;
            inst.recallOthers = [...all].reverse();
            const after = [...inst.recallOthers.filter((text) => !mine.includes(text)), ...mine].length;
            if (inst.recall !== -1) inst.recall += after - before;
          })
          .catch(() => undefined);
      }
      if (sent.length === 0) return;
      if (event.key === 'ArrowUp' && input.selectionStart === 0) {
        if (inst.recall === -1) inst.recallDraft = input.value;
        const next = inst.recall === -1 ? sent.length - 1 : Math.max(0, inst.recall - 1);
        event.preventDefault();
        input.value = sent[next] ?? '';
        this.grow(inst);
        inst.recall = next;
        input.setSelectionRange(0, 0);
      } else if (event.key === 'ArrowDown' && inst.recall !== -1 && input.selectionEnd === input.value.length) {
        event.preventDefault();
        const next = inst.recall + 1;
        input.value = next >= sent.length ? inst.recallDraft : (sent[next] ?? '');
        this.grow(inst);
        inst.recall = next >= sent.length ? -1 : next;
      }
      if (inst.loaded) this.drawBar(inst, inst.loaded);
    }
  }

  pressSend(inst: Instance): void {
    if (inst.sendBtn.dataset['does'] === 'stop') api.invoke('agent:interrupt', { threadId: inst.threadId }).catch((error: unknown) => this.host.deps.report(error));
    else void this.host.send.submit(inst, this.host.asks.steerFirst(inst));
  }

  /**
   * T3 Code's composer shortcuts in the field (none is shown: the window shows no keys): ⌘S stashes the text and
   * restores it, ⇧⌘M, ⇧⌘E and ⇧⌘A open the model, effort and permission pickers,
   * ⇧⌘Return sends the first queued message now, ⌥↑ at the start of the field edits the last queued message.
   */
  private composerKey(inst: Instance, event: KeyboardEvent): boolean {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && !event.shiftKey && !event.altKey && key === 's') {
      event.preventDefault();
      this.host.send.putAside(inst);
      return true;
    }
    if (mod && event.shiftKey && !event.altKey && ['m', 'e', 'a'].includes(key)) {
      // (One chip has the model and its effort.)
      const pick = inst.barEl.querySelector<HTMLButtonElement>(key === 'a' ? '.cv-pick.access' : '.cv-pick.model');
      if (!pick) return false;
      event.preventDefault();
      pick.click();
      return true;
    }
    if (mod && event.shiftKey && !event.altKey && event.key === 'Enter') {
      const first = inst.loaded?.thread.queue[0];
      if (!first) return false;
      event.preventDefault();
      api.invoke('agent:queue-send', { threadId: inst.threadId, id: first.id }).catch((error: unknown) => this.host.deps.report(error));
      return true;
    }
    if (event.altKey && !mod && !event.shiftKey && event.key === 'ArrowUp' && inst.input.selectionStart === 0 && inst.input.selectionEnd === 0) {
      const last = inst.loaded?.thread.queue.at(-1);
      if (!last) return false;
      event.preventDefault();
      this.host.dock.editQueued(inst, last.id);
      return true;
    }
    return false;
  }

  /** A key pressed while no field has focus: a digit picks the shown question's option (1 to 9), a printable key goes into the field. */
  keyAnywhere(inst: Instance, event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || composingKey(event)) return;
    const target = event.target as HTMLElement | null;
    if (!target || target === inst.input) return;
    if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"], .xterm')) return;
    const thread = inst.loaded?.thread;
    const request = thread ? this.host.asks.asked(inst, thread) : undefined;
    if (request?.kind === 'question' && /^[1-9]$/.test(event.key)) {
      const shown = this.host.asks.questionShown(inst, request);
      const option = shown?.question.options[Number(event.key) - 1];
      if (!shown || !option) return;
      event.preventDefault();
      this.host.asks.chooseOption(inst, shown.question, option.label);
      return;
    }
    // A request's button got the keyboard when the request came: a letter there is the user writing, whose next space
    // would press it.
    const on = target.closest<HTMLElement>('button, a, [tabindex]:not(.cv-scroll)');
    if (on && !(inst.askEl.contains(on) && event.key !== ' ')) return;
    if (event.key.length !== 1 || inst.input.disabled) return;
    inst.input.focus({ preventScroll: true });
    // Inserted where the field's own typing would put it, so its undo keeps it.
    event.preventDefault();
    const at = inst.input.value.length;
    inst.input.setSelectionRange(at, at);
    if (!document.execCommand('insertText', false, event.key)) inst.input.setRangeText(event.key, at, at, 'end');
    this.typed(inst);
  }
}
