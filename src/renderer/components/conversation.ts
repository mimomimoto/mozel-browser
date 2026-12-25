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
// A page draws one conversation (renderer/conversation-view.ts on a window's stage, conversation-window.ts in a window of
// its own). `ConversationHost` keeps its instance and composes the parts, each a module of its own that reaches the others
// through it: the transcript (conversation-transcript.ts) and the agent's words in it (conversation-answers.ts), the
// requests (conversation-asks.ts, conversation-cards.ts), the lines above the field (conversation-dock.ts), the field
// and its bar (conversation-field.ts), sending and the stash (conversation-send.ts), what goes beside a message
// (conversation-attachments.ts), completion (conversation-completion.ts) and menus (conversation-menus.ts). What they share
// of a conversation is its `Instance` (conversation-instance.ts).

import { type AgentThread, type ToolEntry, PICTURE_TYPES } from '../../shared/agent.ts';
import type { ConversationActs, ConversationPane, PaneMark } from '../../shared/conversation-pane.ts';
import type { EventPayloads } from '../../shared/ipc.ts';
import type { StashEntry } from '../../shared/stash.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { seaGround } from '../lib/sea-ground.ts';
import { AgentChip, StartField, sendButton } from './start-field.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import { clip, CLIPS_MAX, clipsOf, withClips, type ContextClip } from '../../shared/context-clip.ts';
import { windowTextBlock } from '../../shared/windows.ts';
import { ScrollKeeper, type KeptPlace } from '../lib/scroll-keep.ts';
import { oldestMention } from '../lib/turn-window.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import { type Beside, type ConversationDeps, type ConversationMemo, NOTHING, type PendingImage, type Sending, type Instance, nextSendingId } from './conversation-instance.ts';
import { IMAGES_MAX } from './conversation-kit.ts';
import { ConversationTranscript } from './conversation-transcript.ts';
import { ConversationAnswers } from './conversation-answers.ts';
import { ConversationAsks } from './conversation-asks.ts';
import { ConversationCards } from './conversation-cards.ts';
import { ConversationDock } from './conversation-dock.ts';
import { ConversationField } from './conversation-field.ts';
import { ConversationSend, messageText } from './conversation-send.ts';
import { ConversationAttachments } from './conversation-attachments.ts';
import { ConversationCompletion } from './conversation-completion.ts';
import { ConversationMenus } from './conversation-menus.ts';

/** The most matches Find marks: a word that occurs ten thousand times is not marked one by one. */
const FIND_MAX = 2000;

/** The quick chats' agent being written to Settings: a chat sent right after a choice waits for it. */
let quickSaving: Promise<unknown> = Promise.resolve();

export class ConversationHost {
  /** The conversation this page draws; null while it draws none. */
  private inst: Instance | null = null;
  /** What it stands as: its tab or panel, and what it stands beside. */
  pane: ConversationPane | null = null;
  /** The composer's stash: one list for every conversation, newest first. */
  stashes: StashEntry[] = [];
  /** The conversation's recorded turns and how many steps each has. */
  films: Record<string, number> = {};
  readonly deps: ConversationDeps;
  sendKey: 'return' | 'command-return' = 'return';
  /**
   * The first message's words of a new quick chat being begun: they show as the user's bubble until the host's own entry
   * replaces them.
   */
  private starting: string | null = null;
  /** What was typed into such a chat's field while it began; the conversation it becomes keeps it in its field. */
  private startingTyped: { words: string; beside: Beside } | null = null;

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

  constructor(deps: ConversationDeps) {
    this.deps = deps;
    this.readStashes();
    deps.store.subscribe(() => {
      const { inst } = this;
      if (!inst) return;
      if (!inst.loaded) this.transcript.drawAway(inst);
      this.dock.drawLent(inst);
    });
    this.readStashes();
  }

  /** Whether the reader can see it: nothing is scrolled for them, nor their place read, while they cannot. */
  inView = true;

  /**
   * It came on screen, or went out of sight. Back again: its host may have let go of it meanwhile, and what is drawn would
   * stand still; another conversation's page may have put something aside; and the reader's place waits to be put back.
   */
  onScreen(on: boolean): void {
    if (on === this.inView) return;
    this.inView = on;
    const { inst } = this;
    if (!on || !inst) return;
    this.readStashes();
    this.deps.threads.check(inst.threadId);
    this.schedule(inst);
  }

  private readStashes(): void {
    void api.invoke('stash:list').then((list) => this.send.stashesAre(list), () => undefined);
  }

  /** The conversation drawn now. */
  get drawn(): Instance | null {
    return this.inst;
  }

