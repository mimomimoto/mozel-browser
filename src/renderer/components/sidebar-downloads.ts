// The downloads list in the left sidebar's footer and its dock button. A list a download opened hides itself a few
// seconds after the last one ended, as in Chrome and Safari.

import type { DownloadInfo } from '../../shared/ipc.ts';
import { countWords } from '../lib/count.ts';
import { api } from '../lib/api.ts';
import { clear, formatBytes, h, icon } from '../lib/dom.ts';
import { downloadsHere, type Store, type UiState } from '../store.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';

/** How long a downloads list opened by a download stays after the last one ended and the pointer left. */
const DOWNLOADS_LINGER_MS = 5000;
const DOWNLOADS_AFTER_LEAVE_MS = 1500;

export class DownloadsList {
  private readonly store: Store;
  private readonly actions: SidebarActions;
  downloadsEl: HTMLElement;
  downloadsBtn: HTMLButtonElement;
  /** What the downloads list shows. Rows are rebuilt only when it changes, so a pressed or focused row stays. */
  private downloadsSig = '';
  /** The countdown that hides a list a download opened, and whether it ended while the user was in it. */
  private downloadsTimer: number | null = null;
  private downloadsHeld = false;
  /** The pointer is in the list, set by its own moves, so a list that opens under a resting pointer is not held open. */
  private downloadsPointer = false;

  constructor(sb: Sidebar) {
    this.store = sb.store;
    this.actions = sb.actions;
    this.downloadsEl = h('div', { class: 'downloads', hidden: true });
    this.downloadsEl.addEventListener('pointermove', () => (this.downloadsPointer = true));
    this.downloadsEl.addEventListener('pointerleave', () => {
      this.downloadsPointer = false;
      this.downloadsLeft();
    });
    this.downloadsEl.addEventListener('focusout', (event) => {
      if (!this.downloadsEl.contains(event.relatedTarget as Node | null)) this.downloadsLeft();
    });
    this.downloadsBtn = h('button', { class: 'iconbtn', title: 'Downloads', on: { click: () => this.toggleDownloads() } }, icon('download'));
  }

  private toggleDownloads(): void {
    // Opened by a press, the list stays until the user closes it.
    this.store.update((s) => ({ downloadsOpen: !s.downloadsOpen, downloadsAuto: false }));
  }

  renderDownloads(state: UiState): void {
    const downloads = downloadsHere(state);
    const active = downloads.filter((d) => d.state === 'progressing').length;
    clear(this.downloadsBtn);
    this.downloadsBtn.appendChild(icon('download'));
    if (active > 0) this.downloadsBtn.appendChild(h('span', { class: 'badge count-n', attrs: { 'aria-hidden': 'true' } }, countWords(active)));
    this.downloadsBtn.classList.toggle('on', state.downloadsOpen);
    this.downloadsEl.hidden = !state.downloadsOpen;
    this.downloadsCountdown(state);
    if (!state.downloadsOpen) return;
    const recent = [...downloads].sort((a, b) => b.startedAt - a.startedAt).slice(0, 8);
    // The sidebar is drawn at every store change (a link under the pointer is one): rows rebuilt each time would take
    // focus off a focused Show and the press off a Cancel.
    const sig = JSON.stringify(recent.map((d) => [d.id, d.filename, d.state, d.receivedBytes, d.totalBytes]));
    if (sig === this.downloadsSig) return;
    this.downloadsSig = sig;
    clear(this.downloadsEl);
    if (recent.length === 0) this.downloadsEl.appendChild(h('div', { class: 'download' }, h('span', { class: 'meta' }, 'No downloads yet')));
    for (const download of recent) this.downloadsEl.appendChild(this.downloadRow(download));
  }

  /**
   * A downloads list opened by a download hides itself about five seconds after its last download ended (completed,
   * failed or cancelled), as in Chrome and Safari. Not while the pointer or focus is in it: then a moment after they
   * leave. A new download stops the countdown; a list the user opened never counts down. It has no open or close animation.
   */
  private downloadsCountdown(state: UiState): void {
    const due = state.downloadsOpen && state.downloadsAuto && !downloadsHere(state).some((d) => d.state === 'progressing');
    if (!due) {
      if (this.downloadsTimer !== null) window.clearTimeout(this.downloadsTimer);
      this.downloadsTimer = null;
      this.downloadsHeld = false;
      return;
    }
    if (this.downloadsTimer === null && !this.downloadsHeld) this.downloadsTimer = window.setTimeout(() => this.downloadsDue(), DOWNLOADS_LINGER_MS);
  }

  private downloadsDue(): void {
    this.downloadsTimer = null;
    const state = this.store.state;
    if (!state.downloadsOpen || !state.downloadsAuto || downloadsHere(state).some((d) => d.state === 'progressing')) return;
    if (this.downloadsPointer || this.downloadsEl.contains(document.activeElement)) {
      this.downloadsHeld = true;
      return;
    }
    this.store.update({ downloadsOpen: false, downloadsAuto: false });
  }

  /** The pointer or focus left the list: if the countdown ended meanwhile, it hides a moment later. */
  private downloadsLeft(): void {
    if (!this.downloadsHeld) return;
    this.downloadsHeld = false;
    if (this.downloadsTimer === null) this.downloadsTimer = window.setTimeout(() => this.downloadsDue(), DOWNLOADS_AFTER_LEAVE_MS);
  }

  private downloadRow(download: DownloadInfo): HTMLElement {
    const percent = download.totalBytes > 0 ? Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100)) : 0;
    const meta =
      download.state === 'progressing'
        ? `${formatBytes(download.receivedBytes)}${download.totalBytes ? ` of ${formatBytes(download.totalBytes)}` : ''}`
        : download.state === 'completed'
          ? formatBytes(download.receivedBytes)
          : download.state;
    // A row of 3 px cells, lit up to the progress (the stylesheet counts the cells).
    const bar = h('i');
    bar.style.setProperty('--done', String((download.state === 'completed' ? 100 : percent) / 100));
    return h(
      'div',
      { class: 'download' },
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'name', title: download.url }, download.filename),
        download.state === 'progressing'
          ? h('button', { class: 'btn sm ghost', on: { click: () => void api.invoke('download:cancel', { id: download.id }).catch(this.actions.report) } }, 'Cancel')
          : download.state === 'completed'
            ? h('button', { class: 'btn sm ghost', on: { click: () => void api.invoke('download:show', { id: download.id }).catch(this.actions.report) } }, 'Show')
            : null,
      ),
      h('div', { class: 'meta' }, meta),
      download.state === 'progressing' ? h('div', { class: 'bar', attrs: { role: 'progressbar', 'aria-label': `Downloading ${download.filename}`, 'aria-valuemin': '0', 'aria-valuemax': '100', ...(download.totalBytes > 0 ? { 'aria-valuenow': String(percent) } : {}) } }, bar) : null,
    );
  }
}
