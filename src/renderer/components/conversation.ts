// A conversation with an agent, drawn by Mozel. The agent runs behind a driver in the main process; this is the
// page's half: the transcript, the requests and the field.
//
// - The user's words stand on a slip in the chrome's colour, the agent's are ink on the paper. A slip marks where a
//   turn begins.
// - The work between two messages is one line: a mark per call and a sentence. Marks match the sidebar's: a ring is
//   at work, a full dot waits for the user, a square is a change to review, a small dot is done, a bar did not happen.
// - A request stands under its call. A strip above the field brings it back when it is out of sight.
//
// Nothing an agent writes becomes markup: text goes through the Markdown renderer (which builds nodes), an image in
// it is a link, and a file it names opens in the system's app for it.
//
// `ConversationHost` keeps one instance a tab and composes the parts, each a module of its own that reaches the others
// through it: the transcript (conversation-transcript.ts) and the agent's words in it (conversation-answers.ts), the
// requests (conversation-asks.ts, conversation-cards.ts), the lines above the field (conversation-dock.ts), the field
// and its bar (conversation-field.ts), sending and the stash (conversation-send.ts), what goes beside a message
// (conversation-attachments.ts), completion (conversation-completion.ts), menus (conversation-menus.ts) and dictation
// (conversation-dictation.ts). What they share of a conversation is its `Instance` (conversation-instance.ts).

import type { AgentDriverId, BehindProcess, SecretAsk, AgentUsage, AgentThread, ToolEntry } from '../../shared/agent.ts';
import type { AgentItem, ScheduleView } from '../../shared/ipc.ts';
import type { Workflow } from '../../shared/workflow.ts';
import type { StashEntry } from '../../shared/stash.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { seaGround } from '../lib/sea-ground.ts';
import { AgentChip, StartField, sendButton } from './start-field.ts';
import type { AiChoice } from '../../shared/mozel-ai.ts';
import { keyboardElsewhere } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import { CLIPS_MAX, clipsOf, withClips, type ContextClip } from '../../shared/context-clip.ts';
import { ScrollKeeper } from '../lib/scroll-keep.ts';
import { type ConversationDeps, type PendingImage, type Sending, type Instance, nextSendingId } from './conversation-instance.ts';
import { IMAGE_TYPES, IMAGES_MAX } from './conversation-kit.ts';
import { ConversationTranscript } from './conversation-transcript.ts';
import { ConversationAnswers } from './conversation-answers.ts';
import { ConversationAsks } from './conversation-asks.ts';
import { ConversationCards } from './conversation-cards.ts';
import { ConversationDock } from './conversation-dock.ts';
import { ConversationField } from './conversation-field.ts';
import { ConversationSend } from './conversation-send.ts';
import { ConversationAttachments } from './conversation-attachments.ts';
import { ConversationCompletion } from './conversation-completion.ts';
import { ConversationMenus } from './conversation-menus.ts';
import { ConversationDictation } from './conversation-dictation.ts';

/** The most matches Find marks: a word that occurs ten thousand times is not marked one by one. */
const FIND_MAX = 2000;

/** The quick chats' agent being written to Settings: a chat sent right after a choice waits for it. */
let quickSaving: Promise<unknown> = Promise.resolve();

export class ConversationHost {
  readonly instances = new Map<string, Instance>();
  usage: AgentUsage[] = [];
  /** The composer's stash: one list for every conversation, newest first. */
  stashes: StashEntry[] = [];
  /** Each conversation's recorded turns and how many steps each has. */
  readonly films = new Map<string, Record<string, number>>();
  schedules: ScheduleView[] = [];
  workflows: Workflow[] = [];
  readonly deps: ConversationDeps;
  focusId: string | null = null;
  sendKey: 'return' | 'command-return' = 'return';
  dictates = false;
  /** Pages' own conversations by item, with their page's title; drawn compact. */
  pages = new Map<string, { title: string; board?: boolean }>();
  /**
   * New quick chats being begun, by tab: the first message's words. They show as the user's bubble until the host's
   * own entry replaces them.
   */
  private starting = new Map<string, string>();
  /** What was typed into such a chat's field while it began; the conversation it becomes keeps it in its field. */
  private startingTyped = new Map<string, string>();

  /** The parts of the conversation, each with what it draws and the behaviours it owns; they reach each other through this host. */
  readonly transcript = new ConversationTranscript(this);
  readonly answers = new ConversationAnswers(this);
  readonly asks = new ConversationAsks(this);
  readonly cards = new ConversationCards(this);
  readonly dock = new ConversationDock(this);
  readonly field = new ConversationField(this);
  readonly send = new ConversationSend(this);
  readonly attachments = new ConversationAttachments(this);
  readonly completion = new ConversationCompletion(this);
  readonly menus = new ConversationMenus(this);
  readonly dictation = new ConversationDictation(this);

  constructor(deps: ConversationDeps) {
    void api.invoke('stash:list').then((list) => this.send.stashesAre(list), () => undefined);
    this.deps = deps;
    deps.store.subscribe(() => {
      for (const inst of this.instances.values()) {
        this.dock.drawLent(inst);
        if (JSON.stringify(this.attachments.checkOf(inst)) !== inst.checkShown) this.attachments.drawPics(inst);
      }
    });
  }

  setDictation(on: boolean): void {
    if (on === this.dictates) return;
    this.dictates = on;
    for (const inst of this.instances.values()) {
      if (!on) this.dictation.letGo(inst);
      inst.barSig = '';
      if (inst.loaded) this.field.drawBar(inst, inst.loaded);
    }
  }