  /** Whether this instance is the one the page draws now (what comes back late asks). */
  stands(inst: Instance): boolean {
    return this.inst === inst;
  }

  /** Why a conversation is not read yet, in its host's words (T3 Code is not running); '' while there is nothing to say. */
  awayWords(inst: Instance): string {
    const hostId = hostOfConversation(inst.threadId)?.hostId;
    const card = this.deps.store.state.hosts.find((one) => one.hostId === hostId);
    return card && card.kind !== 'connected' ? card.said : '';
  }

  /** A menu-bar command for the conversation in front. Returns false when there was nothing to act on. */
  keyCommand(what: Parameters<ConversationActs['key']>[0]): boolean {
    const { inst } = this;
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
    // Above the first turn drawn of a long conversation: its earlier turns are drawn, and the key goes on to them.
    if (target === undefined && what === 'turn-back' && this.transcript.showEarlier(inst)) return this.keyCommand(what);
    if (target === undefined) return false;
    inst.scrollEl.scrollTo({ top: Math.max(0, target - MARGIN), behavior: 'instant' });
    return true;
  }

  setSendKey(key: 'return' | 'command-return'): void {
    this.sendKey = key;
  }

  /**
   * Draws a conversation in `body` (null: none). The same tab whose conversation another one took the place of (a new
   * chat that was begun) is drawn anew. `memo` is what a page of it left behind when it was let go; `from`: it was begun
   * from the home by a press, whose field stood there in this page's points.
   */
  show(pane: ConversationPane | null, body: HTMLElement, memo: ConversationMemo | null = null, from: { left: number; top: number } | null = null): void {
    this.pane = pane;
    if (this.inst && (this.inst.itemId !== pane?.id || this.inst.threadId !== pane.threadId)) this.dispose(this.inst);
    if (!pane) return;
    const fresh = this.inst === null;
    const inst = (this.inst ??= this.create(pane, memo));
    inst.presetId = pane.presetId;
    if (fresh) {
      body.appendChild(inst.el);
      // Text put into the field before it had a place was measured at no height: measure again.
      if (inst.input.value !== '') requestAnimationFrame(() => this.field.grow(inst));
      if (from) this.glideIn(inst, from);
    } else if (pane.page && inst.loaded && pane.page.title !== inst.pageTitle) this.transcript.drawEmpty(inst, inst.loaded);
  }

  /** The keyboard came to the page: the field has it, unless what the user is in does (a question's own field, a menu). */
  takeKeyboard(): void {
    const { inst } = this;
    if (inst && !inst.el.contains(document.activeElement)) inst.input.focus({ preventScroll: true });
  }

