// Sending from a conversation's field: a message stands where it will be at once (a bubble, or a queue row while a
// turn works) until the host's own entry arrives, and goes back into the field if it is refused. Also the stash of
// put-aside messages, and `!` commands whose output goes beside the field.

import { agoWords, pastesOf, shellPaste, withPastes, withQuotes, withFiles, type AgentThread, type Entry, HOST_CARD_KINDS, PICTURE_TYPES, type PictureType } from '../../shared/agent.ts';
import { stashSnippet, type StashEntry } from '../../shared/stash.ts';
import { withPullRequests } from '../../shared/tasks.ts';
import { withMarks } from '../../shared/page-element.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import { clipsOf, withClips } from '../../shared/context-clip.ts';
import { type Beside, NOTHING, type Sending, type Instance, nextSendingId } from './conversation-instance.ts';
import { IMAGES_MAX, PASTES_MAX, CLIP_ICON, plural } from './conversation-kit.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** How long a taken message waits for the host's entry while the conversation is at rest (Orca may refuse it later). */
const SENDING_REST_MS = 1500;
const SENDING_MAX_MS = 120_000;

/** The user's own messages and queued rows: a sent message is in once this grows past its count. */
const sentCount = (thread: AgentThread): number => thread.entries.filter((entry) => entry.kind === 'user' && !entry.origin).length + thread.queue.length;

type UserEntry = Extract<Entry, { kind: 'user' }>;
const isImageType = (type: string): type is PictureType => (PICTURE_TYPES as readonly string[]).includes(type);

/** A message as the agent reads it: the words, with what stood beside the field written in. */
export const messageText = (typed: string, beside: Beside, pictured: boolean): string =>
  withClips(withMarks(withPullRequests(withFiles(withPastes(withQuotes(typed, beside.quotes.map((quote) => quote.text)), beside.pastes), beside.files), beside.pulls, typed), beside.marks.map((mark) => mark.words), pictured), beside.clips);

