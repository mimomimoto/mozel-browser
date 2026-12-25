// The lines above a conversation's field: lent tabs, helpers at work, the queue and a fresh session's notice.
// A line drawn at every redraw is guarded by a signature of what it shows, so its fields and focus stay.

import { pastesOf, withPastes, type AgentThread, type ToolEntry } from '../../shared/agent.ts';
import type { WebItem } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { clipsOf, withClips } from '../../shared/context-clip.ts';
import type { Instance } from './conversation-instance.ts';
import { CLIP_ICON, joinWords, plural, clock, mark } from './conversation-kit.ts';
import type { ConversationHost } from './conversation.ts';

/** The most of a queued message's text drawn (also capped at four lines); the field holds the whole text when edited. */
const QUEUED_WORDS_MAX = 1200;

/** Draws the lines above the field. */
export class ConversationDock {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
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
   * Sub-agents at work in the running turn, one line each above the field: task, step count, start time and Show.
   */
  drawHelpers(inst: Instance, thread: AgentThread): void {
    const turn = thread.turns.find((one) => one.status === 'running');
    const helpers = turn ? thread.entries.filter((entry): entry is ToolEntry => entry.kind === 'tool' && entry.tool === 'agent' && entry.status === 'running' && entry.turn === turn.id) : [];
    const steps = (id: string): number => thread.entries.filter((entry) => entry.kind === 'tool' && entry.parent === id).length;
    const sig = JSON.stringify(helpers.map((helper) => [helper.id, helper.title, steps(helper.id)]));
    if (sig === inst.helpersSig) return;
    inst.helpersSig = sig;
    const active = document.activeElement instanceof HTMLElement && inst.helpersEl.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    clear(inst.helpersEl);
    inst.helpersEl.hidden = helpers.length === 0;
    for (const helper of helpers) {
      const n = steps(helper.id);
      const show = h('button', { class: 'btn sm ghost', type: 'button', title: 'Open its call where it stands in the conversation', dataset: { key: `show-${helper.id}` }, on: { click: () => this.host.transcript.showCall(inst, thread, helper.id) } }, 'Show');
      inst.helpersEl.append(
        h(
          'div',
          { class: 'cv-behind-row cv-helper-row', dataset: { call: helper.id } },
          mark('works', 'At work'),
          h('span', { class: 'cv-helper-title', title: helper.detail || helper.title }, helper.title || 'A helper'),
          h('span', { class: 'cv-behind-since', title: `Began ${new Date(helper.startedAt).toLocaleString()}` }, `${n} ${n === 1 ? 'step' : 'steps'} · since ${clock(helper.startedAt)}`),
          show,
        ),
      );
    }
    if (active !== null) inst.helpersEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
  }

  /** The queue: each message can be edited, sent now, or removed. */
  drawQueue(inst: Instance, thread: AgentThread): void {
    const steer = inst.loaded?.view.capabilities.steer === true;
    const busy = thread.status !== 'idle' && thread.status !== 'failed';
    // The message being edited in the field left the queue meanwhile (sent, or removed elsewhere): an edit not saved
    // stays in the field, after the draft that was set aside for it, and the user is told.
    if (inst.editingQueued && !thread.queue.some((queued) => queued.id === inst.editingQueued?.id)) {
      const text = this.editedText(inst);
      const unsaved = text.trim() !== '' && text !== inst.editingQueued.saved;
      this.leaveQueuedEdit(inst, unsaved);
      if (unsaved) this.host.deps.report('Queued message is no longer queued: your unsaved edit was kept in the field');
    }
    const waiting = inst.sending.filter((one) => one.queued);
    const sig = JSON.stringify([thread.queue, steer, busy, inst.editingQueued?.id ?? '', waiting.map((one) => one.id)]);
    if (sig === inst.queueSig) return;
    inst.queueSig = sig;
    clear(inst.queueEl);
    inst.queueEl.hidden = thread.queue.length === 0 && waiting.length === 0;
    for (const queued of thread.queue) {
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
    // A question has the field: it takes it again at the next draw, and the message stands there once it is answered.
    this.host.asks.leaveQuestion(inst);
    const had = inst.editingQueued;
    // Its chips and pastes stand beside the field as before it was sent (a large paste is not put into the field); the
    // field's own draft is set aside with its chips.
    const parts = clipsOf(queued.text);
    const split = pastesOf(parts.words);
    inst.editingQueued = { id, saved: '', before: had?.before ?? inst.input.value, clips: had?.clips ?? inst.clips, pastes: had?.pastes ?? inst.pastes };
    inst.input.value = split.words;
    inst.clips = parts.clips;
    inst.clipOpen = null;
    inst.pastes = split.pastes;
    inst.pasteOpen = null;
    inst.editingQueued.saved = this.editedText(inst);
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
    this.leaveQueuedEdit(inst);
    this.host.schedule(inst);
    inst.input.focus({ preventScroll: true });
  }

  /** A queued message as it stands in the field while it is edited (a question over it keeps it aside). */
  editedText(inst: Instance): string {
    return withClips(withPastes(inst.qFor === '' ? inst.input.value : inst.qDraft, inst.pastes), inst.clips);
  }

  /** The field holds again what stood there before the edit; with `keep`, the edit's words follow it. */
  leaveQueuedEdit(inst: Instance, keep = false): void {
    const edit = inst.editingQueued;
    if (!edit) return;
    const asked = inst.qFor !== '';
    const words = keep ? joinWords(edit.before, asked ? inst.qDraft : inst.input.value) : edit.before;
    if (asked) inst.qDraft = words;
    else inst.input.value = words;
    inst.clips = keep ? [...edit.clips, ...inst.clips] : edit.clips;
    inst.pastes = keep ? [...edit.pastes, ...inst.pastes] : edit.pastes;
    inst.clipOpen = null;
    inst.pasteOpen = null;
    inst.editingQueued = null;
    inst.queueSig = '';
    inst.barSig = '';
    this.host.attachments.drawPics(inst);
    this.host.field.typed(inst);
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
