// The conversations on this window's stage, each a page of its own that main lays over its pane
// (main/conversation-views.ts). The window's page says where they stand and which one has the keyboard, and asks things
// of them by name (shared/conversation-pane.ts). What they show never comes here.

import type { ConversationAct, ConversationActs, PlacedConversation, StillPane } from '../../shared/conversation-pane.ts';
import { api } from './api.ts';
import { keyboardElsewhere } from './input.ts';
import { prefersReducedMotion } from './motion.ts';

/** How long this page may keep a keyboard nothing in it has: what was pressed or opened takes it meanwhile. */
const BACK_MS = 120;
/** The same for a drawer that is opening: its field takes it once its list is drawn. */
const DRAWER_MS = 1_000;

export class ConversationPanes {
  private told = '[]';
  /** The conversation in front; null while there is none, or a page covers it. */
  private front: string | null = null;
  private pressed = false;
  private notBefore = 0;
  private timer = 0;

  constructor() {
    // The window has the keyboard again, or a press here is over, and nothing in this page has it: it is the conversation's.
    window.addEventListener('pointerdown', () => (this.pressed = true), true);
    for (const type of ['pointerup', 'pointercancel', 'dragend', 'drop'])
      window.addEventListener(type, () => {
        this.pressed = false;
        this.backSoon();
      }, true);
    window.addEventListener('focus', () => this.backSoon());
  }

  private backSoon(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.handKeyboard(false), BACK_MS);
  }

  /** Something here is about to take the keyboard (a drawer that opens): it is not handed to the conversation meanwhile. */
  leaveKeyboard(): void {
    this.notBefore = performance.now() + DRAWER_MS;
  }

  /** The stage measured its panes: where each conversation stands now. */
  place(panes: readonly PlacedConversation[]): void {
    const now = JSON.stringify(panes);
    if (now === this.told) return;
    this.told = now;
    void api.invoke('conversation:place', { panes: [...panes] }).catch(() => undefined);
  }

  /** The stage begins to glide, or stands still again (null). */
  still(panes: readonly StillPane[] | null): void {
    void api.invoke('conversation:still', { panes: panes ? [...panes] : null }).catch(() => undefined);
  }

  /** Which conversation is in front (null: none, or it is covered). Its field takes the keyboard as it comes there. */
  follow(front: string | null): void {
    const taking = front !== this.front;
    this.front = front;
    this.handKeyboard(taking);
  }

  /** Never from where the user is in this page: a field, a drawer, a card, a press that is not over. */
  private handKeyboard(taking: boolean): void {
    if (this.front === null) return;
    const nowhere = document.hasFocus() && !this.pressed && performance.now() >= this.notBefore && (document.activeElement === null || document.activeElement === document.body);
    if ((taking || nowhere) && !keyboardElsewhere('.cv')) this.focus(this.front);
  }

  /** The keyboard goes to a conversation's field. */
  focus(id: string): void {
    // This document would go on naming its last element, and hand it the keyboard when it is back here.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    void api.invoke('conversation:focus', { id }).catch(() => undefined);
  }

  /**
   * A task was started from the home by a press, whose field stands there: the field of the conversation it becomes glides
   * from that place to its own.
   */
  begunAt(from: { left: number; top: number }): void {
    if (!prefersReducedMotion()) void api.invoke('conversation:begun-at', { left: from.left, top: from.top }).catch(() => undefined);
  }

  /** Asks a conversation for something, drawn or not. Undefined where it gave no answer. */
  async ask<K extends ConversationAct>(id: string, act: K, ...args: Parameters<ConversationActs[K]>): Promise<ReturnType<ConversationActs[K]> | undefined> {
    const { value } = await api.invoke('conversation:ask', { id, act, args });
    return value as ReturnType<ConversationActs[K]> | undefined;
  }
}
