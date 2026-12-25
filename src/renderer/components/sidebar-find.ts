// The find bar: find in the page, the terminal or the conversation in front. It lives in the sidebar, or while the
// sidebar is folded in the strip above the stage (`placeFind`), so ⌘F does not unfold it.

import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { pop } from '../lib/motion.ts';
import type { Store } from '../store.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';

export class SidebarFind {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  findBar: HTMLElement;
  private findInput: HTMLInputElement;
  private findCount: HTMLElement;
  findItemId: string | null = null;
  /** Counts what was asked for: an answer that comes late (from tmux) is not shown over a newer one. */
  private finding = 0;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.findInput = h('input', { type: 'text', placeholder: 'Find in page', spellcheck: false });
    this.findInput.addEventListener('input', () => this.find(false));
    this.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.find(true, !event.shiftKey);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.leave();
      }
    });
    this.findCount = h('span', { class: 'count' });
    this.findBar = h(
      'div',
      { class: 'findbar', hidden: true },
      icon('search', 13),
      this.findInput,
      this.findCount,
      h('button', { class: 'iconbtn sm', title: 'Previous match', on: { click: () => this.find(true, false) } }, icon('back', 12)),
      h('button', { class: 'iconbtn sm', title: 'Next match', on: { click: () => this.find(true, true) } }, icon('forward', 12)),
      h('button', { class: 'iconbtn sm', title: 'Close', on: { click: () => this.leave() } }, icon('x', 12)),
    );
  }

  showFind(text?: string): void {
    const active = this.store.activeItem();
    if (active?.kind !== 'web' && active?.kind !== 'terminal' && active?.kind !== 'agent') return;
    this.findItemId = active.id;
    // Opened with words already (the palette found them): search for them.
    if (text !== undefined) this.findInput.value = text;
    this.findInput.placeholder = active.kind === 'terminal' ? 'Find in terminal' : active.kind === 'agent' ? 'Find in conversation' : 'Find in page';
    this.findBar.hidden = false;
    pop(this.findBar);
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value) this.find(false);
  }

  /** Where the find bar lives: in the sidebar, or while it is folded in the strip above the stage (`host`), so ⌘F does not unfold it. */
  placeFind(host: HTMLElement | null): void {
    if (host) {
      if (this.findBar.parentElement !== host) host.appendChild(this.findBar);
    } else if (this.findBar.parentElement !== this.sb.el) this.sb.el.insertBefore(this.findBar, this.sb.spaces.fleetEl);
  }

  /** Whether the find bar is open. */
  findShown(): boolean {
    return !this.findBar.hidden;
  }

  /** Calls `fn` whenever the find bar opens or closes (opening it draws nothing else, so no render would tell). */
  watchFind(fn: (shown: boolean) => void): void {
    new MutationObserver(() => fn(!this.findBar.hidden)).observe(this.findBar, { attributes: true, attributeFilter: ['hidden'] });
  }

  /** Closed by the user: the keyboard goes back to what was searched. */
  private leave(): void {
    this.hideFind();
    this.actions.blurToContent();
  }

  hideFind(): void {
    if (this.findBar.hidden) return;
    this.findBar.hidden = true;
    if (this.findItemId) {
      // A terminal or a conversation searches itself; a web page is searched by the browser.
      if (this.findsHere(this.findItemId)) this.actions.terminalFindClear(this.findItemId);
      else void api.invoke('find:stop', { itemId: this.findItemId, action: 'keepSelection' }).catch(() => undefined);
    }
    this.findCount.textContent = '';
  }

  onFindResult(payload: { itemId: string; activeMatchOrdinal: number; matches: number }): void {
    if (payload.itemId !== this.findItemId || this.findBar.hidden) return;
    this.findCount.textContent = payload.matches === 0 ? 'No matches' : `${payload.activeMatchOrdinal} / ${payload.matches}`;
    this.findCount.classList.toggle('none', payload.matches === 0);
  }

  private findsHere(itemId: string): boolean {
    const kind = this.store.state.snapshot?.items[itemId]?.kind;
    return kind === 'terminal' || kind === 'agent';
  }

  private find(findNext: boolean, forward = true): void {
    if (!this.findItemId) return;
    const text = this.findInput.value;
    if (this.findsHere(this.findItemId)) {
      const mine = (this.finding += 1);
      const show = (result: { matches: number; index: number }): void => {
        if (mine !== this.finding || this.findBar.hidden) return;
        this.findCount.textContent = text === '' ? '' : result.matches === 0 ? 'No matches' : `${result.index} / ${result.matches}`;
        this.findCount.classList.toggle('none', result.matches === 0);
      };
      const result = this.actions.terminalFind(this.findItemId, text, forward, findNext);
      if (result instanceof Promise) void result.then(show, this.actions.report);
      else show(result);
      return;
    }
    if (text === '') {
      void api.invoke('find:stop', { itemId: this.findItemId, action: 'clearSelection' }).catch(() => undefined);
      this.findCount.textContent = '';
      return;
    }
    void api.invoke('find:start', { itemId: this.findItemId, text, forward, findNext }).catch(this.actions.report);
  }
}
