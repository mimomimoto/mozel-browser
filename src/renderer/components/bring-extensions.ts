// Extensions from another browser: what a browser profile on this Mac has installed, with the Chrome Web Store ones
// added in one go. Each still goes through Mozel's own store flow (main fetches and verifies it, then asks the user
// with its permissions), one after another. One from elsewhere (another store, its own address, a policy) or loaded
// unpacked has an Add of its own: main copies the folder that browser installed, or uses the unpacked folder in place,
// and asks the same way; Mozel never updates it, and its row says where it comes from. Add All leaves those out: their
// files carry no signature Mozel can check, so each is the user's own choice. One that cannot come says why on its row.
// Shown inline under the browser's row in Settings, not as a dialog. An extension's data in that browser (settings,
// sign-ins) cannot come, and the list says so above its rows.

import type { BookmarkImportResult, BrowserExtension } from '../../shared/ipc.ts';
import { api, errorWords } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';

type Step = 'adding' | 'added' | 'declined' | 'failed';

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A bookmark import's result, in words for its card or toast. */
export function bookmarkWords(result: BookmarkImportResult): string {
  // The browser holds more than one import takes: those stay there, and that is said.
  const over = result.over > 0 ? `; ${plural(result.over, 'more bookmark')} left out, past the first 5,000` : '';
  if (result.imported === 0 && result.favorites === 0) return `no new bookmarks: they are here already${over}`;
  const parts: string[] = [];
  if (result.imported > 0) parts.push(`${plural(result.imported, 'bookmark')} in${result.folders > 0 ? `, in ${plural(result.folders, 'folder')}` : ''}`);
  if (result.favorites > 0) parts.push(`${plural(result.favorites, 'favorite')}${result.imported > 0 ? '' : ' in'}`);
  let words = parts.join(' and ');
  const names = result.spaces.length > 1 ? `${result.spaces.slice(0, -1).join(', ')} and ${result.spaces.at(-1)!}` : (result.spaces[0] ?? '');
  if (result.spaces.length > 0) words += `; new ${result.spaces.length === 1 ? 'space' : 'spaces'} ${names}`;
  if (result.into) words += `, in a folder named ${result.into}`;
  return words + over;
}

export class BringExtensions {
  readonly el: HTMLElement;
  readonly browser: string;
  private readonly onClose: () => void;
  private found: BrowserExtension[] | null = null;
  private problem: string | null = null;
  /** Ids of the extensions Mozel already has: from the store, brought over, or loaded under them. */
  private have = new Set<string>();
  private readonly steps = new Map<string, { step: Step; words?: string }>();
  private running = false;
  private stopAsked = false;
  private summary = '';
  /** Announced when a run ends; one element for the list's lifetime so screen readers hear it (a new one per draw would not be). */
  private readonly live = h('p', { class: 'bx-summary', attrs: { 'aria-live': 'polite' } });
  /** The list's action and its Close, kept across draws so focus stays on them (Add All becomes Stop during a run). */
  private readonly go = h('button', { class: 'btn primary bx-all', type: 'button', on: { click: () => (this.running ? this.stop() : void this.add(this.waiting())) } });
  private readonly close = h(
    'button',
    {
      class: 'iconbtn bx-close',
      type: 'button',
      title: 'Close',
      on: {
        click: () => {
          // A running import stops after the current extension.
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
      this.have = new Set(installed.flatMap((one) => [one.storeId, one.brought?.id, one.id].filter((id): id is string => typeof id === 'string')));
    } catch (err) {
      this.problem = errorWords(err);
    }
    this.draw();
  }

  /** What Add All adds: from the store, enabled there, not in Mozel yet, not tried in this list. */
  private waiting(): BrowserExtension[] {
    return (this.found ?? []).filter((one) => one.way === 'store' && one.enabled && !this.have.has(one.id) && !this.steps.has(one.id));
  }

  /** Whether a row offers an Add of its own: from the store but off in that browser, or a copy or a folder. */
  private addsAlone(one: BrowserExtension): boolean {
    if (this.have.has(one.id) || this.steps.has(one.id)) return false;
    return one.way === 'copy' || one.way === 'folder' || (one.way === 'store' && !one.enabled);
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
        // Fetched and verified by main (or copied, or found in its folder), then confirmed with its permissions; nothing
        // of it runs before the yes.
        const result = one.way === 'store' ? await api.invoke('ext:store-install', { id: one.id }) : await api.invoke('ext:bring', { browser: this.browser, id: one.id });
        this.steps.set(one.id, { step: result.added ? 'added' : 'declined' });
        if (result.added) {
          added += 1;
          this.have.add(one.id);
        }
      } catch (err) {
        this.steps.set(one.id, { step: 'failed', words: errorWords(err) });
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
    if (one.way === null) return { words: one.why ?? 'Not from the Chrome Web Store', tone: 'problem' };
    if (one.way === 'store' && !one.enabled) return { words: `Off in ${this.browser}`, tone: 'quiet' };
    return { words: '', tone: 'quiet' };
  }

  private row(one: BrowserExtension): HTMLElement {
    const { words, tone } = this.rowWords(one);
    const here = this.have.has(one.id);
    const ready = one.way === 'store' ? (one.enabled ? 'ready' : 'off') : one.way ? 'alone' : 'elsewhere';
    return h(
      'li',
      { class: `bx-row bx-${tone}`, dataset: { id: one.id, way: one.way ?? 'none', step: this.steps.get(one.id)?.step ?? (here ? 'here' : ready) } },
      h('span', { class: 'bx-glyph', attrs: { 'aria-hidden': 'true' } }, one.icon ? h('img', { attrs: { src: one.icon, alt: '', width: '18', height: '18' } }) : icon('puzzle', 14)),
      // A copy or a folder says on a quieter line under its name where it comes from, and that Mozel won't update it.
      h('span', { class: 'bx-text' }, h('span', { class: 'bx-name', title: one.name }, one.name), one.from ? h('span', { class: 'bx-from' }, one.from) : null),
      tone === 'done' ? h('span', { class: 'bx-mark', attrs: { 'aria-hidden': 'true' } }, icon('check', 12)) : null,
      words ? h('span', { class: 'bx-said', title: words }, words) : null,
      this.addsAlone(one) ? h('button', { class: 'btn sm bx-one', type: 'button', disabled: this.running, attrs: { 'aria-label': `Add ${one.name}` }, on: { click: () => void this.add([one]) } }, 'Add') : null,
    );
  }

  private draw(): void {
    const head = h('div', { class: 'bx-head' }, h('span', { class: 'bx-title' }, icon('puzzle', 13), `Extensions in ${this.browser}`), this.close);
    const kept = `What an extension kept in ${this.browser} (its settings, sign-ins and data) stays there: in Mozel it starts fresh.`;
    const others = (this.found ?? []).some((one) => one.way === 'copy' || one.way === 'folder');
    const note = h(
      'p',
      { class: 'bx-note' },
      others
        ? `Each asks before it is added. Add All brings those from the Chrome Web Store; add the others one at a time: Mozel won’t update them. ${kept}`
        : `Each comes from the Chrome Web Store and asks before it is added. ${kept}`,
    );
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