  /** A menu-bar command for the conversation in front. Returns false when there was nothing to act on. */
  keyCommand(itemId: string, what: 'allow' | 'deny' | 'turn-back' | 'turn-on' | 'model'): boolean {
    const inst = this.instances.get(itemId);
    const thread = inst?.loaded?.thread;
    if (!inst || !thread) return false;
    if (what === 'allow' || what === 'deny') {
      const request = thread.requests.find((one) => one.kind !== 'proposal');
      if (request?.kind !== 'permission') return false;
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: what }).catch((error: unknown) => this.deps.report(error));
      return true;
    }
    if (what === 'model') {
      const button = inst.el.querySelector<HTMLButtonElement>('.cv-pick.model');
      if (!button) return false;
      button.click();
      return true;
    }
    // Positions come from offsetTop up to the scroller, so a glide or a loading picture does not move them. The current
    // turn is the one 12 px below the top.
    const MARGIN = 12;
    const top = inst.scrollEl.scrollTop + MARGIN;
    const places = [...inst.colEl.querySelectorAll<HTMLElement>('.cv-turn')].map((turn) => {
      let y = 0;
      for (let at: HTMLElement | null = turn; at && at !== inst.scrollEl && at !== inst.el; at = at.offsetParent as HTMLElement | null) y += at.offsetTop;
      return y;
    });
    const target = what === 'turn-back' ? [...places].reverse().find((y) => y < top - 4) : places.find((y) => y > top + 4);
    if (target === undefined) return false;
    inst.scrollEl.scrollTo({ top: Math.max(0, target - MARGIN), behavior: 'instant' });
    return true;
  }

  dictateIn(itemId: string): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (!this.dictates) return this.deps.report('No program is named for dictation: Settings › Agents, “Dictation”');
    void this.dictation.dictate(inst);
  }

  setSendKey(key: 'return' | 'command-return'): void {
    this.sendKey = key;
  }

  /** Where the home's field stood when a task was started from it, and when (see `glideFrom`). */
  private glide: { from: DOMRect; at: number } | null = null;

  /**
   * A task was started from the home by a press: its conversation's field glides from the home field's place to its
   * own. Not under Reduce Motion; forgotten after 6 s.
   */
  glideFrom(from: DOMRect): void {
    this.glide = prefersReducedMotion() ? null : { from, at: Date.now() };
  }

  /** Conversations that belong to pages, with the pages' titles; set before `sync`. They are drawn compact. */
  setPages(pages: Map<string, { title: string; board?: boolean }>): void {
    this.pages = pages;
    for (const inst of this.instances.values()) {
      const title = pages.get(inst.itemId)?.title;
      if (!inst.page || title === undefined || title === inst.pageTitle || !inst.loaded) continue;
      this.transcript.drawEmpty(inst, inst.loaded);
    }
  }

  sync(items: AgentItem[], placements: Map<string, HTMLElement>, focusId: string | null): void {
    const ids = new Set(items.map((item) => item.id));
    for (const [itemId, inst] of this.instances) if (!ids.has(itemId) || items.find((item) => item.id === itemId)?.threadId !== inst.threadId) this.dispose(inst);
    const fresh = new Set<string>();
    for (const item of items)
      if (!this.instances.has(item.id)) {
        this.create(item);
        fresh.add(item.id);
      }
    const taking = focusId !== this.focusId;
    this.focusId = focusId;
    for (const [itemId, inst] of this.instances) {
      const target = placements.get(itemId) ?? this.deps.parking;
      if (inst.mountedIn !== target) {
        // Not read here: the pane may already be laid out for what replaces it, or removed (a position read then is 0).
        // The keeper recorded the place as the reader scrolled.
        target.appendChild(inst.el);
        inst.mountedIn = target;
        if (target !== this.deps.parking) this.putBack(inst);
        // Text put into the field while it was parked was measured at no height: measure again.
        if (target !== this.deps.parking && inst.input.value !== '') requestAnimationFrame(() => this.field.grow(inst));
        if (target !== this.deps.parking && fresh.has(itemId) && itemId === focusId) this.glideIn(inst);
      }
    }
    // The field takes the keyboard when its tab comes to the front or nothing has focus, never while focus is elsewhere
    // in the chrome or already in the conversation.
    const nowhere = document.activeElement === null || document.activeElement === document.body;
    if (focusId && (taking || nowhere) && !keyboardElsewhere('.cv')) {
      requestAnimationFrame(() => {
        const inst = this.instances.get(focusId);
        if (inst && !inst.el.contains(document.activeElement) && !keyboardElsewhere('.cv')) inst.input.focus({ preventScroll: true });
      });
    }
  }

  /** The new conversation's field glides from the home's field once the home is gone (it covers the stage until then). */
  private glideIn(inst: Instance): void {
    const glide = this.glide;
    this.glide = null;
    if (!glide || Date.now() - glide.at > 6_000) return;
    let frames = 0;
    const go = (): void => {
      const home = document.querySelector<HTMLElement>('.task-new');
      if (home && home.offsetParent !== null && frames++ < 60) return void requestAnimationFrame(go);
      const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
      if (!composer || inst.mountedIn === this.deps.parking) return;
      const to = composer.getBoundingClientRect();
      const dx = glide.from.left - to.left;
      const dy = glide.from.top - to.top;
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      composer.animate([{ transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    };
    requestAnimationFrame(go);
  }

  shown(): string[] {
    return [...this.instances.values()].filter((inst) => inst.mountedIn !== null && inst.mountedIn !== this.deps.parking).map((inst) => inst.threadId);
  }

  insert(itemId: string, text: string, focus = true): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const input = inst.input;
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const lead = before !== '' && !before.endsWith('\n') ? '\n' : '';
    input.setRangeText(`${lead}${text}`, at, input.selectionEnd ?? at, 'end');
    this.field.typed(inst);
    // From a page's menu the keyboard stays with the page.
    if (focus) input.focus({ preventScroll: true });
  }

  focus(itemId: string): void {
    this.instances.get(itemId)?.input.focus({ preventScroll: true });
  }

  itemOf(threadId: string): string | null {
    for (const inst of this.instances.values()) if (inst.threadId === threadId) return inst.itemId;
    return null;
  }

  /** An element marked on a page: its chip stands beside the field, and its number is written at the caret. */
  mark(itemId: string, mark: { n: number; name: string; words: string }): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const had = inst.marks.find((one) => one.n === mark.n);
    if (had) {
      // Sent again after a change on the page: update its text in place; nothing goes into the field.
      had.name = mark.name;
      had.words = mark.words;
      this.attachments.drawPics(inst);
      if (inst.designing === mark.n) this.attachments.markDesign(inst);
      return;
    }
    inst.marks.push(mark);
    this.field.writeIn(inst, `[${mark.n}] `);
    this.attachments.drawPics(inst);
    if (inst.loaded) this.field.drawBar(inst, inst.loaded);
  }

  secretAsksAre(itemId: string, asks: SecretAsk[]): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    const sig = JSON.stringify(asks.map((ask) => ask.id));
    if (sig === inst.secretSig) return;
    inst.secretSig = sig;
    // Existing cards keep what was typed into them: only new cards are made, and gone ones removed.
    const kept = new Map([...inst.secretEl.querySelectorAll<HTMLElement>('.cv-secret')].map((card) => [card.dataset['id'] ?? '', card]));
    for (const [id, card] of kept) if (!asks.some((ask) => ask.id === id)) card.remove();
    for (const ask of asks) if (!kept.has(ask.id)) inst.secretEl.append(this.dock.secretCard(inst, ask));
    inst.secretEl.hidden = asks.length === 0;
  }

  usageIs(list: AgentUsage[]): void {
    this.usage = list;
    for (const inst of this.instances.values()) {
      if (inst.loaded) this.field.drawBar(inst, inst.loaded);
      const card = inst.menu?.el;
      if (card?.classList.contains('cv-usage-card')) this.menus.fillUsageCard(inst, card, card.dataset['driver'] as AgentDriverId);
    }
  }

  schedulesAre(list: ScheduleView[]): void {
    this.schedules = list;
    for (const inst of this.instances.values()) this.dock.drawBeats(inst);
  }

  workflowsAre(list: Workflow[]): void {
    this.workflows = list;
    for (const inst of this.instances.values()) this.dock.drawFlows(inst);
  }

  filmsAre(threadId: string, turnId: string, steps: number): void {
    const counts = this.films.get(threadId) ?? {};
    counts[turnId] = steps;
    this.films.set(threadId, counts);
    for (const inst of this.instances.values()) if (inst.threadId === threadId) this.draw(inst);
  }

  behindIs(itemId: string, processes: BehindProcess[]): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    inst.behind = processes;
    this.dock.drawBehind(inst);
  }

  unmark(itemId: string, n: number): void {
    const inst = this.instances.get(itemId);
    if (!inst || !inst.marks.some((had) => had.n === n)) return;
    inst.marks = inst.marks.filter((had) => had.n !== n);
    if (inst.designing === n) {
      inst.designing = null;
      inst.designLook = null;
      this.attachments.fillDesign(inst);
    }
    const token = `[${n}]`;
    const at = inst.input.value.indexOf(token);
    if (at !== -1) {
      const caret = inst.input.selectionStart ?? inst.input.value.length;
      const end = at + token.length + (inst.input.value[at + token.length] === ' ' ? 1 : 0);
      inst.input.setRangeText('', at, end, 'preserve');
      if (caret >= end) inst.input.setSelectionRange(caret - (end - at), caret - (end - at));
      this.field.typed(inst);
    }
    this.attachments.drawPics(inst);
    if (inst.loaded) this.field.drawBar(inst, inst.loaded);
  }

  /** A picture from a page's menu to go with the next message. */
  attachTo(itemId: string, mediaType: PendingImage['mediaType'], data: string): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (inst.loaded && !inst.loaded.view.capabilities.images) return this.deps.report(inst.loaded.view.capabilities.noImages ?? 'This agent does not take pictures');
    if (inst.images.length >= IMAGES_MAX) return this.deps.report(`${IMAGES_MAX} pictures at most go with a message`);
    inst.images.push({ mediaType, data, url: `data:${mediaType};base64,${data}` });
    this.attachments.drawPics(inst);
    if (inst.loaded) this.field.drawBar(inst, inst.loaded);
  }

  /** What a page, board, terminal or window hands this conversation: one chip beside the field, never raw text. Duplicates are kept once. */
  clipTo(itemId: string, one: ContextClip): void {
    const inst = this.instances.get(itemId);
    if (!inst) return;
    if (inst.clips.some((had) => had.kind === one.kind && had.text === one.text)) return;
    if (inst.clips.length >= CLIPS_MAX) return this.deps.report(`At most ${CLIPS_MAX} pieces go beside a message`);
    inst.clips.push(one);
    this.attachments.drawPics(inst);
    this.keepDraft(inst);
    if (inst.loaded) this.field.drawBar(inst, inst.loaded);
  }

  /** Saves the field's text and its chips (as blocks, read back by `clipsOf`) as the conversation's draft. */
  keepDraft(inst: Instance): void {
    window.clearTimeout(inst.draftTimer);
    inst.draftTimer = window.setTimeout(() => api.invoke('agent:draft', { threadId: inst.threadId, text: withClips(inst.input.value, inst.clips) }).catch(() => undefined), 400);
  }

  // ----- an instance -----

  private create(item: AgentItem): void {
    const input = h('textarea', { class: 'cv-input', spellcheck: false, attrs: { rows: '1', 'aria-label': 'Message to the agent' } });
    const sendBtn = h('button', { class: 'cv-send', type: 'button' });
    const steerBtn = h('button', { class: 'cv-steer', type: 'button', title: 'Send into this turn: the agent takes it up at its next step' }, 'Send now');
    const page = this.pages.has(item.id);
    const inst: Instance = {
      itemId: item.id,
      threadId: item.threadId,
      presetId: item.presetId,
      page,
      pageTitle: '',
      el: h('div', { class: page ? 'cv cv-page-chat' : 'cv', dataset: { item: item.id } }),
      mountedIn: null,
      keeper: null,
      settling: false,
      stop: () => undefined,
      loaded: null,
      frame: 0,
      scrollEl: h('div', { class: 'cv-scroll', tabIndex: -1 }),
      colEl: h('div', { class: 'cv-col' }),
      emptyEl: h('div', { class: 'cv-empty' }),
      jumpBtn: h('button', { class: 'cv-jump', type: 'button', title: 'To the end', hidden: true }, icon('down', 14)),
      turns: new Map(),
      foldedWork: new Set(),
      openTurns: new Set(),
      openTools: new Set(),
      openThoughts: new Set(),
      openPastes: new Set(),
      pasteScrolls: new Map(),
      following: true,
      askEl: h('div', { class: 'cv-ask', hidden: true, attrs: { role: 'region', 'aria-label': 'The agent asks', 'aria-live': 'polite' } }),
      askStripEl: h('div', { class: 'cv-ask-strip', hidden: true }),
      askInView: true,
      askObserver: null,
      askSig: '',
      chosen: new Map(),
      planAccess: null,
      todosEl: h('div', { class: 'cv-todos', hidden: true }),
      queueEl: h('div', { class: 'cv-queue', hidden: true }),
      pictures: new Map(),
      frames: new Map(),
      goalEl: h('div', { class: 'cv-goal', hidden: true, attrs: { role: 'status' } }),
      goalSig: '',
      lentEl: h('div', { class: 'cv-lents', hidden: true, attrs: { role: 'group', 'aria-label': 'Tabs lent to the agent' } }),
      lentSig: '',
      flowEl: h('div', { class: 'cv-flows', hidden: true, attrs: { role: 'group', 'aria-label': 'Workflows' } }),
      flowSig: '',
      flowOpen: new Set(),
      residentEl: h('div', { class: 'cv-residents', hidden: true, attrs: { role: 'group', 'aria-label': 'A resident' } }),
      residentSig: '',
      residentEditing: false,
      secretEl: h('div', { class: 'cv-secrets', hidden: true, attrs: { role: 'region', 'aria-label': 'The agent asks for a secret', 'aria-live': 'polite' } }),
      secretSig: '',
      hostCard: null,
      beatEl: h('div', { class: 'cv-beats', hidden: true, attrs: { role: 'group', 'aria-label': 'Comes again' } }),
      beatSig: '',
      behindEl: h('div', { class: 'cv-behind', hidden: true, attrs: { role: 'group', 'aria-label': 'Left running' } }),
      helpersEl: h('div', { class: 'cv-helpers', hidden: true, attrs: { role: 'group', 'aria-label': 'Helpers at work' } }),
      helpersSig: '',
      behind: [],
      behindSig: '',
      behindOpen: new Set(),
      behindTails: new Map(),
      behindTimer: 0,
      behindReading: false,
      queueSig: '',
      input,
      picsEl: h('div', { class: 'cv-pics', hidden: true }),
      designEl: h('div', { class: 'cv-design-host', hidden: true }),
      answerFiles: [],
      barEl: h('div', { class: 'cv-bar' }),
      barSig: '',
      usageEl: h('div', { class: 'cv-usage-line', hidden: true }),
      limits: null,
      limitsAt: 0,
      sendBtn,
      steerBtn,
      laterBtn: h('button', { class: 'cv-later', type: 'button', hidden: true }),
      limitTimer: 0,
      completeEl: h('div', { class: 'cv-complete', hidden: true, attrs: { role: 'listbox' } }),
      completion: null,
      find: null,
      saysEl: h('div', { class: 'cv-says', attrs: { role: 'status', 'aria-live': 'polite' } }),
      said: null,
      completionAsked: 0,
      images: [],
      pastes: [],
      pasteOpen: null,
      pasteScroll: 0,
      clips: [],
      clipOpen: null,
      clipScroll: 0,
      quotes: [],
      checkSeen: '',
      checkShown: '',
      files: [],
      marks: [],
      designing: null,
      designLook: null,
      designMore: false,
      filmTurn: null,
      changesOpen: null,
      pulls: [],
      voice: null,
      voiceWriting: false,
      voiceTime: null,
      suggestEl: h('div', { class: 'cv-suggest', hidden: true }),
      marksEl: h('div', { class: 'cv-grounds', attrs: { 'aria-hidden': 'true' } }),
      marksSig: '',
      named: new Set(),
      draftTimer: 0,
      recall: -1,
      recallDraft: '',
      recallOthers: null,
      held: new Set(),
      guarded: new Set(),
      lastKeyAt: 0,
      holdTimer: 0,
      qFor: '',
      qIndex: 0,
      qWords: new Map(),
      qOther: new Map(),
      qDraft: '',
      editingQueued: null,
      fresh: false,
      sending: [],
      sendingTimer: 0,
      begun: null,
      draftSend: null,
      freshEl: h('div', { class: 'cv-fresh', hidden: true, attrs: { role: 'status' } }),
      limitEl: h('p', { class: 'cv-limit', hidden: true, attrs: { role: 'alert' } }),
      asides: [],
      planDocFor: null,
      menu: null,
      catalogAsked: false,
      resize: null,
    };
    inst.scrollEl.append(h('div', { class: 'cv-page' }, inst.emptyEl, inst.colEl));
    const fieldBox = h('div', { class: 'cv-field' }, inst.marksEl, input, inst.suggestEl);
    const composer = h('div', { class: 'cv-composer' }, inst.picsEl, inst.designEl, fieldBox, inst.limitEl, inst.barEl);
    this.menus.usageHover(inst);
    // A press on the field's box itself (its padding, the guess drawn over the field) focuses the field with the caret
    // at the end; a press on anything inside it belongs to that thing.
    composer.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || (event.target !== composer && event.target !== fieldBox && !inst.suggestEl.contains(event.target as Node))) return;
      if (event.target instanceof Element && event.target.closest('button, a, input, select')) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    });
    const dock = h('div', { class: 'cv-dock' }, h('div', { class: 'cv-dock-col' }, inst.residentEl, inst.todosEl, inst.goalEl, inst.flowEl, inst.beatEl, inst.lentEl, inst.helpersEl, inst.behindEl, inst.queueEl, inst.freshEl, inst.secretEl, inst.askEl, inst.askStripEl, inst.completeEl, composer, inst.usageEl));
    // A printable key pressed outside any field, button or menu lands in the field; a digit while a question waits
    // picks its option (1 to 9).
    inst.el.addEventListener('keydown', (event) => this.field.keyAnywhere(inst, event));
    dock.prepend(inst.jumpBtn);
    inst.el.append(inst.scrollEl, dock, inst.saysEl);
    this.instances.set(item.id, inst);
    // A quick chat not begun yet: an empty page with the field. Its first message begins the conversation in this same
    // tab. No thread is requested for it.
    const draft = item.threadId.startsWith('draft-');
    if (draft) this.drawDraft(inst, composer);
    // Until the host's own entry arrives, the words of a chat being begun show as the user's bubble, both in the draft
    // and in the conversation it became.
    const words = this.starting.get(item.id);
    if (draft && words !== undefined) this.showBegun(inst, words);
    if (!draft && words !== undefined) {
      this.starting.delete(item.id);
      const one: Sending = { id: nextSendingId(), words, clips: [], pictures: 0, queued: false, count: 1, acked: Date.now(), el: null, first: true };
      inst.sending.push(one);
      inst.colEl.append((one.el = this.send.sendingBubble(one)));
      inst.emptyEl.hidden = true;
      inst.following = true;
      const typed = this.startingTyped.get(item.id);
      this.startingTyped.delete(item.id);
      if (typed) {
        input.value = typed;
        requestAnimationFrame(() => this.field.grow(inst));
      }
    }
    if (!draft) void api.invoke('recording:counts', { threadId: item.threadId }).then(
      (counts) => {
        this.films.set(item.threadId, { ...counts, ...(this.films.get(item.threadId) ?? {}) });
        if (this.instances.get(item.id) === inst && Object.keys(counts).length > 0) this.draw(inst);
      },
      () => undefined,
    );
    if (!draft) this.readAsides(inst);

    inst.keeper = new ScrollKeeper(inst.scrollEl, { items: '.cv-turn', key: 'data-turn', atEnd: () => inst.following, followEnd: true });
    inst.scrollEl.addEventListener('scroll', () => {
      const el = inst.scrollEl;
      // A scroll while parked, hidden or being restored comes from the move, not the reader.
      if (inst.settling || inst.mountedIn === null || inst.mountedIn === this.deps.parking || !inst.keeper?.laidOut()) return;
      inst.following = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      inst.jumpBtn.hidden = inst.following;
    });
    inst.jumpBtn.addEventListener('click', () => {
      inst.following = true;
      this.toEnd(inst);
    });
    // The pane's width or the dock's height changed: keep the end in sight.
    inst.resize = new ResizeObserver(() => {
      if (inst.following && inst.mountedIn !== this.deps.parking) this.toEnd(inst);
      // The field's text reflows at its new width, so its height is recomputed a frame later, outside this layout pass.
      if (inst.input.style.height !== '' && inst.mountedIn !== this.deps.parking) requestAnimationFrame(() => this.field.grow(inst));
    });
    inst.resize.observe(inst.scrollEl);
    inst.resize.observe(inst.colEl);
    input.addEventListener('input', () => this.field.typed(inst));
    input.addEventListener('scroll', () => {
      inst.marksEl.scrollTop = input.scrollTop;
    });
    input.addEventListener('keydown', (event) => this.field.key(inst, event));
    input.addEventListener('paste', (event) => this.attachments.pasted(inst, event));
    // Markdown syntax marks light up or dim with the caret and focus.
    for (const name of ['keyup', 'mouseup', 'focus', 'blur', 'select'] as const) input.addEventListener(name, () => this.field.drawMarks(inst));
    // A request held by the typing guard is shown once the field loses focus.
    input.addEventListener('blur', () => this.asks.release(inst));
    // The system draws an IME composition: meanwhile the field draws its own text.
    const field = input.parentElement;
    input.addEventListener('compositionstart', () => field?.classList.add('composing'));
    input.addEventListener('compositionend', () => {
      field?.classList.remove('composing');
      this.field.drawMarks(inst);
    });
    sendBtn.addEventListener('click', () => this.field.pressSend(inst));
    // The button does what Return does not: where Return queues, it sends into the running turn; where Return steers, it queues.
    steerBtn.addEventListener('click', () => void this.send.submit(inst, !this.asks.steerFirst(inst)));
    inst.laterBtn.addEventListener('click', () => {
      const until = inst.loaded?.thread.limit?.until ?? null;
      if (until !== null) void this.send.submit(inst, false, until);
    });
    // Pictures dropped on the conversation go with the next message. A drag from another app with no readable data
    // (a macOS file promise, such as a screenshot's thumbnail) is accepted, and main fetches its picture after the drop.
    // A drag of text keeps the field's default.
    const fromOutside = (data: DataTransfer | null): boolean => {
      const types = [...(data?.types ?? [])];
      return types.length === 0 || types.includes('Files') || [...(data?.items ?? [])].some((entry) => entry.kind === 'file');
    };
    inst.el.addEventListener('dragover', (event) => {
      if (fromOutside(event.dataTransfer)) event.preventDefault();
    });
    inst.el.addEventListener('drop', (event) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) {
        if (!fromOutside(event.dataTransfer)) return;
        event.preventDefault();
        void this.attachments.dropPromised(inst);
        return;
      }
      event.preventDefault();
      const pictures = files.filter((file) => (IMAGE_TYPES as readonly string[]).includes(file.type));
      if (pictures.length > 0) void this.attachments.attach(inst, pictures);
      // A file in the conversation's folder is named (`@path`) for the agent to read. A text file from elsewhere is
      // attached whole, since an agent confined to its folder may not read outside it. Any other file is named by its path.
      void this.attachments.dropFiles(inst, files.filter((file) => !pictures.includes(file)));
    });
    inst.scrollEl.addEventListener('mouseup', () => this.transcript.offerQuote(inst));

    if (!draft) inst.stop = this.deps.threads.watch(item.threadId, (loaded, event) => {
      const first = inst.loaded === null;
      inst.loaded = loaded;
      if (first) {
        this.dock.drawBeats(inst);
        this.dock.drawLent(inst);
        this.dock.drawFlows(inst);
        void api.invoke('agent:secret-asks', { threadId: item.threadId }).then((asks) => this.secretAsksAre(inst.itemId, asks), () => undefined);
        // What the agent left running before this page opened; main reports every later change.
        void api.invoke('agent:behind', { threadId: item.threadId }).then((list) => this.behindIs(inst.itemId, list), () => undefined);
        if (input.value === '' && loaded.thread.draft !== '') {
          // The draft's chips come back as chips, not as text in the field.
          const kept = clipsOf(loaded.thread.draft);
          input.value = kept.words;
          if (inst.clips.length === 0 && kept.clips.length > 0) {
            inst.clips = kept.clips;
            this.attachments.drawPics(inst);
          }
          this.field.grow(inst);
        }
        this.askCatalog(inst);
      }
      // The user's own message resumes following the end.
      if (event?.type === 'user') inst.following = true;
      // A mode the page does not know means the session's offer changed: read it again.
      if (event?.type === 'mode' && event.mode !== null && !loaded.view.catalog.modes.some((entry) => entry.id === event.mode)) this.deps.threads.refresh(inst.threadId);
      // A started session reported its models and abilities: read again.
      if (event?.type === 'session' && event.sessionRef !== null) this.deps.threads.refresh(inst.threadId);
      this.schedule(inst);
    });
  }

  private dispose(inst: Instance): void {
    // A new chat that became its conversation: what was typed meanwhile goes into the conversation's field.
    if (inst.begun !== null && inst.input.value.trim() !== '' && this.starting.has(inst.itemId)) this.startingTyped.set(inst.itemId, inst.input.value);
    this.dictation.letGo(inst);
    inst.stop();
    inst.resize?.disconnect();
    inst.keeper?.dispose();
    inst.menu?.close();
    cancelAnimationFrame(inst.frame);
    window.clearTimeout(inst.draftTimer);
    window.clearTimeout(inst.limitTimer);
    window.clearInterval(inst.behindTimer);
    inst.el.remove();
    this.instances.delete(inst.itemId);
  }

  /** Asks the agent's program once for its models and commands; the conversation is reread when they arrive. */
  private askCatalog(inst: Instance): void {
    if (inst.catalogAsked) return;
    inst.catalogAsked = true;
    const had = inst.loaded?.view.catalog;
    void api
      .invoke('agent:catalog', { presetId: inst.presetId })
      .then((catalog) => {
        if (JSON.stringify(catalog) !== JSON.stringify(had)) this.deps.threads.refresh(inst.threadId);
      })
      .catch(() => undefined);
  }

  schedule(inst: Instance): void {
    if (inst.frame !== 0) return;
    inst.frame = requestAnimationFrame(() => {
      inst.frame = 0;
      this.draw(inst);
    });
  }

  /** At its end if it followed the end, else on the turn it was read at; scrolls meanwhile are ignored. */
  private putBack(inst: Instance): void {
    inst.settling = true;
    requestAnimationFrame(() => {
      if (inst.following || !inst.keeper?.kept) this.toEnd(inst);
      else inst.keeper.restore();
      requestAnimationFrame(() => {
        inst.settling = false;
      });
    });
  }

  /**
   * A quick chat not begun yet: only the field a third down the pane, the agent that answers at its foot and the send
   * button. An agent chosen here is written to Settings › Agents › Mozel's own AI › Quick chats.
   */
  private drawDraft(inst: Instance, composer: HTMLElement): void {
    inst.el.classList.add('cv-draft');
    inst.input.placeholder = 'Ask anything';
    const send = sendButton(() => void this.beginDraft(inst));
    send.disabled = true;
    inst.draftSend = send;
    inst.input.addEventListener('input', () => {
      send.disabled = inst.begun !== null || inst.input.value.trim() === '';
    });
    const chip = new AgentChip({
      choice: null,
      keptFor: 'Kept for your next quick chat',
      onChoose: (choice) => {
        quickSaving = api
          .invoke('settings:get')
          .then((settings) => api.invoke('settings:set', { mozelAi: { ...settings.mozelAi, uses: { ...settings.mozelAi.uses, quick: choice } } }))
          .catch((error: unknown) => this.deps.report(error));
      },
    });
    void api.invoke('settings:get').then(
      (settings) => {
        const quick: AiChoice | null = settings.mozelAi?.uses?.quick ?? null;
        if (chip.value === null && quick) chip.set(quick);
      },
      () => undefined,
    );
    new StartField({ surface: composer, chip, action: send });
    this.drawSea(inst, composer);
  }

  /** The sea behind a new chat's field. Stopped with the tab, and when its first message is sent. */
  private drawSea(inst: Instance, composer: HTMLElement): void {
    inst.stop = seaGround(
      inst.el,
      () => 0,
      () => {
        const pane = inst.el.getBoundingClientRect();
        const box = composer.getBoundingClientRect();
        if (pane.width < 40 || pane.height < 40 || box.width === 0) return { horizon: 0.8, radius: 0.07 };
        const x = (v: number): number => (v - pane.left) / pane.width;
        const y = (v: number): number => (v - pane.top) / pane.height;
        return { horizon: 0.8, radius: 0.07, calm: [[x(box.left) - 0.02, y(box.top) - 0.12, x(box.right) + 0.02, y(box.bottom) + 0.07]] };
      },
    );
  }

  /**
   * A new chat's first message: the field empties and the words stand as the user's bubble with "Starting…" while the
   * host begins the conversation, which this same tab becomes (main/app/ipc-agent-tools.ts, `beginChat`). If refused, the words go back.
   */
  async beginDraft(inst: Instance): Promise<void> {
    const words = inst.input.value.trim();
    if (words === '' || inst.begun !== null) return;
    this.starting.set(inst.itemId, words);
    this.showBegun(inst, words);
    try {
      // An agent chosen a moment ago is written to Settings first, so the chat begins on it.
      await quickSaving;
      await api.invoke('quick:begin', { itemId: inst.itemId, words });
    } catch (error) {
      this.quickStarting(inst.itemId, null);
      this.deps.report(error);
    }
  }

  /** Main says a new chat's first message is being begun, or that the host refused it (`words: null`). */
  quickStarting(itemId: string, words: string | null): void {
    const inst = this.instances.get(itemId);
    const draft = inst?.threadId.startsWith('draft-') === true;
    if (words !== null) {
      // The tab is already drawn as its conversation: nothing to carry.
      if (inst && !draft) return;
      this.starting.set(itemId, words);
      if (inst && inst.begun === null) this.showBegun(inst, words);
      return;
    }
    const had = this.starting.get(itemId) ?? inst?.begun ?? null;
    this.starting.delete(itemId);
    this.startingTyped.delete(itemId);
    if (!inst || !draft || inst.begun === null || had === null) return;
    // Restore the draft, with the words in the field ahead of anything typed since.
    inst.begun = null;
    inst.colEl.replaceChildren();
    inst.emptyEl.hidden = false;
    inst.el.classList.add('cv-draft');
    const typed = inst.input.value.trim();
    inst.input.value = typed === '' ? had : `${had}\n${typed}`;
    inst.input.placeholder = 'Ask anything';
    if (inst.draftSend) inst.draftSend.disabled = false;
    const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
    if (composer) this.drawSea(inst, composer);
    this.field.grow(inst);
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
  }

  private showBegun(inst: Instance, words: string): void {
    inst.begun = words;
    inst.stop();
    inst.stop = () => undefined;
    inst.el.style.removeProperty('background-image');
    inst.el.style.removeProperty('background-size');
    inst.el.style.removeProperty('background-repeat');
    delete inst.el.dataset['sea'];
    inst.el.classList.remove('cv-draft');
    const one: Sending = { id: nextSendingId(), words, clips: [], pictures: 0, queued: false, count: 1, acked: Date.now(), el: null, first: true };
    inst.colEl.replaceChildren((one.el = this.send.sendingBubble(one)));
    inst.emptyEl.hidden = true;
    inst.input.value = '';
    inst.input.placeholder = 'Say more';
    if (inst.draftSend) inst.draftSend.disabled = true;
    inst.following = true;
    this.field.grow(inst);
    this.toEnd(inst);
  }

  private toEnd(inst: Instance): void {
    inst.scrollEl.scrollTop = inst.scrollEl.scrollHeight;
    inst.jumpBtn.hidden = true;
  }

  draw(inst: Instance): void {
    const loaded = inst.loaded;
    if (!loaded) return;
    this.send.pruneSending(inst, loaded.thread);
    this.transcript.drawTranscript(inst, loaded);
    this.asks.drawAsk(inst, loaded.thread);
    this.asks.placeAsk(inst, loaded.thread);
    this.dock.drawHelpers(inst, loaded.thread);
    this.dock.drawGoal(inst, loaded.thread);
    this.dock.drawResident(inst, loaded.thread);
    this.dock.drawQueue(inst, loaded.thread);
    this.field.drawBar(inst, loaded);
    this.field.placeholder(inst, loaded.thread);
    if (inst.following) this.toEnd(inst);
    this.say(inst, loaded.thread);
    // The redraw removed Find's highlights: apply them again.
    if (inst.find) this.paintFind(inst, this.places(inst, inst.find.text), false);
  }

  /**
   * The conversation's state for screen readers. Announced when it changes, not on first draw, and not for a request,
   * whose region is a live region of its own.
   */
  private say(inst: Instance, thread: AgentThread): void {
    const last = thread.turns.at(-1);
    const now =
      thread.status === 'working' || thread.status === 'starting'
        ? 'The agent is at work'
        : thread.status === 'waiting'
          ? ''
          : last?.status === 'completed'
            ? 'The agent has answered'
            : last?.status === 'interrupted'
              ? 'Stopped'
              : last?.status === 'failed'
                ? `The turn failed${last.error ? `: ${last.error.slice(0, 200)}` : ''}`
                : '';
    if (inst.said !== null && now !== inst.said) inst.saysEl.textContent = now;
    inst.said = now;
  }

  // ----- find -----

  /**
   * Find in a conversation: every match is highlighted with CSS highlights, so nothing is rebuilt. The current one is
   * scrolled into view. Folded content is not searched.
   */
  search(itemId: string, text: string, forward: boolean, next: boolean): { matches: number; index: number } {
    const inst = this.instances.get(itemId);
    const needle = text.toLowerCase();
    if (!inst || needle === '') {
      this.clearSearch(itemId);
      return { matches: 0, index: 0 };
    }
    const places = this.places(inst, needle);
    const top = inst.scrollEl.getBoundingClientRect().top;
    // The same text again: the next or previous match. New text: the first match at or below the top of the view.
    const index = inst.find && inst.find.text === needle ? (next ? inst.find.index + (forward ? 1 : -1) : inst.find.index) : Math.max(0, places.findIndex((place) => place.getBoundingClientRect().bottom >= top));
    inst.find = { text: needle, index: places.length === 0 ? 0 : (index + places.length) % places.length };
    this.paintFind(inst, places, true);
    return { matches: places.length, index: places.length === 0 ? 0 : inst.find.index + 1 };
  }

  /** Scrolls an entry into view a third of the way down. False when it is not drawn. */
  reveal(itemId: string, entryId: string): boolean {
    const inst = this.instances.get(itemId);
    const block = inst ? [...inst.scrollEl.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.dataset['key'] === `u:${entryId}` || el.dataset['key'] === `t:${entryId}`) : undefined;
    if (!inst || !block || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    inst.scrollEl.scrollTop += block.getBoundingClientRect().top - inst.scrollEl.getBoundingClientRect().top - inst.scrollEl.clientHeight / 3;
    return true;
  }

  /**
   * Opens a helper's call in the lead's conversation, for a sub-agent with no transcript of its own: the lead's `agent`
   * call of that title, the running one first, else the newest. False until the conversation is in view with its entries.
   */
  showHelper(itemId: string, title: string): boolean {
    const inst = this.instances.get(itemId);
    const thread = inst?.loaded?.thread;
    if (!inst || !thread || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    const calls = thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent');
    const named = calls.filter((call) => call.title === title);
    const pick = [...named].reverse().find((call) => call.status === 'running') ?? named.at(-1) ?? [...calls].reverse().find((call) => call.status === 'running') ?? null;
    if (pick) this.transcript.showCall(inst, thread, pick.id);
    return true;
  }

  showTurn(itemId: string, turnId: string): boolean {
    const inst = this.instances.get(itemId);
    const turn = inst?.turns.get(turnId)?.el;
    if (!inst || !turn || inst.mountedIn === null || inst.mountedIn === this.deps.parking) return false;
    // Position from offsetTop up to the scroller, so a glide of the panes does not move it.
    let y = 0;
    for (let at: HTMLElement | null = turn; at && at !== inst.scrollEl; at = at.offsetParent as HTMLElement | null) y += at.offsetTop;
    inst.scrollEl.scrollTo({ top: Math.max(0, y - 12), behavior: 'instant' });
    for (const other of inst.colEl.querySelectorAll('.cv-turn.shown')) other.classList.remove('shown');
    turn.classList.add('shown');
    window.setTimeout(() => turn.classList.remove('shown'), 1600);
    return true;
  }

  asidesChanged(threadId: string): void {
    for (const inst of this.instances.values()) if (inst.threadId === threadId) this.readAsides(inst);
  }

  private readAsides(inst: Instance): void {
    api.invoke('agent:asides', { threadId: inst.threadId }).then(
      (list) => {
        inst.asides = list;
      },
      () => undefined,
    );
  }

  clearSearch(itemId: string): void {
    const inst = this.instances.get(itemId);
    if (inst) inst.find = null;
    CSS.highlights.delete('cv-find');
    CSS.highlights.delete('cv-find-at');
  }

  private places(inst: Instance, needle: string): Range[] {
    const found: Range[] = [];
    const walker = document.createTreeWalker(inst.scrollEl, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && found.length < FIND_MAX; node = walker.nextNode()) {
      const data = (node as Text).data.toLowerCase();
      let at = data.indexOf(needle);
      if (at === -1 || node.parentElement?.closest('[hidden]')) continue;
      for (; at !== -1 && found.length < FIND_MAX; at = data.indexOf(needle, at + needle.length)) {
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        found.push(range);
      }
    }
    return found;
  }

  private paintFind(inst: Instance, places: Range[], show: boolean): void {
    if (!inst.find || places.length === 0) {
      CSS.highlights.delete('cv-find');
      CSS.highlights.delete('cv-find-at');
      return;
    }
    inst.find.index = Math.min(inst.find.index, places.length - 1);
    const at = places[inst.find.index]!;
    CSS.highlights.set('cv-find', new Highlight(...places));
    CSS.highlights.set('cv-find-at', new Highlight(at));
    if (!show) return;
    const rect = at.getBoundingClientRect();
    const box = inst.scrollEl.getBoundingClientRect();
    if (rect.top < box.top + 24 || rect.bottom > box.bottom - 24) inst.scrollEl.scrollTop += rect.top - box.top - box.height / 3;
  }

  /** Opens a conversation's snooze menu with its field (main sends `ui:snooze-custom` from a row's menu). */
  snoozeCustom(itemId: string): void {
    const inst = this.instances.get(itemId);
    const more = inst?.el.querySelector<HTMLElement>('.cv-more-menu');
    if (!inst || !more) return;
    void this.menus.t3SnoozeMenu(inst, more).then(() => inst.menu?.el.querySelector<HTMLInputElement>('.cv-menu-field')?.focus({ preventScroll: true }));
  }
}
