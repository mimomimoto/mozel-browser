// Extensions from another browser: what a browser's profile on this Mac has installed, with the ones from the Chrome
// Web Store added in one go. Each one still comes through Mozel's own store flow (main fetches and verifies it, then
// asks with what it can do in front of the user), one after the other; what cannot come says why on its own row. Shown
// in place, as a part of the surface that opened it (under the browser's row in Settings), not as a dialog. What an extension kept in that browser (its settings, sign-ins, data) cannot come, and
// the list says so above its rows.

import type { BookmarkImportResult, BrowserExtension } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

type Step = 'adding' | 'added' | 'declined' | 'failed';

/** An error from main, without the bridge's own words around it. */
function said(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What an import of bookmarks brought, in words for its card or its toast. */
export function bookmarkWords(result: BookmarkImportResult): string {
  if (result.imported === 0 && result.favorites === 0) return 'no new bookmarks: they are here already';
  const parts: string[] = [];
  if (result.imported > 0) parts.push(`${plural(result.imported, 'bookmark')} in${result.folders > 0 ? `, in ${plural(result.folders, 'folder')}` : ''}`);
  if (result.favorites > 0) parts.push(`${plural(result.favorites, 'favorite')}${result.imported > 0 ? '' : ' in'}`);
  let words = parts.join(' and ');
  const names = result.spaces.length > 1 ? `${result.spaces.slice(0, -1).join(', ')} and ${result.spaces.at(-1)!}` : (result.spaces[0] ?? '');
  if (result.spaces.length > 0) words += `; new ${result.spaces.length === 1 ? 'space' : 'spaces'} ${names}`;
  if (result.into) words += `, in a folder named ${result.into}`;
  return words;
}

export class BringExtensions {
  readonly el: HTMLElement;
  readonly browser: string;
  private readonly onClose: () => void;
  private found: BrowserExtension[] | null = null;
  private problem: string | null = null;
  /** The store's ids of what Mozel has already. */
  private have = new Set<string>();
  private readonly steps = new Map<string, { step: Step; words?: string }>();
  private running = false;
  private stopAsked = false;
  private summary = '';
  /** Said when a run ends; one element for the list's life, so that a reader hears it (a new one each draw would not be). */
  private readonly live = h('p', { class: 'bx-summary', attrs: { 'aria-live': 'polite' } });
  /** The list's one action and its Close, kept across draws so that the keyboard stays on them (Add All becomes Stop while a run goes on). */
  private readonly go = h('button', { class: 'btn primary bx-all', type: 'button', on: { click: () => (this.running ? this.stop() : void this.add(this.waiting())) } });
  private readonly close = h(
    'button',
    {
      class: 'iconbtn bx-close',
      type: 'button',
      title: 'Close',
      on: {
        click: () => {
          // A run under way ends after the extension being asked about.
          this.stopAsked = true;
          this.onClose();
        },
      },
    },
    icon('x', 12),
  );

  constructor(browser: string, onClose: () => void) {
    this.browser = browser;
    this.onClose = onClose;
    this.el = h('section', { class: 'bx', dataset: { browser }, attrs: { 'aria-label': `Extensions in ${browser}` } });
    this.draw();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [{ extensions }, installed] = await Promise.all([api.invoke('import:extensions', { browser: this.browser }), api.invoke('ext:list')]);
      this.found = extensions;
      this.have = new Set(installed.flatMap((one) => (one.storeId ? [one.storeId] : [])));
    } catch (err) {
      this.problem = said(err);
    }
    this.draw();
  }

  /** What Add All adds: from the store, turned on there, not in Mozel yet, not tried in this list. */
  private waiting(): BrowserExtension[] {
    return (this.found ?? []).filter((one) => one.store && one.enabled && !this.have.has(one.id) && !this.steps.has(one.id));
  }

  private async add(list: BrowserExtension[]): Promise<void> {
    if (this.running || list.length === 0) return;
    this.running = true;
    this.stopAsked = false;
    this.summary = '';
    let added = 0;
    let tried = 0;
    for (const one of list) {
      if (this.stopAsked) break;
      tried += 1;
      this.steps.set(one.id, { step: 'adding' });
      this.draw();
      try {
        // Fetched and verified by main, then asked about with what it can do; nothing of it runs before the yes.
        const result = await api.invoke('ext:store-install', { id: one.id });
        this.steps.set(one.id, { step: result.added ? 'added' : 'declined' });
        if (result.added) {
          added += 1;
          this.have.add(one.id);
        }
      } catch (err) {
        this.steps.set(one.id, { step: 'failed', words: said(err) });
      }
    }
    this.running = false;
    const failed = [...this.steps.values()].filter((one) => one.step === 'failed').length;
    const left = this.waiting().length;
    this.summary = [`Added ${added} of ${tried}.`, failed > 0 ? `${plural(failed, 'extension')} could not be added: ${failed === 1 ? 'its row says' : 'each row says'} why.` : '', left > 0 ? `${left} not tried yet.` : ''].filter(Boolean).join(' ');
    this.draw();
  }

  private stop(): void {
    this.stopAsked = true;
    this.draw();
  }

  private rowWords(one: BrowserExtension): { words: string; tone: 'quiet' | 'done' | 'problem' } {
    const step = this.steps.get(one.id);
    if (step?.step === 'adding') return { words: 'Adding…', tone: 'quiet' };
    if (step?.step === 'added') return { words: 'Added', tone: 'done' };
    if (step?.step === 'declined') return { words: 'Not added', tone: 'quiet' };
    if (step?.step === 'failed') return { words: step.words ?? 'Could not be added', tone: 'problem' };
    if (this.have.has(one.id)) return { words: 'In Mozel', tone: 'done' };
    if (!one.store) return { words: one.why ?? 'Not from the Chrome Web Store', tone: 'problem' };
    if (!one.enabled) return { words: `Off in ${this.browser}`, tone: 'quiet' };
    return { words: '', tone: 'quiet' };
  }

  private row(one: BrowserExtension): HTMLElement {
    const { words, tone } = this.rowWords(one);
    const offHere = one.store && !one.enabled && !this.have.has(one.id) && !this.steps.has(one.id);
    return h(
      'li',
      { class: `bx-row bx-${tone}`, dataset: { id: one.id, step: this.steps.get(one.id)?.step ?? (this.have.has(one.id) ? 'here' : one.store ? (one.enabled ? 'ready' : 'off') : 'elsewhere') } },
      h('span', { class: 'bx-glyph', attrs: { 'aria-hidden': 'true' } }, one.icon ? h('img', { attrs: { src: one.icon, alt: '', width: '18', height: '18' } }) : icon('puzzle', 14)),
      h('span', { class: 'bx-name', title: one.name }, one.name),
      tone === 'done' ? h('span', { class: 'bx-mark', attrs: { 'aria-hidden': 'true' } }, icon('check', 12)) : null,
      words ? h('span', { class: 'bx-said', title: words }, words) : null,
      offHere ? h('button', { class: 'btn sm bx-one', type: 'button', disabled: this.running, on: { click: () => void this.add([one]) } }, 'Add') : null,
    );
  }

  private draw(): void {
    const head = h('div', { class: 'bx-head' }, h('span', { class: 'bx-title' }, icon('puzzle', 13), `Extensions in ${this.browser}`), this.close);
    const note = h('p', { class: 'bx-note' }, `Each comes from the Chrome Web Store and asks before it is added. What an extension kept in ${this.browser} (its settings, sign-ins and data) stays there: in Mozel it starts fresh.`);
    const live = this.live;
    if (live.textContent !== this.summary) live.textContent = this.summary;
    if (this.problem !== null || this.found === null) {
      this.el.replaceChildren(head, h('p', { class: 'bx-note' }, this.problem ?? `Looking in ${this.browser}…`));
      return;
    }
    if (this.found.length === 0) {
      this.el.replaceChildren(head, h('p', { class: 'bx-note' }, `No extensions were found in ${this.browser}.`));
      return;
    }
    const waiting = this.waiting().length;
    const go = this.go;
    go.className = this.running ? 'btn bx-all' : 'btn primary bx-all';
    go.textContent = this.running ? (this.stopAsked ? 'Stopping…' : 'Stop After This One') : waiting > 0 ? `Add All (${waiting})` : 'Add All';
    go.disabled = this.running ? this.stopAsked : waiting === 0;
    this.el.replaceChildren(head, note, h('ul', { class: 'bx-list' }, ...this.found.map((one) => this.row(one))), h('div', { class: 'bx-foot' }, live, go));
  }
}