/** Sends what the field holds, and keeps the stash. */
export class ConversationSend {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** Sends the field's text. While something is asked, the text is the answer to it. */
  async submit(inst: Instance, steer: boolean): Promise<void> {
    if (inst.threadId.startsWith('draft-')) return this.host.beginDraft(inst);
    const thread = inst.loaded?.thread;
    if (!thread) return this.host.deps.report(this.host.awayWords(inst) || 'This conversation is still being read');
    // A card its host draws (a secret, a link, a report) is not answered by the field: the text goes as a message.
    const asking = this.host.asks.asked(inst, thread);
    const request = asking && HOST_CARD_KINDS.has(asking.kind) ? undefined : asking;
    this.host.asks.release(inst);
    if (request?.kind === 'question') return this.host.asks.advanceQuestion(inst);
    // Editing a queued message: Return saves the change.
    const edit = inst.editingQueued;
    if (edit) {
      const text = this.host.dock.editedText(inst);
      const had = edit.saved;
      // Counted as saved from here: the message may leave the queue with it before the host's reply is here.
      edit.saved = text;
      try {
        await api.invoke('agent:queue-edit', { threadId: inst.threadId, id: edit.id, text: text.trim() === '' ? null : text });
      } catch (error) {
        edit.saved = had;
        // It left the queue without the edit, which the field gave up meanwhile.
        if (inst.editingQueued !== edit) this.giveBack(inst, text);
        this.host.deps.report(error);
        return;
      }
      if (inst.editingQueued === edit) this.host.dock.leaveQueuedEdit(inst);
      this.host.schedule(inst);
      return;
    }
    // (A refusal takes no pictures: a picture alone is not one.)
    const empty = inst.input.value.trim() === '' && !this.host.attachments.holds(inst, !request);
    if (empty) return;
    if (inst.input.value.length > (inst.loaded?.view.capabilities.limit ?? Infinity)) return;
    const typed = inst.input.value;
    // Commands are the field's own words alone, and never an answer.
    const line = request ? '' : typed.trim();
    // `!command` runs in the conversation's folder; its output waits beside the field for the next message.
    const bang = /^!\s*([\s\S]+)$/.exec(line);
    if (bang) {
      await this.runShell(inst, bang[1]!.trim());
      return;
    }
    // A program that starts a fresh session with the next message (T3 Code's `freshContext`): /clear arms it.
    if (line === '/clear' && inst.loaded?.view.capabilities.fresh === 'next') {
      inst.fresh = true;
      this.host.dock.drawFresh(inst);
      this.takeWords(inst);
      return;
    }
    // Orca's `/compact` is a command on the chat's context, not a message: no bubble; the chat reports when it is done.
    if (inst.images.length === 0 && hostOfConversation(inst.threadId)?.hostId === 'orca' && /^\/compact(?:\s|$)/.test(line)) return this.command(inst, () => api.invoke('agent:send', { threadId: inst.threadId, text: line }));
    // `/clear` elsewhere: a new session; the agent is not told. While the agent works no new session can begin.
    if (line === '/clear') return this.command(inst, () => api.invoke('agent:fresh', { threadId: inst.threadId }));
    // `/branch`: a side conversation that knows this one and is asked what follows the command.
    const side = /^\/branch(?:\s+([\s\S]+))?$/.exec(line);
    // A message, or words in answer to a request. They leave the field at once, with what stands beside it: what is typed
    // meanwhile is the next message's, and a second Return finds nothing to send. Refused, they come back.
    const words = this.takeWords(inst);
    const beside = this.host.attachments.take(inst);
    // A side conversation and a refusal take no pictures: they stay for the next message.
    if ((side || request) && beside.images.length > 0) {
      this.host.attachments.putBack(inst, { ...NOTHING, images: beside.images });
      beside.images = [];
    }
    // Page marks go with the text: what each mark is, plus one picture of the page when the agent accepts pictures and
    // there is room for one more.
    const takesPicture = !side && !request && inst.loaded?.view.capabilities.images === true && beside.images.length < IMAGES_MAX;
    let pending: Sending | null = null;
    const fresh = inst.fresh;
    if (!side && !request) {
      // The bubble is drawn at once, marked as sending: main answers only once the host has taken the message, which for
      // Orca is a full round trip.
      const busy = thread.status === 'working' || thread.status === 'starting' || thread.status === 'waiting';
      const intoTurn = steer && !fresh && inst.loaded?.view.capabilities.steer === true;
      pending = { id: nextSendingId(), words: typed, clips: beside.clips.map(({ kind, label }) => ({ kind, label })), pictures: beside.images.length + (beside.marks.length > 0 && takesPicture ? 1 : 0), queued: busy && !intoTurn, count: sentCount(thread) + inst.sending.length + 1, acked: null, el: null };
      if (fresh) {
        inst.fresh = false;
        this.host.dock.drawFresh(inst);
      }
      inst.following = true;
      inst.sending.push(pending);
      inst.queueSig = '';
      this.host.draw(inst);
    }
    let pictured = false;
    try {
      if (beside.marks.length > 0) {
        const taken = await api.invoke('marks:take', { threadId: inst.threadId }).catch(() => ({ picture: null }));
        if (taken.picture !== null && takesPicture) {
          beside.images = [...beside.images, { mediaType: 'image/jpeg', data: taken.picture, url: `data:image/jpeg;base64,${taken.picture}` }];
          pictured = true;
        }
      }
      const text = messageText(side ? (side[1] ?? '') : typed, beside, pictured);
      if (side) await api.invoke('agent:fork', { threadId: inst.threadId, turnId: null, text, beside: true });
      else if (request) await api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny', text: text.trim() });
      else {
        const images = beside.images.map(({ mediaType, data }) => ({ mediaType, data }));
        await api.invoke('agent:send', { threadId: inst.threadId, text, ...(images.length > 0 ? { images } : {}), ...(steer && !fresh ? { steer: true } : {}), ...(fresh ? { fresh: true } : {}) });
      }
    } catch (error) {
      if (pending) this.untaken(inst, pending);
      if (fresh && !inst.fresh) {
        inst.fresh = true;
        this.host.dock.drawFresh(inst);
      }
      this.giveBack(inst, words, beside);
      this.host.draw(inst);
      this.host.deps.report(error);
      return;
    }
    if (request) inst.following = true;
    if (pending) this.taken(inst, pending);
  }