  /**
   * Resolves once the conversation is read (a chat not begun yet at once), or could not be within some seconds: what is
   * put into its field before that would take the place of the words kept for it.
   */
  async read(): Promise<void> {
    for (let left = 100; left > 0; left -= 1) {
      const { inst } = this;
      if (inst && (inst.loaded !== null || inst.threadId.startsWith('draft-'))) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** The new conversation's field glides from the home's field. Not under Reduce Motion. */
  private glideIn(inst: Instance, from: { left: number; top: number }): void {
    if (prefersReducedMotion()) return;
    // Measured as the first frame is made: the page has its size on the stage by then, and nothing was drawn before.
    requestAnimationFrame(() => {
      const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
      if (!composer || !this.stands(inst)) return;
      const to = composer.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      composer.animate([{ transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    });
  }

  /**
   * While its pane glides, or its edge is dragged, the conversation is laid out once, at the width it arrives at (null:
   * it stands still again), and only moves with the pane: laid out at every frame, its lines would rewrap and its last
   * turn bob up and down. Its lines go with the pane's left edge; what stands in the middle of it (a chat not begun yet,
   * one with no turn) with its middle.
   */
  still(width: number | null): void {
    const { inst } = this;
    if (!inst) return;
    const middle = width !== null && (inst.el.classList.contains('cv-draft') || !inst.emptyEl.hidden);
    const { style } = inst.el;
    style.width = width === null ? '' : `${width}px`;
    style.right = width === null ? '' : 'auto';
    style.left = middle ? '50%' : '';
    style.transform = middle ? 'translateX(-50%)' : '';
  }

  /**
   * Whether a conversation holds what would be lost if it were let go: unsent pictures, pastes, quotes, files or marks, a
   * message on its way, an answer being typed into a question or a card, an open menu, or the keyboard. Its
   * field's words and chips are not: they go into its memo (and main's draft).
   */
  busy(): boolean {
    const { inst } = this;
    if (!inst) return false;
    if (inst.threadId.startsWith('draft-') || inst.begun !== null || inst.sending.length > 0) return true;
    if (inst.images.length > 0 || inst.pastes.length > 0 || inst.quotes.length > 0 || inst.files.length > 0 || inst.marks.length > 0 || inst.answerFiles.length > 0) return true;
    if (inst.editingQueued !== null || inst.qWords.size > 0 || inst.qOther.size > 0 || inst.qDraft !== '' || inst.hostCard !== null || inst.menu !== null) return true;
    return false;
  }

  /** What the conversation leaves when its page is let go (main/conversation-views.ts), to be drawn again from; null for none. */
  memo(): ConversationMemo | null {
    const { inst } = this;
    if (!inst) return null;
    return {
      text: inst.input.value,
      clips: [...inst.clips],
      place: inst.restorePlace ?? inst.keeper?.snapshot() ?? null,
      following: inst.following,
      foldedWork: inst.foldedWork,
      openTurns: inst.openTurns,
      openTools: inst.openTools,
      openThoughts: inst.openThoughts,
      openPastes: inst.openPastes,
      pasteScrolls: inst.pasteScrolls,
      changesOpen: inst.changesOpen,
      firstTurn: inst.firstTurn,
    };
  }

  /** Puts back what a page of it left (`memo`). */
  private recall(inst: Instance, memo: ConversationMemo): void {
    inst.input.value = memo.text;
    inst.clips = [...memo.clips];
    inst.following = memo.following;
    inst.restorePlace = memo.following ? null : memo.place;
    inst.foldedWork = memo.foldedWork;
    inst.openTurns = memo.openTurns;
    inst.openTools = memo.openTools;
    inst.openThoughts = memo.openThoughts;
    inst.openPastes = memo.openPastes;
    inst.pasteScrolls = memo.pasteScrolls;
    inst.changesOpen = memo.changesOpen;
    inst.firstTurn = memo.firstTurn;
    if (inst.clips.length > 0) this.attachments.drawPics(inst);
  }

  insert(text: string, focus = true): void {
    const { inst } = this;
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

  /** An element marked on a page: its chip stands beside the field, and its number is written at the caret. */
  mark(mark: PaneMark): void {
    const { inst } = this;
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

  filmsAre(threadId: string, turnId: string, steps: number): void {
    if (this.inst?.threadId !== threadId) return;
    this.films[turnId] = steps;
    this.draw(this.inst);
  }

  unmark(n: number): void {
    const { inst } = this;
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

  /** A picture main hands a conversation: a page's, a sketch, another app's window with its text. */
  attached({ threadId, mediaType, data, text, app, title }: EventPayloads['agent:attach']): void {
    if (this.inst?.threadId !== threadId) return;
    this.attachTo(mediaType, data);
    // A window's text (read through the accessibility API) goes into the field beside its screenshot.
    if (text) this.clipTo(clip('window', `Window · ${[app, title].filter(Boolean).join(' — ') || 'a window'}`, windowTextBlock(text, app ?? '', title ?? '')));
  }

  /** A picture from a page's menu to go with the next message. */
  attachTo(mediaType: PendingImage['mediaType'], data: string): void {
    const { inst } = this;
    if (!inst) return;
    if (inst.loaded && !inst.loaded.view.capabilities.images) return this.deps.report(inst.loaded.view.capabilities.noImages ?? 'This agent does not take pictures');
    if (inst.images.length >= IMAGES_MAX) return this.deps.report(`${IMAGES_MAX} pictures at most go with a message`);
    inst.images.push({ mediaType, data, url: `data:${mediaType};base64,${data}` });
    this.attachments.drawPics(inst);
    if (inst.loaded) this.field.drawBar(inst, inst.loaded);
  }

  /** What a page, board, terminal or window hands this conversation: one chip beside the field, never raw text. Duplicates are kept once. */
  clipTo(one: ContextClip): void {
    const { inst } = this;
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
    inst.draftTimer = window.setTimeout(() => {
      inst.draftTimer = 0;
      inst.draftKept = this.draftOf(inst);
      api.invoke('agent:draft', { threadId: inst.threadId, text: inst.draftKept }).catch(() => undefined);
    }, 400);
  }

  /**
   * The conversation's draft changed in its other window (sent from there, or written on): the field shows it, unless
   * something was written here since both were the same.
   */
  drafted(threadId: string, text: string): void {
    const { inst } = this;
    if (inst?.threadId !== threadId || !inst.loaded || inst.draftTimer !== 0 || inst.qFor !== '' || inst.editingQueued || this.draftOf(inst) !== inst.draftKept || text === inst.draftKept) return;
    const kept = clipsOf(text);
    inst.input.value = kept.words;
    inst.clips = kept.clips;
    inst.draftKept = this.draftOf(inst);
    this.attachments.drawPics(inst);
    this.field.grow(inst);
    this.field.redrawBar(inst);
  }

  /** What is kept of a field: its words, or those that come back once a question or a queued message has left it. */
  private draftOf(inst: Instance): string {
    if (inst.editingQueued) return withClips(inst.editingQueued.before, inst.editingQueued.clips);
    return withClips(inst.qFor === '' ? inst.input.value : this.asks.afterQuestion(inst), inst.clips);
  }

  /** The field's words not told to main yet are told now: it goes out of sight, or Mozel is about to quit. */
  async tellDraft(): Promise<void> {
    const { inst } = this;
    if (!inst || inst.draftTimer === 0) return;
    window.clearTimeout(inst.draftTimer);
    inst.draftTimer = 0;
    inst.draftKept = this.draftOf(inst);
    await api.invoke('agent:draft', { threadId: inst.threadId, text: inst.draftKept }).catch(() => undefined);
  }

  // ----- an instance -----

  private create(pane: ConversationPane, memo: ConversationMemo | null): Instance {
    const input = h('textarea', { class: 'cv-input', spellcheck: false, attrs: { rows: '1', 'aria-label': 'Message to the agent' } });
    const sendBtn = h('button', { class: 'cv-send', type: 'button' });
    const steerBtn = h('button', { class: 'cv-steer', type: 'button', title: 'Send into this turn: the agent takes it up at its next step' }, 'Send now');
    const page = pane.page !== null;
    const inst: Instance = {
      itemId: pane.id,
      threadId: pane.threadId,
      presetId: pane.presetId,
      page,
      pageTitle: '',
      el: h('div', { class: page ? 'cv cv-page-chat' : 'cv', dataset: { item: pane.id } }),
      keeper: null,
      stop: () => undefined,
      loaded: null,
      frame: 0,
      lookAtAll: true,
      askedBefore: false,
      askedWhole: new Map(),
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
      scrolledTo: 0,
      askEl: h('div', { class: 'cv-ask', hidden: true, attrs: { role: 'region', 'aria-label': 'The agent asks', 'aria-live': 'polite' } }),
      askStripEl: h('div', { class: 'cv-ask-strip', hidden: true }),
      askInView: true,
      askObserver: null,
      askSig: '',
      chosen: new Map(),
      planAccess: null,
      queueEl: h('div', { class: 'cv-queue', hidden: true }),
      pictures: new Map(),
      pictureObserver: null,
      picturesNear: new WeakMap(),
      frames: new Map(),
      lentEl: h('div', { class: 'cv-lents', hidden: true, attrs: { role: 'group', 'aria-label': 'Tabs lent to the agent' } }),
      lentSig: '',
      hostCard: null,
      helpersEl: h('div', { class: 'cv-helpers', hidden: true, attrs: { role: 'group', 'aria-label': 'Helpers at work' } }),
      helpersSig: '',
      queueSig: '',
      input,
      picsEl: h('div', { class: 'cv-pics', hidden: true }),
      designEl: h('div', { class: 'cv-design-host', hidden: true }),
      answerFiles: [],
      barEl: h('div', { class: 'cv-bar' }),
      barSig: '',
      limits: null,
      limitsAt: 0,
      sendBtn,
      steerBtn,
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
      files: [],
      marks: [],
      designing: null,
      designLook: null,
      designMore: false,
      filmTurn: null,
      changesOpen: null,
      pulls: [],
      marksEl: h('div', { class: 'cv-grounds', attrs: { 'aria-hidden': 'true' } }),
      marksSig: '',
      named: new Set(),
      draftTimer: 0,
      draftKept: '',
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
      qGiven: new Set(),
      qSent: '',
      editingQueued: null,
      fresh: false,
      sending: [],
      sendingTimer: 0,
      begun: null,
      draftSend: null,
      freshEl: h('div', { class: 'cv-fresh', hidden: true, attrs: { role: 'status' } }),
      limitEl: h('p', { class: 'cv-limit', hidden: true, attrs: { role: 'alert' } }),
      menu: null,
      catalogAsked: false,
      resize: null,
      restorePlace: null,
      firstTurn: null,
      shownFrom: null,
      earlierEl: null,
      earlierObserver: null,
    };
    inst.scrollEl.append(h('div', { class: 'cv-page' }, inst.emptyEl, inst.colEl));
    const fieldBox = h('div', { class: 'cv-field' }, inst.marksEl, input);
    const composer = h('div', { class: 'cv-composer' }, inst.picsEl, inst.designEl, fieldBox, inst.limitEl, inst.barEl);
    // A press on the field's box itself (its padding, the guess drawn over the field) focuses the field with the caret
    // at the end; a press on anything inside it belongs to that thing.
    composer.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || (event.target !== composer && event.target !== fieldBox)) return;
      if (event.target instanceof Element && event.target.closest('button, a, input, select')) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    });
    const dock = h('div', { class: 'cv-dock' }, h('div', { class: 'cv-dock-col' }, inst.lentEl, inst.helpersEl, inst.queueEl, inst.freshEl, inst.askEl, inst.askStripEl, inst.completeEl, composer));
    // A printable key pressed outside any field, button or menu lands in the field; a digit while a question waits
    // picks its option (1 to 9).
    inst.el.addEventListener('keydown', (event) => this.field.keyAnywhere(inst, event));
    // The second press of a double click lands on the request that took the answered one's place, which nobody read.
    const twice = (event: MouseEvent): void => {
      if (event.detail > 1 && event.target instanceof Element && event.target.closest('button')) event.stopPropagation();
    };
    inst.askEl.addEventListener('click', twice, true);
    dock.prepend(inst.jumpBtn);
    inst.el.append(inst.scrollEl, dock, inst.saysEl);
    // A quick chat not begun yet: an empty page with the field. Its first message begins the conversation in this same
    // tab. No thread is requested for it.
    const draft = pane.threadId.startsWith('draft-');
    if (draft) this.drawDraft(inst, composer);
    this.films = {};
    // Until the host's own entry arrives, the words of a chat being begun show as the user's bubble, both in the draft
    // and in the conversation it became.
    const words = this.starting;
    if (draft && words !== null) this.showBegun(inst, words, NOTHING);
    if (!draft && words !== null) {
      this.starting = null;
      const one: Sending = { id: nextSendingId(), words, clips: [], pictures: 0, queued: false, count: 1, acked: Date.now(), el: null, first: true };
      inst.sending.push(one);
      inst.colEl.append((one.el = this.send.sendingBubble(one)));
      inst.emptyEl.hidden = true;
      inst.following = true;
      const typed = this.startingTyped;
      this.startingTyped = null;
      if (typed) {
        input.value = typed.words;
        this.attachments.putBack(inst, typed.beside);
        this.keepDraft(inst);
        requestAnimationFrame(() => this.field.grow(inst));
      }
    }
    if (!draft) void api.invoke('recording:counts', { threadId: pane.threadId }).then(
      (counts) => {
        if (this.inst !== inst) return;
        this.films = { ...counts, ...this.films };
        if (Object.keys(counts).length > 0) this.draw(inst);
      },
      () => undefined,
    );
    if (!draft) this.transcript.drawAway(inst);

    inst.keeper = new ScrollKeeper(inst.scrollEl, { items: '.cv-turn', key: 'data-turn', atEnd: () => inst.following, followEnd: true });
    if (memo) this.recall(inst, memo);
    inst.scrollEl.addEventListener('scroll', () => {
      const el = inst.scrollEl;
      // A scroll out of sight comes from the page, not the reader.
      if (!this.inView || !inst.keeper?.laidOut()) return;
      // Nor does the event of a move to the end (`toEnd`) once more has arrived below meanwhile (a picture's room): nobody
      // moved, and the end is still to be followed.
      if (inst.following && Math.abs(el.scrollTop - inst.scrolledTo) < 1) return;
      // A step upwards leaves the end, also a trackpad's small one: the next words would throw the reader back to it.
      const left = el.scrollHeight - el.scrollTop - el.clientHeight;
      inst.following = left < 48 && !(left > 8 && el.scrollTop < inst.scrolledTo);
      inst.scrolledTo = el.scrollTop;
      // The reader moved: a place kept from before the conversation was let go is no longer theirs.
      inst.restorePlace = null;
      // Back at the end, only the newest turns stay drawn; reading back, what is drawn stays drawn as turns arrive.
      if (inst.following && inst.firstTurn !== null) {
        inst.firstTurn = null;
        this.schedule(inst);
      } else if (!inst.following && inst.firstTurn === null) inst.firstTurn = inst.shownFrom;
      inst.jumpBtn.hidden = inst.following;
    });
    inst.jumpBtn.addEventListener('click', () => {
      inst.following = true;
      this.toEnd(inst);
    });
    // The pane's width or the dock's height changed: keep the end in sight.
    inst.resize = new ResizeObserver(() => {
      if (inst.following) this.toEnd(inst);
      // The field's text reflows at its new width, so its height is recomputed a frame later, outside this layout pass.
      if (inst.input.style.height !== '') requestAnimationFrame(() => this.field.grow(inst));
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
      const pictures = files.filter((file) => (PICTURE_TYPES as readonly string[]).includes(file.type));
      if (pictures.length > 0) void this.attachments.attach(inst, pictures);
      // A file in the conversation's folder is named (`@path`) for the agent to read. A text file from elsewhere is
      // attached whole, since an agent confined to its folder may not read outside it. Any other file is named by its path.
      void this.attachments.dropFiles(inst, files.filter((file) => !pictures.includes(file)));
    });
    inst.scrollEl.addEventListener('mouseup', () => this.transcript.offerQuote(inst));

    if (!draft) inst.stop = this.deps.threads.watch(pane.threadId, (loaded, event) => {
      const first = inst.loaded === null;
      inst.loaded = loaded;
      if (first) {
        this.dock.drawLent(inst);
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
        inst.draftKept = this.draftOf(inst);
        this.askCatalog(inst);
      }
      // The user's own message resumes following the end.
      if (event?.type === 'user') inst.following = true;
      // A started session reported its models and abilities: read again.
      if (event?.type === 'session' && event.sessionRef !== null) this.deps.threads.refresh(inst.threadId);
      this.schedule(inst, event !== null);
    });
    return inst;
  }

  private dispose(inst: Instance): void {
    // A new chat that became its conversation: what was typed meanwhile goes into the conversation's field.
    if (inst.begun !== null && (inst.input.value.trim() !== '' || this.attachments.holds(inst)) && this.starting !== null) this.startingTyped = { words: inst.input.value, beside: this.attachments.take(inst) };
    inst.stop();
    inst.resize?.disconnect();
    // The request card's observer: the document holds an observer that observes, and with it this whole instance.
    inst.askObserver?.disconnect();
    inst.earlierObserver?.disconnect();
    inst.pictureObserver?.disconnect();
    inst.keeper?.dispose();
    inst.menu?.close();
    cancelAnimationFrame(inst.frame);
    window.clearTimeout(inst.draftTimer);
    window.clearTimeout(inst.holdTimer);
    window.clearTimeout(inst.sendingTimer);
    inst.el.remove();
    if (this.inst === inst) this.inst = null;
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

  /**
   * Draws on the next frame, and not while it is out of sight: however much its agent writes meanwhile, it is drawn once,
   * when it is seen again (`onScreen`). `spoke`: the agent's own words alone changed.
   */
  schedule(inst: Instance, spoke = false): void {
    if (!spoke) inst.lookAtAll = true;
    if (inst.frame !== 0 || !this.inView) return;
    inst.frame = requestAnimationFrame(() => {
      inst.frame = 0;
      this.draw(inst, inst.lookAtAll);
    });
  }

  /**
   * A quick chat not begun yet: only the field a third down the pane, the agent that answers at its foot and the send
   * button. An agent chosen here answers the next quick chats too (`mozelAi.quick`).
   */
  private drawDraft(inst: Instance, composer: HTMLElement): void {
    inst.el.classList.add('cv-draft');
    inst.input.placeholder = 'Ask anything';
    const send = sendButton(() => void this.beginDraft(inst));
    inst.draftSend = send;
    this.drawDraftSend(inst);
    inst.input.addEventListener('input', () => this.drawDraftSend(inst));
    const chip = new AgentChip({
      choice: null,
      keptFor: 'Kept for your next quick chat',
      onChoose: (choice) => {
        quickSaving = api.invoke('quick:agent', { choice }).catch((error: unknown) => this.deps.report(error));
      },
    });
    void api.invoke('settings:get').then(
      (settings) => {
        const { quick } = settings.mozelAi;
        if (chip.value === null && quick) chip.set(quick);
      },
      () => undefined,
    );
    new StartField({ surface: composer, chip, action: send });
    this.drawSea(inst, composer);
  }

  /** A new chat's send button: on while there is something to begin it with. */
  drawDraftSend(inst: Instance): void {
    if (inst.draftSend) inst.draftSend.disabled = inst.begun !== null || (inst.input.value.trim() === '' && !this.attachments.holds(inst));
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
    if (inst.begun !== null || (words === '' && !this.attachments.holds(inst))) return;
    const beside = this.attachments.take(inst);
    this.starting = words;
    this.showBegun(inst, words, beside);
    try {
      // An agent chosen a moment ago is written to Settings first, so the chat begins on it.
      await quickSaving;
      const images = beside.images.map(({ mediaType, data }) => ({ mediaType, data }));
      await api.invoke('quick:begin', { itemId: inst.itemId, words, text: messageText(words, beside, false), ...(images.length > 0 ? { images } : {}) });
    } catch (error) {
      this.quickStarting(null);
      this.deps.report(error);
    }
  }

  /** Main says a new chat's first message is being begun, or that the host refused it (`words: null`). */
  quickStarting(words: string | null): void {
    const { inst } = this;
    const draft = inst?.threadId.startsWith('draft-') === true;
    if (words !== null) {
      // The tab is already drawn as its conversation: nothing to carry.
      if (inst && !draft) return;
      this.starting = words;
      if (inst && inst.begun === null) this.showBegun(inst, words, NOTHING);
      return;
    }
    this.starting = null;
    this.startingTyped = null;
    if (!inst || !draft || inst.begun === null) return;
    const { words: had, beside } = inst.begun;
    // Restore the draft, with the words in the field ahead of anything typed since.
    inst.begun = null;
    inst.colEl.replaceChildren();
    inst.emptyEl.hidden = false;
    inst.el.classList.add('cv-draft');
    const typed = inst.input.value.trim();
    inst.input.value = typed === '' ? had : had === '' ? typed : `${had}\n${typed}`;
    inst.input.placeholder = 'Ask anything';
    this.attachments.putBack(inst, beside);
    const composer = inst.el.querySelector<HTMLElement>('.cv-composer');
    if (composer) this.drawSea(inst, composer);
    this.field.grow(inst);
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
  }

  private showBegun(inst: Instance, words: string, beside: Beside): void {
    inst.begun = { words, beside };
    inst.stop();
    inst.stop = () => undefined;
    inst.el.style.removeProperty('background-image');
    inst.el.style.removeProperty('background-size');
    inst.el.style.removeProperty('background-repeat');
    delete inst.el.dataset['sea'];
    inst.el.classList.remove('cv-draft');
    const one: Sending = { id: nextSendingId(), words, clips: beside.clips, pictures: beside.images.length, queued: false, count: 1, acked: Date.now(), el: null, first: true };
    inst.colEl.replaceChildren((one.el = this.send.sendingBubble(one)));
    inst.emptyEl.hidden = true;
    inst.input.value = '';
    inst.input.placeholder = 'Say more';
    this.drawDraftSend(inst);
    inst.following = true;
    this.field.grow(inst);
    this.toEnd(inst);
  }

  /**
   * Puts a kept place back on a transcript drawn anew. Its turns out of sight have estimated heights until they are laid
   * out (`content-visibility: auto`), so the turn is put back at its height on each frame until it holds for five frames
   * (a second at most), or until the reader scrolls, types or presses there. Nothing glides: it is a place, not a move.
   */
  private settlePlace(inst: Instance, place: KeptPlace): void {
    if (place.key === null) return void inst.keeper?.use(place);
    const key = place.key;
    let frames = 60;
    let still = 0;
    let stopped = false;
    const stop = (): void => {
      stopped = true;
    };
    const events = ['wheel', 'keydown', 'pointerdown'] as const;
    for (const name of events) inst.scrollEl.addEventListener(name, stop, { passive: true });
    const end = (): void => {
      for (const name of events) inst.scrollEl.removeEventListener(name, stop);
      inst.keeper?.mark();
    };
    const step = (): void => {
      const item = inst.scrollEl.querySelector<HTMLElement>(`.cv-turn[data-turn="${CSS.escape(key)}"]`);
      if (stopped || frames-- <= 0 || !item || !this.inView || this.inst !== inst) return end();
      const off = item.getBoundingClientRect().top - inst.scrollEl.getBoundingClientRect().top - place.offset;
      if (Math.abs(off) > 1) {
        inst.scrollEl.scrollTop += off;
        still = 0;
      } else if ((still += 1) >= 5) return end();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private toEnd(inst: Instance): void {
    inst.scrollEl.scrollTop = inst.scrollEl.scrollHeight;
    inst.scrolledTo = inst.scrollEl.scrollTop;
    inst.jumpBtn.hidden = true;
  }

  draw(inst: Instance, all = true): void {
    const loaded = inst.loaded;
    if (!loaded) return;
    inst.lookAtAll = false;
    this.send.pruneSending(inst, loaded.thread);
    this.transcript.drawTranscript(inst, loaded, all);
    // Drawn again after it was let go: the reader's place comes back once its turn is there.
    const place = inst.restorePlace;
    if (place && this.inView && (place.key === null || inst.turns.has(place.key))) {
      inst.restorePlace = null;
      this.settlePlace(inst, place);
    }
    this.asks.drawAsk(inst, loaded.thread);
    this.asks.placeAsk(inst, loaded.thread);
    this.dock.drawHelpers(inst, loaded.thread);
    this.dock.drawQueue(inst, loaded.thread);
    this.field.drawBar(inst, loaded);
    this.field.placeholder(inst, loaded.thread);
    if (inst.following) this.toEnd(inst);
    // A redraw moves what is in sight (a turn unfolded, an answer grew) without a scroll: the reader's place is read again,
    // so that a conversation let go of comes back as it was seen last.
    else if (!inst.restorePlace && this.inView) inst.keeper?.mark();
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
  search(text: string, forward: boolean, next: boolean): { matches: number; index: number } {
    const { inst } = this;
    const needle = text.toLowerCase();
    if (!inst || needle === '') {
      this.clearSearch();
      return { matches: 0, index: 0 };
    }
    // New words: the earlier turns of a long conversation that hold them are drawn first, so Find can find them.
    if (inst.find?.text !== needle && inst.loaded) {
      const oldest = oldestMention(inst.loaded.thread, needle);
      if (oldest !== null && !inst.turns.has(oldest)) this.transcript.showEarlier(inst, oldest);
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
  reveal(entryId: string): boolean {
    const { inst } = this;
    // An entry of an earlier turn of a long conversation: that turn is drawn first.
    const turn = inst?.loaded?.thread.entries.find((entry) => entry.id === entryId)?.turn;
    if (inst && turn && !inst.turns.has(turn) && this.inView) this.transcript.showEarlier(inst, turn);
    const block = inst ? [...inst.scrollEl.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.dataset['key'] === `u:${entryId}` || el.dataset['key'] === `t:${entryId}`) : undefined;
    if (!inst || !block || !this.inView) return false;
    inst.scrollEl.scrollTop += block.getBoundingClientRect().top - inst.scrollEl.getBoundingClientRect().top - inst.scrollEl.clientHeight / 3;
    return true;
  }

  /**
   * Opens a helper's call in the lead's conversation, for a sub-agent with no transcript of its own: the lead's `agent`
   * call of that title, the running one first, else the newest. False until the conversation is in view with its entries.
   */
  showHelper(title: string): boolean {
    const { inst } = this;
    const thread = inst?.loaded?.thread;
    if (!inst || !thread || !this.inView) return false;
    const calls = thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent');
    const named = calls.filter((call) => call.title === title);
    const pick = [...named].reverse().find((call) => call.status === 'running') ?? named.at(-1) ?? [...calls].reverse().find((call) => call.status === 'running') ?? null;
    if (pick) this.transcript.showCall(inst, thread, pick.id);
    return true;
  }

  showTurn(turnId: string): boolean {
    const { inst } = this;
    if (!inst || !this.inView) return false;
    // An earlier turn of a long conversation (a timeline's turn, a commit's) is drawn first.
    if (!inst.turns.has(turnId)) this.transcript.showEarlier(inst, turnId);
    const turn = inst.turns.get(turnId)?.el;
    if (!turn) return false;
    // Position from offsetTop up to the scroller, so a glide of the panes does not move it.
    let y = 0;
    for (let at: HTMLElement | null = turn; at && at !== inst.scrollEl; at = at.offsetParent as HTMLElement | null) y += at.offsetTop;
    inst.scrollEl.scrollTo({ top: Math.max(0, y - 12), behavior: 'instant' });
    for (const other of inst.colEl.querySelectorAll('.cv-turn.shown')) other.classList.remove('shown');
    turn.classList.add('shown');
    window.setTimeout(() => turn.classList.remove('shown'), 1600);
    return true;
  }

  clearSearch(): void {
    if (this.inst) this.inst.find = null;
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
  snoozeCustom(frames = 120): void {
    const { inst } = this;
    const more = inst?.el.querySelector<HTMLElement>('.cv-more-menu');
    if (!inst) return;
    // A conversation drawn only now has no bar until its thread is read: ask again on the next frames.
    if (!more) {
      if (frames > 0) requestAnimationFrame(() => this.snoozeCustom(frames - 1));
      return;
    }
    this.menus.snoozeMenu(inst, more);
    inst.menu?.el.querySelector<HTMLInputElement>('.cv-menu-field')?.focus({ preventScroll: true });
  }
}
