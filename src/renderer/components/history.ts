// HistoryPanel: visited pages grouped by day with a filter, a clear-range chooser and per-entry
// removal; a second tab lists archived tabs (auto-archived after N hours, see Settings › Tabs)
// with restore and remove, and archived quick chats (a press brings one back). A drawer beside the stage: an entry
// opens there.

import type { ArchivedChat, ArchivedTab, HistoryEntry } from '../../shared/ipc.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { displayHost } from '../../shared/url.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { clear, h, icon, relativeTime } from '../lib/dom.ts';
import { emptyPlanet } from '../lib/dots.ts';
import { enter } from '../lib/motion.ts';

export interface HistoryPanelDeps {
  onError: (message: string) => void;
}

type Tab = 'history' | 'archived';

/** "Today", "Yesterday", a weekday within the week, else a date. */
export function dayLabel(timestamp: number, now = Date.now()): string {
  const day = new Date(timestamp);
  const today = new Date(now);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(day)) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return day.toLocaleDateString(undefined, { weekday: 'long' });
  return day.toLocaleDateString(undefined, { year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' });
}

export class HistoryPanel {
  private readonly listEl: HTMLElement;
  private readonly filter: HTMLInputElement;
  private readonly countEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly clearRow: HTMLElement;
  private readonly deps: HistoryPanelDeps;
  private entries: HistoryEntry[] = [];
  private archived: ArchivedTab[] = [];
  private chats: ArchivedChat[] = [];
  private tab: Tab = 'history';
  private queryId = 0;

  constructor(root: HTMLElement, deps: HistoryPanelDeps) {
    this.deps = deps;
    this.filter = h('input', { class: 'field', placeholder: 'Filter', spellcheck: false });
    this.filter.addEventListener('input', () => void this.refresh());
    this.countEl = h('span', { class: 'sub' });
    this.listEl = h('div', { class: 'list-h' });
    this.tabsEl = h('div', { class: 'segmented' });
    this.clearRow = h('div', { class: 'clear-row', hidden: true });
    root.classList.add('panel', 'history');
    root.append(
      h(
        'div',
        { class: 'head' },
        h('h1', {}, 'History'),
        this.tabsEl,
        this.countEl,
        h('span', { class: 'spacer' }),
        this.filter,
        h('button', { class: 'btn ghost', on: { click: () => (this.clearRow.hidden = !this.clearRow.hidden) } }, icon('trash', 14), 'Clear…'),
      ),
      this.clearRow,
      this.listEl,
    );
    this.renderTabs();
  }

  async refresh(): Promise<void> {
    const id = ++this.queryId;
    try {
      const [entries, archived, chats] = await Promise.all([api.invoke('history:search', { query: this.filter.value, limit: 400 }), api.invoke('archive:list'), api.invoke('archive:chats')]);
      if (id !== this.queryId) return;
      this.entries = entries;
      this.archived = archived;
      this.chats = chats;
      this.render();
    } catch (err) {
      this.report(err);
    }
  }

  focus(): void {
    this.filter.focus();
  }

  showArchived(): void {
    this.tab = 'archived';
    this.renderTabs();
    void this.refresh();
  }

  // ----- rendering ----------------------------------------------------------------

  private renderTabs(): void {
    clear(this.tabsEl);
    const tabs: Array<[Tab, string]> = [
      ['history', 'Visited'],
      ['archived', 'Archived'],
    ];
    for (const [tab, label] of tabs) {
      this.tabsEl.appendChild(
        h(
          'button',
          {
            class: `seg${this.tab === tab ? ' on' : ''}`,
            on: {
              click: () => {
                this.tab = tab;
                this.clearRow.hidden = true;
                this.renderTabs();
                this.render();
              },
            },
          },
          label,
        ),
      );
    }
  }

  private render(): void {
    clear(this.listEl);
    this.renderClearRow();
    if (this.tab === 'archived') {
      this.renderArchived();
      return;
    }
    this.countEl.textContent = `${this.entries.length} page${this.entries.length === 1 ? '' : 's'}`;
    if (this.entries.length === 0) {
      this.listEl.appendChild(this.filter.value ? h('div', { class: 'empty-list' }, 'No matches') : h('div', { class: 'empty-list' }, emptyPlanet(), h('div', {}, 'No history yet')));
      return;
    }
    const sorted = [...this.entries].sort((a, b) => b.lastVisit - a.lastVisit);
    let currentDay = '';
    let i = 0;
    for (const entry of sorted) {
      const day = dayLabel(entry.lastVisit);
      if (day !== currentDay) {
        currentDay = day;
        this.listEl.appendChild(h('div', { class: 'day-label' }, icon('calendar', 12), day));
      }
      const row = h(
        'div',
        { class: 'entry', title: entry.url, on: { click: () => void api.invoke('item:open-url', { input: entry.url }).catch(this.report) } },
        h('span', { class: 'ico' }, icon('globe', 14)),
        h('div', { class: 'main' }, h('span', { class: 'title' }, entry.title || displayHost(entry.url)), h('span', { class: 'url' }, displayHost(entry.url))),
        h('span', { class: 'time' }, new Date(entry.lastVisit).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })),
        h(
          'button',
          {
            class: 'iconbtn remove',
            title: 'Remove from history',
            on: {
              click: (event) => {
                event.stopPropagation();
                void api.invoke('history:remove', { url: entry.url }).then(() => this.refresh()).catch(this.report);
              },
            },
          },
          icon('x', 12),
        ),
      );
      if (i < 12) enter(row, i * 8, 4);
      i += 1;
      this.listEl.appendChild(row);
    }
  }

  private renderArchived(): void {
    const query = this.filter.value.trim().toLowerCase();
    const tabs = this.archived.filter((t) => !query || `${t.title} ${t.url}`.toLowerCase().includes(query));
    const chats = this.chats.filter((c) => !query || `${c.title} ${c.lastSaid}`.toLowerCase().includes(query));
    const count = tabs.length + chats.length;
    this.countEl.textContent = `${count} archived`;
    if (count === 0) {
      this.listEl.appendChild(
        h(
          'div',
          { class: 'empty-list' },
          this.filter.value ? null : emptyPlanet(),
          h('div', {}, this.filter.value ? 'No matches' : 'Nothing archived.'),
          h('div', { class: 'small' }, 'Tabs and quick chats you have not looked at for a while land here when “Archive after” is set in Settings › General › Tabs.'),
        ),
      );
      return;
    }
    // Pages and quick chats in one list, the newest first, by the day they went.
    const rows: Array<{ at: number; tab?: ArchivedTab; chat?: ArchivedChat }> = [...tabs.map((tab) => ({ at: tab.archivedAt, tab })), ...chats.map((chat) => ({ at: chat.archivedAt, chat }))].sort((a, b) => b.at - a.at);
    let currentDay = '';
    for (const row of rows) {
      const day = dayLabel(row.at);
      if (day !== currentDay) {
        currentDay = day;
        this.listEl.appendChild(h('div', { class: 'day-label' }, icon('archive', 12), day));
      }
      if (row.chat) {
        this.listEl.appendChild(this.chatRow(row.chat));
        continue;
      }
      const tab = row.tab!;
      const glyph = tab.favicon ? h('img', { attrs: { src: tab.favicon, alt: '' } }) : icon('globe', 14);
      this.listEl.appendChild(
        h(
          'div',
          { class: 'entry', title: tab.url, on: { click: () => void api.invoke('archive:restore', { id: tab.id }).then(() => this.refresh()).catch(this.report) } },
          h('span', { class: 'ico' }, glyph),
          h('div', { class: 'main' }, h('span', { class: 'title' }, tab.title || displayHost(tab.url)), h('span', { class: 'url' }, displayHost(tab.url))),
          h('span', { class: 'time' }, `${relativeTime(tab.archivedAt)} ago`),
          h(
            'button',
            {
              class: 'iconbtn remove',
              title: 'Forget this tab',
              on: {
                click: (event) => {
                  event.stopPropagation();
                  void api.invoke('archive:remove', { id: tab.id }).then(() => this.refresh()).catch(this.report);
                },
              },
            },
            icon('x', 12),
          ),
        ),
      );
    }
  }

  /** A quick chat archived: its figure, its name and what it said last; a press brings it back as a tab, × puts it away. */
  private chatRow(chat: ArchivedChat): HTMLElement {
    return h(
      'div',
      { class: 'entry entry-chat', title: chat.title, on: { click: () => void api.invoke('agent:unsettle', { threadId: chat.threadId }).then(() => this.refresh()).catch(this.report) } },
      h('span', { class: 'ico' }, agentBall({ level: 'lead', tone: null, state: 'still', size: 15, key: chat.taskId })),
      h('div', { class: 'main' }, h('span', { class: 'title' }, chat.title), h('span', { class: 'url' }, chat.lastSaid || 'Quick chat')),
      h('span', { class: 'time' }, `${relativeTime(chat.archivedAt)} ago`),
      h(
        'button',
        {
          class: 'iconbtn remove',
          title: 'Put this chat away',
          on: {
            click: (event) => {
              event.stopPropagation();
              void api.invoke('task:archive', { taskId: chat.taskId }).then(() => this.refresh()).catch(this.report);
            },
          },
        },
        icon('x', 12),
      ),
    );
  }

  private renderClearRow(): void {
    clear(this.clearRow);
    if (this.tab === 'archived') {
      this.clearRow.append(
        h('span', { class: 'sub' }, 'Forget archived tabs:'),
        h('button', { class: 'btn sm', on: { click: (event) => void this.clearArchive(event.currentTarget as HTMLElement) } }, 'All'),
      );
      return;
    }
    const since = (ms: number) => () => void api.invoke('history:clear-range', { sinceMs: Date.now() - ms }).then(() => this.done()).catch(this.report);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    this.clearRow.append(
      h('span', { class: 'sub' }, 'Clear history from:'),
      h('button', { class: 'btn sm', on: { click: since(3_600_000) } }, 'Last hour'),
      h('button', { class: 'btn sm', on: { click: () => void api.invoke('history:clear-range', { sinceMs: startOfToday.getTime() }).then(() => this.done()).catch(this.report) } }, 'Today'),
      h('button', { class: 'btn sm', on: { click: since(7 * 86_400_000) } }, 'Last 7 days'),
      h(
        'button',
        {
          class: 'btn sm ghost',
          on: {
            click: (event) => {
              const button = event.currentTarget as HTMLElement;
              void confirmed(destroyQuestion({ icon: 'history', title: 'Clear all browsing history?', deed: 'Clear History' }), () => button).then((yes) => {
                if (yes) void api.invoke('history:clear').then(() => this.done()).catch(this.report);
              });
            },
          },
        },
        'Everything',
      ),
    );
  }

  private async clearArchive(button: HTMLElement): Promise<void> {
    if (!(await confirmed(destroyQuestion({ icon: 'archive', title: 'Forget every archived tab?', deed: 'Forget All' }), () => button))) return;
    try {
      await api.invoke('archive:remove', { id: null });
      await this.done();
    } catch (err) {
      this.report(err);
    }
  }

  private async done(): Promise<void> {
    this.clearRow.hidden = true;
    await this.refresh();
  }

  private readonly report = (err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    this.deps.onError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  };
}