  /** The message of a turn that failed, sent again as it was, its pictures with it. A second press while it goes does nothing. */
  async again(inst: Instance, entry: UserEntry): Promise<void> {
    const thread = inst.loaded?.thread;
    if (!thread || inst.sending.length > 0) return;
    const shown = clipsOf(entry.text);
    const pending: Sending = { id: nextSendingId(), words: pastesOf(shown.words).words, clips: shown.clips.map(({ kind, label }) => ({ kind, label })), pictures: entry.images.length, queued: false, count: sentCount(thread) + 1, acked: null, el: null };
    inst.following = true;
    inst.sending.push(pending);
    this.host.draw(inst);
    try {
      const images = await Promise.all(entry.images.map((name) => api.invoke('agent:image', { threadId: inst.threadId, name })));
      const read = images.flatMap((image) => (image && isImageType(image.mediaType) ? [{ mediaType: image.mediaType, data: image.data }] : []));
      if (read.length < images.length) throw new Error('A picture of that message could not be read: it was not sent');
      await api.invoke('agent:send', { threadId: inst.threadId, text: entry.text, ...(read.length > 0 ? { images: read } : {}) });
      this.taken(inst, pending);
    } catch (error) {
      this.untaken(inst, pending);
      this.host.draw(inst);
      this.host.deps.report(error);
    }
  }

  /** The host took a message. (Still without an entry once at rest, `pruneSending` removes its bubble.) */
  private taken(inst: Instance, pending: Sending): void {
    pending.acked = Date.now();
    window.clearTimeout(inst.sendingTimer);
    inst.sendingTimer = window.setTimeout(() => this.host.schedule(inst), SENDING_REST_MS + 50);
    this.host.schedule(inst);
  }

  /** The host refused a message: its bubble goes. */
  private untaken(inst: Instance, pending: Sending): void {
    inst.sending = inst.sending.filter((one) => one !== pending);
    pending.el?.remove();
    inst.queueSig = '';
  }

  /** The field's words, taken out of it. */
  private takeWords(inst: Instance): string {
    const words = inst.input.value;
    inst.input.value = '';
    this.host.completion.endCompletion(inst);
    this.host.field.typed(inst);
    return words;
  }

  /** What was refused goes back, before anything typed or put beside the field since. */
  private giveBack(inst: Instance, words: string, beside: Beside = NOTHING): void {
    const now = inst.input.value;
    if (words !== '') inst.input.value = now.trim() === '' ? words : `${words}\n${now}`;
    inst.input.setSelectionRange(inst.input.value.length, inst.input.value.length);
    this.host.attachments.putBack(inst, beside);
    inst.barSig = '';
    this.host.field.typed(inst);
  }

  /** A command of the field's, no message: what stands beside the field stays there. */
  private async command(inst: Instance, act: () => Promise<unknown>): Promise<void> {
    const words = this.takeWords(inst);
    try {
      await act();
    } catch (error) {
      this.giveBack(inst, words);
      this.host.deps.report(error);
    }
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
    if (inst.input.value.trim() !== '') {
      const words = this.takeWords(inst);
      api.invoke('stash:add', { threadId: inst.threadId, text: words }).then(
        (list) => this.stashesAre(list),
        (error: unknown) => {
          this.giveBack(inst, words);
          this.host.deps.report(error);
        },
      );
      inst.input.focus({ preventScroll: true });
      return;
    }
    if (this.host.stashes.length === 1) return void this.restoreStash(inst, this.host.stashes[0]!.id);
    if (this.host.stashes.length > 1) inst.el.querySelector<HTMLButtonElement>('.cv-stash-badge')?.click();
  }

  stashesAre(list: StashEntry[]): void {
    this.host.stashes = list;
    const inst = this.host.drawn;
    if (!inst) return;
    inst.barSig = '';
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
  }

  private async restoreStash(inst: Instance, id: string): Promise<void> {
    try {
      const entry = await api.invoke('stash:take', { id });
      this.stashesAre(await api.invoke('stash:list'));
      if (!entry || !this.host.stands(inst)) return;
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
