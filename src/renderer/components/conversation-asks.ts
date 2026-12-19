// What the agent asks of the user in a conversation: a permission, a plan or a question stands under the call it waits
// on (above the field when there is none), and a strip above the field brings it back while it is out of sight. A
// request that comes while the user types is held until typing stops, so a Return meant for the message does not
// answer it.

import { AGENT_ACCESS, countDiff, type AgentAccess, type AgentQuestion, type AgentRequest, type AgentThread, diffOfTexts, type PermissionChoice } from '../../shared/agent.ts';
import { botOfChat, botWriteOf, botWriteWords } from '../../shared/orca-bots.ts';
import { botFace, facesOf } from './orca-bots.ts';
import { allowLabel, stopAllowed, type ApprovalReach, type ReachStop } from '../../shared/approval-reach.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import { keyboardDriven, keyboardElsewhere } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import type { Instance } from './conversation-instance.ts';
import { mark, diffView, put, proposalHead, within } from './conversation-kit.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/**
 * A request that arrives within this many ms of a keystroke, while the field has focus, is held out of sight until
 * typing stops, so a Return meant for the message does not answer it (T3 Code's typing guard).
 */
const HOLD_MS = 1500;

function askTitle(request: Extract<AgentRequest, { kind: 'permission' }>): string {
  switch (request.tool) {
    case 'edit':
      return `Change ${request.title}?`;
    case 'command':
      return 'Run this?';
    case 'read':
      return `Read ${request.title}?`;
    case 'fetch':
      return `Fetch from ${request.title}?`;
    case 'web':
      return 'Search the web for this?';
    default:
      // Mozel's own requests: a file uploaded to a page in a lent tab, or code run in such a page.
      return request.name === 'Upload' ? `Upload ${request.title}?` : request.name === 'JavaScript' ? `${request.title}?` : `Use ${request.name}?`;
  }
}

/** Draws the request in front and takes its answer. */
export class ConversationAsks {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /**
   * The request the composer answers now. A request that arrives within HOLD_MS of a keystroke in the focused field is
   * held (T3 Code's typing guard: a Return already on its way must not answer it) until the keys rest, focus leaves or
   * a message is sent. A released request is never held again. Idempotent, so every draw may call it.
   */
  asked(inst: Instance, thread: AgentThread): AgentRequest | undefined {
    const now = Date.now();
    for (const request of thread.requests) {
      if (inst.guarded.has(request.id)) continue;
      inst.guarded.add(request.id);
      if (document.activeElement === inst.input && now - inst.lastKeyAt < HOLD_MS && inst.input.value !== '') {
        inst.held.add(request.id);
        this.holdLater(inst);
      }
    }
    if (inst.guarded.size > 64) for (const id of inst.guarded) if (!thread.requests.some((request) => request.id === id)) inst.guarded.delete(id);
    // Requests that block the agent first; a host's card, which blocks nothing, after.
    const open = thread.requests.filter((request) => !inst.held.has(request.id));
    return open.find((request) => request.kind !== 'proposal') ?? open[0];
  }

  /** Requests the composer answers, without held ones. "1 of N" counts these. */
  private shownRequests(inst: Instance, thread: AgentThread): AgentRequest[] {
    return thread.requests.filter((request) => !inst.held.has(request.id));
  }

  holdLater(inst: Instance): void {
    window.clearTimeout(inst.holdTimer);
    inst.holdTimer = window.setTimeout(() => this.release(inst), Math.max(50, HOLD_MS - (Date.now() - inst.lastKeyAt) + 20));
  }

  release(inst: Instance): void {
    window.clearTimeout(inst.holdTimer);
    inst.holdTimer = 0;
    if (inst.held.size === 0) return;
    inst.held.clear();
    inst.askSig = '';
    inst.barSig = '';
    this.host.schedule(inst);
  }

  /** Whether Return steers a running run (T3 Code's default) or queues after it. */
  steerFirst(inst: Instance): boolean {
    return inst.loaded?.view.capabilities.followUp === 'steer';
  }

  /**
   * A request stands in the turn when its call is drawn there, else above the field. While the in-turn card is out of
   * sight, a strip above the field scrolls to it. The strip has no Allow, so nothing is allowed unseen.
   */
  placeAsk(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const inTurn = inst.askEl.parentElement?.classList.contains('cv-turn') === true;
    if (!inTurn && inst.askEl.nextElementSibling !== inst.askStripEl) inst.askStripEl.before(inst.askEl);
    inst.askEl.classList.toggle('in-turn', inTurn);
    if (!inst.askObserver) {
      inst.askObserver = new IntersectionObserver(
        (seen) => {
          const last = seen.at(-1);
          if (!last) return;
          inst.askInView = last.isIntersecting;
          if (inst.loaded) this.drawAskStrip(inst, inst.loaded.thread);
        },
        { root: inst.scrollEl, threshold: 0.25 },
      );
      inst.askObserver.observe(inst.askEl);
    }
    if (!request) inst.askInView = true;
    this.drawAskStrip(inst, thread);
  }

  private drawAskStrip(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const shown = this.shownRequests(inst, thread).length;
    const wanted = request !== undefined && inst.askEl.classList.contains('in-turn') && !inst.askInView;
    // Name a command by its first line: "Run this?" says nothing when the command cannot be seen.
    const command = request?.kind === 'permission' && request.tool === 'command' ? (request.detail.split('\n')[0] ?? '').trim() : '';
    const stripBot = request?.kind === 'permission' ? botOfChat(this.host.deps.store.state.orcaBots, inst.threadId) : null;
    const stripWrite = stripBot && request?.kind === 'permission' ? botWriteOf(request) : null;
    const title = !request ? '' : stripBot && stripWrite ? botWriteWords(stripBot.bot.name, stripWrite.file) : command !== '' ? `Run ${command.length > 80 ? `${command.slice(0, 79)}…` : command}?` : request.kind === 'permission' ? askTitle(request) : request.kind === 'question' ? (request.questions.length === 1 ? (request.questions[0]?.question ?? 'A question') : 'A few questions') : request.kind === 'secret' ? `Asks for ${request.label}` : request.kind === 'link' ? `Asks to link ${request.target}` : request.kind === 'feedback' ? 'A report for the T3 team' : request.kind === 'proposal' ? proposalHead(request.proposal) : 'A plan to approve';
    const sig = wanted ? `${request.id}|${title}|${shown}` : '';
    if (inst.askStripEl.dataset['sig'] === sig) return;
    inst.askStripEl.dataset['sig'] = sig;
    clear(inst.askStripEl);
    inst.askStripEl.hidden = !wanted;
    if (!wanted) return;
    const more = shown > 1 ? h('span', { class: 'cv-ask-more' }, `1 of ${shown}`) : null;
    put(
      inst.askStripEl,
      mark('waits'),
      h('span', { class: 'cv-ask-strip-title' }, title),
      more,
      h(
        'button',
        {
          class: 'btn sm',
          type: 'button',
          title: 'Bring the request into view, where it stands in the conversation',
          on: {
            click: () => {
              inst.following = false;
              inst.askEl.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'instant' : 'smooth' });
              inst.askEl.querySelector<HTMLButtonElement>('.cv-ask-actions .btn, .cv-option')?.focus({ preventScroll: true });
            },
          },
        },
        request.kind === 'permission' ? 'Open approval' : request.kind === 'question' ? 'Open question' : request.kind === 'plan' ? 'Open plan' : request.kind === 'proposal' ? 'Open card' : 'Open request',
      ),
    );
  }

  /**
   * Allow once, one button per wider scope that may be chosen, and Deny. A locked request has Allow alone and says why.
   */
  private reachRow(reach: ApprovalReach, allow: (stop: ReachStop) => void, deny: () => void): HTMLElement[] {
    const locked = reach.locked !== undefined;
    const stops = reach.stops.filter((stop, i) => (i === 0 || (!locked && !stop.off)) && stopAllowed(reach, stop.id));
    const buttons = stops.map((stop, i) =>
      h(
        'button',
        {
          class: `btn sm${i === 0 ? ' primary' : ''}`,
          type: 'button',
          title: stop.says ? `${stop.label}: ${stop.says}` : stop.label,
          dataset: i === 0 ? { choice: 'allow', reach: stop.id } : { choice: 'allow-reach', reach: stop.id },
          on: { click: () => allow(stop.id) },
        },
        // The host's own word for the scope.
        i === 0 ? allowLabel(stop.id) : `Allow · ${stop.label.charAt(0).toLowerCase()}${stop.label.slice(1)}`,
      ),
    );
    if (buttons.length === 0) buttons.push(h('button', { class: 'btn sm primary', type: 'button', dataset: { choice: 'allow', reach: 'once' }, on: { click: () => allow('once') } }, allowLabel('once')));
    const denyBtn = h('button', { class: 'btn sm ghost', type: 'button', dataset: { choice: 'deny' }, on: { click: deny } }, 'Deny');
    const note = locked ? h('p', { class: 'cv-reach-locked' }, icon('lock', 11), h('span', {}, `${reach.locked} · asked every time`)) : null;
    const row = h('div', { class: 'cv-ask-actions cv-reach-acts' }, ...buttons, h('span', { class: 'spacer' }), denyBtn);
    return note ? [note, row] : [row];
  }

  drawAsk(inst: Instance, thread: AgentThread): void {
    const request = this.asked(inst, thread);
    const shown = this.shownRequests(inst, thread).length;
    // A question takes the field for its answers; the draft is kept until it is answered.
    if (request?.kind === 'question' && inst.qFor !== request.id) {
      inst.qFor = request.id;
      inst.qIndex = 0;
      inst.qWords.clear();
      inst.qOther.clear();
      inst.chosen.clear();
      inst.qDraft = inst.input.value;
      inst.input.value = '';
      this.host.field.grow(inst);
    } else if (request?.kind !== 'question' && inst.qFor !== '') {
      inst.qFor = '';
      inst.qWords.clear();
      inst.qOther.clear();
      inst.input.disabled = false;
      if (inst.input.value === '' && inst.qDraft !== '') {
        inst.input.value = inst.qDraft;
        this.host.field.grow(inst);
      }
      inst.qDraft = '';
    }
    const words = request?.kind === 'question' ? inst.input.value.trim() !== '' : false;
    const chosen = request?.kind === 'question' ? JSON.stringify([...(inst.chosen.entries() as IterableIterator<[string, Set<string>]>)].map(([id, set]) => [id, [...set]])) : '';
    // A host card that is no longer current: wipe what was typed into it and drop it.
    if (inst.hostCard && inst.hostCard.id !== request?.id) {
      inst.hostCard.wipe();
      inst.hostCard = null;
    }
    const sig = JSON.stringify([request, shown, chosen, inst.planAccess, thread.access, inst.planDocFor, inst.qIndex, words, [...inst.qWords.entries()]]);
    if (sig === inst.askSig) return;
    const had = inst.askSig !== '' && !inst.askEl.hidden;
    inst.askSig = sig;
    clear(inst.askEl);
    inst.askEl.hidden = !request;
    inst.askEl.className = `cv-ask${request ? ` ${request.kind}` : ''}`;
    if (!request) {
      inst.chosen.clear();
      inst.planAccess = null;
      return;
    }
    const answer = (payload: { choice?: 'allow' | 'allow-session' | 'deny'; reach?: ReachStop; option?: string; answers?: Array<{ question: string; labels: string[] }>; access?: AgentAccess }): void => {
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, ...payload }).catch((error: unknown) => this.host.deps.report(error));
    };
    const more = shown > 1 ? h('span', { class: 'cv-ask-more' }, `1 of ${shown}`) : null;
    const ofBot = request.kind === 'permission' ? botOfChat(this.host.deps.store.state.orcaBots, inst.threadId) : null;
    const botWrite = ofBot && request.kind === 'permission' ? botWriteOf(request) : null;
    if (request.kind === 'permission' && ofBot && botWrite) {
      // An Orca bot writing its purpose or memory: shown as plain text (a change as its lines), not the call's JSON.
      const said = botWrite.text.trim();
      const patch = botWrite.removed !== '' || botWrite.added !== '' ? diffOfTexts(botWrite.removed, botWrite.added) : '';
      put(
        inst.askEl,
        h('div', { class: 'cv-ask-head cv-bot-write', dataset: { file: botWrite.file } }, botFace(ofBot.bot, facesOf(this.host.deps.store.state.orcaBots.bots), 16), h('strong', {}, botWriteWords(ofBot.bot.name, botWrite.file)), more),
        said !== '' ? h('div', { class: 'cv-bot-write-text', attrs: { role: 'document', 'aria-label': botWrite.file === 'soul' ? 'What it would write in SOUL.md' : 'What it would write in MEMORY.md' } }, said) : null,
        patch !== '' ? diffView(patch, 'cv-diff cv-ask-diff') : null,
        ...(request.reach
          ? this.withMore(inst, this.reachRow(request.reach, (reach) => answer({ choice: 'allow', reach }), () => answer({ choice: 'deny' })), request.choices.filter((choice) => choice.option === 'cancel').map((choice) => ({ label: choice.label, says: '', run: () => answer({ choice: choice.id, option: choice.option! }) })))
          : [this.choiceRow(inst, request.choices, (choice) => answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) }))]),
      );
    } else if (request.kind === 'permission') {
      put(
        inst.askEl,
        h(
          'div',
          { class: 'cv-ask-head' },
          mark('waits'),
          h('strong', {}, askTitle(request)),
          request.diff !== ''
            ? ((): HTMLElement => {
                const n = countDiff(request.diff);
                return h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${n.added}`), h('span', { class: 'del' }, `−${n.removed}`));
              })()
            : null,
          more,
        ),
        // The agent's own reason, marked as its words.
        request.reason ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.detail !== '' && request.tool !== 'edit' ? h('pre', { class: 'cv-ask-detail' }, request.detail) : null,
        request.tool === 'edit' && request.detail !== '' ? h('p', { class: 'cv-ask-where' }, h('bdi', {}, shortenPath(within(request.detail, thread.cwd), this.host.deps.store.state.info?.homeDir))) : null,
        request.diff !== '' ? diffView(request.diff, 'cv-diff cv-ask-diff') : null,
        // T3 Code's notes: what an answer does beyond the call, why it asks under full access, and that the provider can no
        // longer take an answer (presses are disabled then).
        ...request.choices.filter((choice) => choice.warning).map((choice) => h('p', { class: 'cv-hc-note cv-ask-warning' }, icon('alert', 11), h('span', {}, `${choice.label}: ${choice.warning}`))),
        request.why ? h('details', { class: 'cv-ask-whyasked' }, h('summary', {}, 'Why am I being asked this?'), h('p', { class: 'cv-hc-note' }, request.why)) : null,
        request.stale ? h('p', { class: 'cv-hc-note cv-ask-stale', attrs: { role: 'status' } }, request.stale) : null,
        // With scopes (Claude Code, Codex), Allow is named after the chosen scope. ACP option words are plain buttons.
        ...(request.reach
          ? this.withMore(
              inst,
              this.reachRow(request.reach, (reach) => answer({ choice: 'allow', reach }), () => answer({ choice: 'deny' })),
              // T3 Code's Cancel (cancels the call, does not refuse it) stays under More.
              request.choices.filter((choice) => choice.option === 'cancel').map((choice) => ({ label: choice.label, says: '', run: () => answer({ choice: choice.id, option: choice.option! }) })),
            )
          : [
              this.choiceRow(inst, request.choices, (choice) => {
                // A sign-in page the agent asks for opens in a tab with the press.
                if (request.page && choice.id !== 'deny') this.host.deps.openLink(request.page);
                answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) });
              }),
            ]),
      );
    } else if (request.kind === 'question') {
      this.drawQuestion(inst, request, more);
    } else if (request.kind === 'secret' || request.kind === 'link' || request.kind === 'feedback' || request.kind === 'proposal') {
      // Keep the same card across redraws so typed text stays.
      if (inst.hostCard?.id !== request.id) inst.hostCard = this.host.cards.hostCard(inst, request);
      inst.askEl.append(inst.hostCard.el);
      if (more) inst.hostCard.el.querySelector('.cv-ask-head')?.append(more);
    } else if (request.choices && request.choices.length > 0) {
      // A plan with the agent's own ways to proceed (ACP). The first that builds comes first; the one that keeps planning
      // stands apart.
      const text = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.host.answers.fillSaid(inst, text, request.plan, false);
      const first = request.choices.find((choice) => choice.id !== 'deny');
      const button = (choice: PermissionChoice): HTMLElement =>
        h('button', { class: `btn sm${choice === first ? ' primary' : choice.id === 'deny' ? ' ghost' : ''}`, type: 'button', dataset: { choice: choice.id }, on: { click: () => answer({ choice: choice.id, ...(choice.option ? { option: choice.option } : {}) }) } }, choice.label);
      inst.askEl.append(
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', {}, 'Build this plan?'), more),
        text,
        h('div', { class: 'cv-ask-actions cv-plan-ways' }, ...request.choices.filter((choice) => choice.id !== 'deny').map(button), h('span', { class: 'spacer' }), ...request.choices.filter((choice) => choice.id === 'deny').map(button)),
      );
    } else {
      // A plan: choose the access it is built under. Full access only where the conversation already has it.
      const leaves = (inst.loaded?.view.capabilities.access ?? ['supervised']).filter((access) => access !== 'full' || thread.access === 'full');
      const access = inst.planAccess ?? (leaves.includes(thread.access) ? thread.access : 'supervised');
      const text = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.host.answers.fillSaid(inst, text, request.plan, false);
      inst.askEl.append(
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', {}, 'Build this plan?'), more),
        text,
        h(
          'div',
          { class: 'cv-ask-actions' },
          // If opened as a document and edited, the saved document is built.
          inst.planDocFor === request.id
            ? h('button', { class: 'btn sm primary cv-plan-edited', type: 'button', title: 'Builds the plan as its document is saved; the agent is told it supersedes its own', on: { click: () => void api.invoke('agent:plan-build', { threadId: inst.threadId, requestId: request.id, access }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Build the Edited Plan')
            : null,
          h('button', { class: `btn sm${inst.planDocFor === request.id ? '' : ' primary'}`, type: 'button', dataset: { choice: 'allow' }, on: { click: () => answer({ choice: 'allow', access }) } }, inst.planDocFor === request.id ? 'Build the Agent’s' : 'Build it'),
          h(
            'div',
            { class: 'segmented cv-plan-access', attrs: { role: 'radiogroup', 'aria-label': 'What the agent may do while it builds' } },
            ...AGENT_ACCESS.filter((entry) => leaves.includes(entry.id)).map((entry) =>
              h(
                'button',
                {
                  class: `seg${entry.id === access ? ' on' : ''}`,
                  type: 'button',
                  title: entry.says,
                  attrs: { role: 'radio', 'aria-checked': String(entry.id === access) },
                  on: {
                    click: () => {
                      inst.planAccess = entry.id;
                      this.host.schedule(inst);
                    },
                  },
                },
                entry.name,
              ),
            ),
          ),
          h('span', { class: 'spacer' }),
          h(
            'button',
            {
              class: 'btn sm ghost cv-plan-doc',
              type: 'button',
              title: 'The plan as a document of the conversation’s own, opened in the app your Mac has for Markdown, to change before it is built',
              on: {
                click: () =>
                  void api
                    .invoke('agent:plan-doc', { threadId: inst.threadId, requestId: request.id })
                    .then(() => {
                      inst.planDocFor = request.id;
                      inst.askSig = '';
                      this.host.schedule(inst);
                    })
                    .catch((error: unknown) => this.host.deps.report(error)),
              },
            },
            icon('pencil', 12),
            h('span', {}, 'Edit as a Document'),
          ),
          h('button', { class: 'btn sm ghost', type: 'button', dataset: { choice: 'deny' }, on: { click: () => answer({ choice: 'deny' }) } }, 'Keep planning'),
        ),
      );
    }
    // A stale request's presses are disabled. A new request focuses its first button unless the user is writing.
    if (request.kind === 'permission' && request.stale) for (const button of inst.askEl.querySelectorAll<HTMLButtonElement>('.cv-ask-actions button')) button.disabled = true;
    if (!had && inst.itemId === this.host.focusId && inst.input.value.trim() === '' && !keyboardElsewhere('.cv')) inst.askEl.querySelector<HTMLElement>('.cv-hc-input, button.primary:not(:disabled), .cv-option')?.focus({ preventScroll: true });
  }

  /** The scope rows, with a More button at the right where there are answers beyond Allow and Deny. */
  private withMore(inst: Instance, rows: HTMLElement[], rest: Array<{ label: string; says: string; run: () => void }>): HTMLElement[] {
    const actions = rows.find((one) => one.classList.contains('cv-reach-acts'));
    if (rest.length === 0 || !actions) return rows;
    const moreBtn: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-ask-more-menu', type: 'button', title: 'More answers', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => menu(inst, moreBtn, rest) } }, icon('more', 14));
    actions.append(moreBtn);
    return rows;
  }

  /**
   * A request's answers in the agent's own words: Allow and Deny as buttons, any others (T3 Code's Cancel, Always allow
   * this session) under More. An ACP agent's answers are all buttons.
   */
  private choiceRow(inst: Instance, choices: PermissionChoice[], answer: (choice: PermissionChoice) => void): HTMLElement {
    const button = (choice: PermissionChoice): HTMLElement => h('button', { class: `btn sm${choice.id === 'allow' ? ' primary' : choice.id === 'deny' ? ' ghost' : ''}`, type: 'button', dataset: { choice: choice.id }, on: { click: () => answer(choice) } }, choice.label);
    const t3Style = choices.some((choice) => choice.option === 'cancel' || choice.option === 'acceptForSession');
    if (!t3Style || choices.length <= 2) return h('div', { class: 'cv-ask-actions' }, ...choices.map(button));
    const allow = choices.find((choice) => choice.id === 'allow');
    const deny = choices.find((choice) => choice.id === 'deny' && choice.option !== 'cancel') ?? choices.find((choice) => choice.id === 'deny');
    const rest = choices.filter((choice) => choice !== allow && choice !== deny);
    const moreBtn: HTMLButtonElement = h('button', { class: 'iconbtn sm cv-ask-more-menu', type: 'button', title: 'More answers', attrs: { 'aria-haspopup': 'menu' }, on: { click: () => menu(inst, moreBtn, rest.map((choice) => ({ label: choice.label, says: '', run: () => answer(choice) }))) } }, icon('more', 14));
    return h('div', { class: 'cv-ask-actions' }, ...(allow ? [button(allow)] : []), ...(deny ? [button(deny)] : []), h('span', { class: 'spacer' }), rest.length > 0 ? moreBtn : null);
  }

  // ----- a question, as T3 Code asks it ----------------------------------------------------------

  questionShown(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>): { question: AgentQuestion; index: number } | null {
    const index = Math.min(inst.qIndex, request.questions.length - 1);
    const question = request.questions[index];
    return question ? { question, index } : null;
  }

  /** A question's answer so far: the text typed for it (it wins), else the chosen options; null when nothing. */
  private resolved(inst: Instance, question: AgentQuestion): string[] | null {
    const words = (inst.qWords.get(question.id) ?? '').trim() || (inst.qOther.get(question.id) ?? '').trim();
    if (words !== '' && question.custom !== false) return [words];
    const set = inst.chosen.get(question.id);
    if (set && set.size > 0) return [...set];
    // A question T3 lets be left unanswered (`required: false`, no options): the empty answer is one.
    if (question.optional && question.options.length === 0) return [''];
    return null;
  }

  /**
   * One question at a time, as T3 Code's panel asks them: a header with "n/N", the options (a digit picks one while no
   * field has focus), a free-text answer that wins over the options, Previous and Next, Submit on the last. All answers
   * are sent together. Dismiss appears where T3 Code allows the request to go unanswered.
   */
  private drawQuestion(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, more: HTMLElement | null): void {
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    const { question, index } = shown;
    const n = request.questions.length;
    // The agent's proposed answer (T3's `initialAnswer`) is put once into the Other row, or into the field when the
    // question has no options.
    if (question.initial !== undefined && question.options.length > 0 && !inst.qOther.has(question.id)) inst.qOther.set(question.id, question.initial);
    if (question.initial !== undefined && question.options.length === 0 && !inst.qWords.has(question.id) && inst.input.value === '') {
      inst.input.value = question.initial;
      inst.qWords.set(question.id, question.initial);
      this.host.field.grow(inst);
    }
    const other = inst.qOther.get(question.id) ?? '';
    const words = (inst.input.value.trim() !== '' || other.trim() !== '') && question.custom !== false;
    const set = words ? new Set<string>() : (inst.chosen.get(question.id) ?? new Set<string>());
    const otherHadKeys = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('cv-other-input') && inst.askEl.contains(document.activeElement);
    // This question takes no free-text answer: the field says so and is disabled.
    inst.input.disabled = question.custom === false;
    if (inst.input.disabled && document.activeElement === inst.input) inst.askEl.focus({ preventScroll: true });
    put(
      inst.askEl,
      h(
        'div',
        { class: 'cv-ask-head' },
        mark('waits'),
        h('strong', {}, question.header || question.question || 'A question'),
        n > 1 ? h('span', { class: 'cv-ask-more', attrs: { 'aria-label': `Question ${index + 1} of ${n}` } }, `${index + 1}/${n}`) : null,
        more,
      ),
      question.header && question.question && question.question !== question.header ? h('p', { class: 'cv-ask-q' }, question.question) : null,
      question.options.length > 0
        ? h(
            'div',
            { class: 'cv-ask-options', attrs: { role: 'group', 'aria-label': question.question } },
            ...question.options.map((option, at) =>
              h(
                'button',
                {
                  class: `cv-option${set.has(option.label) ? ' on' : ''}`,
                  type: 'button',
                  title: option.description,
                  dataset: { n: String(at + 1) },
                  attrs: { 'aria-pressed': String(set.has(option.label)) },
                  on: { click: () => this.chooseOption(inst, question, option.label) },
                },
                // T3 Code's radio circle (a checkbox for multiple choice). The number at the right is a list numeral, not a shortcut
                // key: the window shows no keys.
                h('span', { class: `cv-option-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }),
                h('span', { class: 'cv-option-words' }, h('span', { class: 'cv-option-label' }, option.label), option.description && option.description !== option.label ? h('span', { class: 'cv-option-says' }, option.description) : null, option.preview ? h('span', { class: 'cv-option-preview' }, option.preview) : null),
                at < 9 ? h('span', { class: 'cv-option-n', attrs: { 'aria-hidden': 'true' } }, String(at + 1)) : null,
              ),
            ),
            // Other: a free-text answer among the options, as in T3 Code's panel. The field below takes one too.
            question.custom !== false ? this.otherRow(inst, request, question, other) : null,
          )
        : null,
    );
    if (otherHadKeys) {
      const again = inst.askEl.querySelector<HTMLInputElement>('.cv-other-input');
      if (again) {
        again.focus({ preventScroll: true });
        again.setSelectionRange(again.value.length, again.value.length);
      }
    }
    const last = index === n - 1;
    const complete = request.questions.every((one) => this.resolved(inst, one) !== null);
    const can = this.resolved(inst, question) !== null;
    put(
      inst.askEl,
      h(
        'div',
        { class: 'cv-ask-actions cv-ask-steps' },
        index > 0 ? h('button', { class: 'btn sm ghost cv-q-prev', type: 'button', on: { click: () => this.stepQuestion(inst, request, -1) } }, 'Previous') : null,
        h('span', { class: 'spacer' }),
        request.dismissible ? h('button', { class: 'btn sm ghost cv-q-dismiss', type: 'button', title: 'Put the questions away unanswered', on: { click: () => void api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny' }).catch((error: unknown) => this.host.deps.report(error)) } }, 'Dismiss') : null,
        h('button', { class: 'btn sm primary cv-q-next', type: 'button', disabled: last ? !complete : !can, on: { click: () => this.advanceQuestion(inst) } }, last ? 'Submit' : 'Next'),
      ),
    );
  }

  /**
   * A question's Other row: a text box read as the answer as soon as it holds any text (the options show unselected
   * then). Typing redraws nothing (focus stays in it); Return advances, like Next.
   */
  private otherRow(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, question: AgentQuestion, value: string): HTMLElement {
    const input = h('input', { class: 'cv-other-input', type: 'text', attrs: { placeholder: 'Other…', 'aria-label': 'Your own answer', autocomplete: 'off', spellcheck: 'true' } });
    input.value = value;
    const row = h('label', { class: `cv-other${value.trim() !== '' ? ' on' : ''}` }, h('span', { class: `cv-option-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }), input);
    input.addEventListener('input', () => {
      inst.qOther.set(question.id, input.value);
      const has = input.value.trim() !== '';
      row.classList.toggle('on', has);
      for (const option of inst.askEl.querySelectorAll<HTMLElement>('.cv-option')) {
        const chosen = !has && (inst.chosen.get(question.id)?.has(option.querySelector('.cv-option-label')?.textContent ?? '') ?? false);
        option.classList.toggle('on', chosen);
        option.setAttribute('aria-pressed', String(chosen));
      }
      const next = inst.askEl.querySelector<HTMLButtonElement>('.cv-q-next');
      const shown = this.questionShown(inst, request);
      if (next && shown) next.disabled = shown.index === request.questions.length - 1 ? !request.questions.every((one) => this.resolved(inst, one) !== null) : this.resolved(inst, question) === null;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        this.advanceQuestion(inst);
      }
    });
    return row;
  }

  /**
   * An option pressed: a single choice is selected, one of several toggles. Text typed in the field for this question
   * is moved aside.
   */
  chooseOption(inst: Instance, question: AgentQuestion, label: string): void {
    const typed = inst.input.value;
    if (typed.trim() !== '') {
      // As in T3 Code: the text is appended to the draft the question hides, and the user is told.
      inst.qDraft = inst.qDraft.trim() === '' ? typed : `${inst.qDraft.replace(/\s+$/, '')}\n\n${typed}`;
      inst.input.value = '';
      inst.qWords.delete(question.id);
      this.host.field.grow(inst);
      this.host.deps.report('Your typed text was set aside: it will be back in the field once the question is answered');
    }
    inst.qOther.delete(question.id);
    const set = inst.chosen.get(question.id) ?? new Set<string>();
    const next = new Set(question.multi ? set : []);
    if (question.multi && set.has(label)) next.delete(label);
    else next.add(label);
    inst.chosen.set(question.id, next);
    inst.askSig = '';
    // Nothing advances by itself: the user presses Next or Submit.
    this.host.schedule(inst);
  }

  /** Stores the field's text as this question's answer; shows the next (or previous) question with its own text. */
  private stepQuestion(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>, by: 1 | -1): void {
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    inst.qWords.set(shown.question.id, inst.input.value);
    const next = Math.max(0, Math.min(request.questions.length - 1, shown.index + by));
    inst.qIndex = next;
    inst.input.value = inst.qWords.get(request.questions[next]!.id) ?? '';
    inst.input.disabled = false;
    this.host.field.grow(inst);
    inst.askSig = '';
    this.host.schedule(inst);
    if (!keyboardElsewhere('.cv') && request.questions[next]!.custom !== false) inst.input.focus({ preventScroll: true });
  }

  /** Return, or Next / Submit: on to the next question once this one is answered; on the last, all answers are sent. */
  advanceQuestion(inst: Instance): void {
    const thread = inst.loaded?.thread;
    const request = thread ? this.asked(inst, thread) : undefined;
    if (!request || request.kind !== 'question') return;
    const shown = this.questionShown(inst, request);
    if (!shown) return;
    inst.qWords.set(shown.question.id, inst.input.value);
    if (shown.index < request.questions.length - 1) {
      if (this.resolved(inst, shown.question) === null) return;
      return this.stepQuestion(inst, request, 1);
    }
    if (!request.questions.every((one) => this.resolved(inst, one) !== null)) return;
    void this.answerQuestions(inst, request);
  }

  /** Sends all answers: the text typed for a question, else its options; with the pictures and files picked for it. */
  private async answerQuestions(inst: Instance, request: Extract<AgentRequest, { kind: 'question' }>): Promise<void> {
    const images = inst.images.map(({ mediaType, data }) => ({ mediaType, data }));
    try {
      await api.invoke('agent:answer', {
        threadId: inst.threadId,
        requestId: request.id,
        answers: request.questions.map((question) => ({ question: question.id, labels: this.resolved(inst, question) ?? [''] })),
        ...(images.length > 0 ? { pictures: images } : {}),
        ...(inst.answerFiles.length > 0 ? { files: inst.answerFiles.map((file) => file.path) } : {}),
      });
    } catch (error) {
      this.host.deps.report(error);
      return;
    }
    inst.answerFiles = [];
    inst.images = [];
    inst.input.value = '';
    inst.input.disabled = false;
    this.host.attachments.drawPics(inst);
    this.host.completion.endCompletion(inst);
    this.host.field.typed(inst);
  }
}
