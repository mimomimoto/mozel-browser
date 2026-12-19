// Sending from a conversation's field: a message stands where it will be at once (a bubble, or a queue row while a
// turn works) until the host's own entry arrives, and goes back into the field if it is refused. Also the stash of
// put-aside messages, and `!` commands whose output goes beside the field.

import { agoWords, shellPaste, withPastes, withQuotes, withFiles, type AgentThread, HOST_CARD_KINDS } from '../../shared/agent.ts';
import { EVERY_MIN, parseEvery } from '../../shared/schedules.ts';
import { stashSnippet, type StashEntry } from '../../shared/stash.ts';
import { withPullRequests } from '../../shared/tasks.ts';
import { withMarks } from '../../shared/page-element.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import { withClips, type ContextClip } from '../../shared/context-clip.ts';
import { type Sending, type Instance, nextSendingId } from './conversation-instance.ts';
import { IMAGES_MAX, PASTES_MAX, CLIP_ICON, plural } from './conversation-kit.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** How long a taken message waits for the host's entry while the conversation is at rest (Orca may refuse it later). */
const SENDING_REST_MS = 1500;
const SENDING_MAX_MS = 120_000;

/** The user's own messages and queued rows: a sent message is in once this grows past its count. */
const sentCount = (thread: AgentThread): number => thread.entries.filter((entry) => entry.kind === 'user' && !entry.origin).length + thread.queue.filter((queued) => !queued.origin).length;

/** Sends what the field holds, and keeps the stash. */
export class ConversationSend {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** Sends the field's text. While something is asked, the text is the answer to it. */
  async submit(inst: Instance, steer: boolean, after: number | null = null): Promise<void> {
    if (inst.threadId.startsWith('draft-')) return this.host.beginDraft(inst);
    const thread = inst.loaded?.thread;
    if (!thread) return;
    // A card its host draws (a secret, a link, a report) is not answered by the field: the text goes as a message.
    const asking = this.host.asks.asked(inst, thread);
    const request = asking && HOST_CARD_KINDS.has(asking.kind) ? undefined : asking;
    this.host.asks.release(inst);
    if (request?.kind === 'question') return this.host.asks.advanceQuestion(inst);
    // Editing a queued message: Return saves the change.
    if (inst.editingQueued) {
      const { id, before, clips, pastes } = inst.editingQueued;
      const text = withClips(withPastes(inst.input.value, inst.pastes), inst.clips);
      try {
        await api.invoke('agent:queue-edit', { threadId: inst.threadId, id, text: text.trim() === '' ? null : text });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      inst.editingQueued = null;
      inst.input.value = before;
      inst.clips = clips;
      inst.clipOpen = null;
      inst.pastes = pastes;
      inst.pasteOpen = null;
      this.host.attachments.drawPics(inst);
      inst.queueSig = '';
      this.host.field.typed(inst);
      this.host.schedule(inst);
      return;
    }
    const empty = inst.input.value.trim() === '' && inst.images.length === 0 && inst.quotes.length === 0 && inst.pastes.length === 0 && inst.clips.length === 0 && inst.files.length === 0 && inst.marks.length === 0;
    // Resuming after a usage limit with an empty field: the agent is told to continue.
    const typed = empty && after !== null ? 'Go on.' : inst.input.value;
    if (empty && after === null) return;
    if (inst.input.value.length > (inst.loaded?.view.capabilities.limit ?? Infinity)) return;
    const images = inst.images.map(({ mediaType, data }) => ({ mediaType, data }));
    // `!command` runs in the conversation's folder; its output waits beside the field for the next message.
    const bang = request ? null : /^!\s*([\s\S]+)$/.exec(typed.trim());
    if (bang) {
      await this.runShell(inst, bang[1]!.trim());
      return;
    }
    // Page marks go with the text: what each mark is, plus one picture of the page when the agent accepts pictures and
    // there is room for one more.
    let pictured = false;
    if (inst.marks.length > 0) {
      const taken = await api.invoke('marks:take', { threadId: inst.threadId }).catch(() => ({ picture: null }));
      if (taken.picture !== null && !request && inst.loaded?.view.capabilities.images === true && images.length < IMAGES_MAX) {
        images.push({ mediaType: 'image/jpeg', data: taken.picture });
        pictured = true;
      }
    }
    const text = withClips(withMarks(withPullRequests(withFiles(withPastes(withQuotes(typed, inst.quotes.map((quote) => quote.text)), inst.pastes), inst.files), inst.pulls, typed), inst.marks.map((mark) => mark.words), pictured), inst.clips);
    // `/branch`: a side conversation that knows this one and is asked what follows the command.
    const side = request ? null : /^\/branch(?:\s+([\s\S]+))?$/.exec(text.trim());
    const sent = (): void => {
      inst.quotes = [];
      inst.pastes = [];
      inst.pasteOpen = null;
      inst.clips = [];
      inst.clipOpen = null;
      inst.files = [];
      inst.marks = [];
      inst.pulls = [];
      this.host.attachments.drawPics(inst);
    };
    if (side) {
      try {
        await api.invoke('agent:fork', { threadId: inst.threadId, turnId: null, text: side[1] ?? '', beside: true });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      sent();
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // `/goal`: a goal the agent works towards over turns (shared/agent.ts `AgentGoal`). Alone, it shows the goal.
    const goalCommand = request ? null : /^\/goal(?:\s+([\s\S]+))?$/.exec(typed.trim());
    if (goalCommand) {
      const words = (goalCommand[1] ?? '').trim();
      const what = words === 'pause' || words === 'resume' || words === 'clear' ? words : null;
      try {
        if (words === '') this.host.deps.report(thread.goal ? `The goal: ${thread.goal.text}` : 'No goal yet: /goal and what “done” means');
        else await api.invoke('agent:goal', what ? { threadId: inst.threadId, what } : { threadId: inst.threadId, text: words });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // `/every`: this text is sent into the conversation at an interval.
    const everyCommand = request ? null : /^\/every(?:\s+(\d{1,5})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)?\b)?\s*([\s\S]*)$/i.exec(typed.trim());
    if (everyCommand) {
      const minutes = everyCommand[1] ? parseEvery(`${everyCommand[1]}${everyCommand[2] ?? ''}`) : null;
      const words = (everyCommand[3] ?? '').trim();
      if (minutes === null || words === '') {
        this.host.deps.report(`How often, then the words: /every 30m, 2h or 1d (${EVERY_MIN} minutes to 7 days) and what to say each time`);
        return;
      }
      try {
        await api.invoke('agent:every', { threadId: inst.threadId, every: minutes, prompt: words });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // A program that starts a fresh session with the next message (T3 Code's `freshContext`): /clear arms it.
    if (!request && typed.trim() === '/clear' && inst.loaded?.view.capabilities.fresh === 'next') {
      inst.fresh = true;
      inst.input.value = '';
      inst.barSig = '';
      this.host.dock.drawFresh(inst);
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // Orca's `/compact` is a command on the chat's context, not a message: no bubble; the chat reports when it is done.
    if (!request && images.length === 0 && hostOfConversation(inst.threadId)?.hostId === 'orca' && /^\/compact(?:\s|$)/.test(typed.trim())) {
      try {
        await api.invoke('agent:send', { threadId: inst.threadId, text: typed.trim() });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // `/clear` elsewhere: a new session; the agent is not told.
    if (!request && typed.trim() === '/clear') {
      try {
        await api.invoke('agent:fresh', { threadId: inst.threadId });
      } catch (error) {
        // While the agent works no new session can begin: the text stays in the field.
        this.host.deps.report(error);
        return;
      }
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    if (request) {
      try {
        await api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny', text: text.trim() });
      } catch (error) {
        this.host.deps.report(error);
        return;
      }
      inst.images = [];
      sent();
      inst.input.value = '';
      inst.recall = -1;
      inst.following = true;
      this.host.completion.endCompletion(inst);
      this.host.field.typed(inst);
      return;
    }
    // The bubble is drawn at once, marked as sending: main answers only once the host has taken the message, which for
    // Orca is a full round trip. A failed send removes the bubble and restores the text and attachments to the field.
    const fresh = inst.fresh;
    const kept = { value: inst.input.value, images: inst.images, quotes: inst.quotes, pastes: inst.pastes, clips: inst.clips, files: inst.files, pulls: inst.pulls, fresh };
    const busy = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const intoTurn = steer && !fresh && inst.loaded?.view.capabilities.steer === true;
    const pending: Sending = { id: nextSendingId(), words: typed, clips: inst.clips.map(({ kind, label }) => ({ kind, label })), pictures: images.length, queued: after !== null || (busy && !intoTurn), count: sentCount(thread) + inst.sending.length + 1, acked: null, el: null };
    if (fresh) {
      inst.fresh = false;
      this.host.dock.drawFresh(inst);
    }
    inst.images = [];
    sent();
    inst.input.value = '';
    inst.recall = -1;
    inst.following = true;
    inst.sending.push(pending);
    inst.queueSig = '';
    this.host.completion.endCompletion(inst);
    this.host.field.typed(inst);
    this.host.draw(inst);
    try {
      await api.invoke('agent:send', { threadId: inst.threadId, text, ...(images.length > 0 ? { images } : {}), ...(steer && !fresh ? { steer: true } : {}), ...(after !== null ? { after } : {}), ...(fresh ? { fresh: true } : {}) });
    } catch (error) {
      this.unsend(inst, pending, kept);
      this.host.deps.report(error);
      return;
    }
    pending.acked = Date.now();
    // Taken by the host but still without an entry once at rest: pruneSending removes the bubble.
    window.clearTimeout(inst.sendingTimer);
    inst.sendingTimer = window.setTimeout(() => this.host.schedule(inst), SENDING_REST_MS + 50);
    this.host.schedule(inst);
  }

  /** A failed send: its bubble goes, and its text and attachments return to the field before anything typed since. */
  private unsend(inst: Instance, pending: Sending, kept: { value: string; images: Instance['images']; quotes: Instance['quotes']; pastes: string[]; clips: ContextClip[]; files: Instance['files']; pulls: Instance['pulls']; fresh: boolean }): void {
    inst.sending = inst.sending.filter((one) => one !== pending);
    pending.el?.remove();
    const now = inst.input.value;
    inst.input.value = now.trim() === '' ? kept.value : `${kept.value}\n${now}`;
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
    inst.images = [...kept.images, ...inst.images];
    inst.quotes = [...kept.quotes, ...inst.quotes];
    inst.pastes = [...kept.pastes, ...inst.pastes];
    inst.clips = [...kept.clips, ...inst.clips];
    inst.files = [...kept.files, ...inst.files];
    inst.pulls = [...kept.pulls, ...inst.pulls];
    if (kept.fresh && !inst.fresh) {
      inst.fresh = true;
      this.host.dock.drawFresh(inst);
    }
    inst.queueSig = '';
    inst.barSig = '';
    this.host.attachments.drawPics(inst);
    this.host.field.typed(inst);
    this.host.draw(inst);
  }

  /**
   * Drops sending bubbles whose entry or queued row has arrived, and those the host took while the conversation
   * stays at rest.
   */
  pruneSending(inst: Instance, thread: AgentThread): void {
    if (inst.sending.length === 0) return;
    const count = sentCount(thread);
    const working = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
    const now = Date.now();
    const left = inst.sending.filter((one) => count < one.count && (one.acked === null || ((working || one.first === true || now - one.acked < SENDING_REST_MS) && now - one.acked < SENDING_MAX_MS)));
    if (left.length === inst.sending.length) return;
    for (const one of inst.sending) if (!left.includes(one)) one.el?.remove();
    inst.sending = left;
    inst.queueSig = '';
  }

  sendingBubble(one: Sending): HTMLElement {
    const words = one.words.trim() === '' ? null : h('div', { class: 'cv-sending-text' }, one.words);
    const clips = one.clips.length > 0 ? h('div', { class: 'cv-you-clips' }, ...one.clips.map((clip) => h('span', { class: 'cv-you-paste cv-clip-still' }, icon(CLIP_ICON[clip.kind], 12), h('span', { class: 'cv-peek-label' }, clip.label)))) : null;
    const pictures = one.pictures > 0 ? h('p', { class: 'cv-sending-pics' }, icon('image', 12), plural(one.pictures, 'picture')) : null;
    return h(
      'section',
      { class: 'cv-sending', dataset: { sending: String(one.id) }, attrs: { 'aria-busy': 'true' } },
      h('div', { class: 'cv-you-row' }, h('div', { class: 'cv-you-line' }, h('div', { class: 'cv-you cv-you-sending' }, words, clips, pictures)), h('p', { class: 'cv-sending-note', attrs: { role: 'status' } }, one.first ? 'Starting…' : 'Sending…')),
    );
  }

  /** Runs the `!` command and puts its output beside the field; the field waits while it runs. */
  private async runShell(inst: Instance, command: string): Promise<void> {
    if (inst.pastes.length >= PASTES_MAX) return this.host.deps.report(`At most ${PASTES_MAX} pieces go beside a message`);
    inst.input.disabled = true;
    inst.el.classList.add('cv-shell-runs');
    try {
      const { output, code } = await api.invoke('agent:shell', { threadId: inst.threadId, command });
      inst.pastes.push(shellPaste(command, output, code));
      inst.input.value = '';
      this.host.completion.endCompletion(inst);
      this.host.attachments.drawPics(inst);
      this.host.field.typed(inst);
    } catch (error) {
      this.host.deps.report(error);
    } finally {
      inst.input.disabled = false;
      inst.el.classList.remove('cv-shell-runs');
      inst.input.focus({ preventScroll: true });
    }
  }

  // ----- the stash -------------------------------------------------------------------------------

  /** ⌘S or the button puts the field's text on one stash of twenty shared by every conversation. An empty field restores the only entry, or opens the list. */
  putAside(inst: Instance): void {
    const words = inst.input.value;
    if (words.trim() !== '') {
      api.invoke('stash:add', { threadId: inst.threadId, text: words }).then((list) => this.stashesAre(list), (error: unknown) => this.host.deps.report(error));
      inst.input.value = '';
      this.host.field.typed(inst);
      inst.input.focus({ preventScroll: true });
      return;
    }
    if (this.host.stashes.length === 1) return void this.restoreStash(inst, this.host.stashes[0]!.id);
    if (this.host.stashes.length > 1) inst.el.querySelector<HTMLButtonElement>('.cv-stash-badge')?.click();
  }

  stashesAre(list: StashEntry[]): void {
    this.host.stashes = list;
    for (const inst of this.host.instances.values()) {
      inst.barSig = '';
      if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
    }
  }

  private async restoreStash(inst: Instance, id: string): Promise<void> {
    try {
      const entry = await api.invoke('stash:take', { id });
      this.stashesAre(await api.invoke('stash:list'));
      if (!entry || !this.host.instances.has(inst.itemId)) return;
      const draft = inst.input.value.trim() === '' ? '' : `${inst.input.value.replace(/\s+$/, '')}\n\n`;
      inst.input.value = `${draft}${entry.text}`;
      this.host.field.typed(inst);
      inst.input.focus({ preventScroll: true });
      inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
    } catch (error) {
      this.host.deps.report(error);
    }
  }

  stashBadge(inst: Instance): HTMLButtonElement {
    const n = this.host.stashes.length;
    const badge: HTMLButtonElement = h('button', { class: 'cv-pick cv-stash-badge', type: 'button', title: `Stashed prompts: ${n}. Open stash.`, attrs: { 'aria-haspopup': 'menu', 'aria-label': `Stashed prompts: ${n}. Open stash.` } }, icon('archive', 12), h('span', {}, `Stash ${n}`));
    badge.addEventListener('click', () =>
      menu(
        inst,
        badge,
        this.host.stashes.map((entry) => ({
          label: stashSnippet(entry.text),
          says: [entry.at > 0 ? agoWords(entry.at) : '', entry.title].filter(Boolean).join(' · '),
          run: () => void this.restoreStash(inst, entry.id),
          drop: { title: 'Delete stashed prompt', run: () => void api.invoke('stash:drop', { id: entry.id }).then((list) => this.stashesAre(list), (error: unknown) => this.host.deps.report(error)) },
        })),
      ),
    );
    return badge;
  }
}
