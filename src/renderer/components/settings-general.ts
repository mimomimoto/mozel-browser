// Settings › General: whether Mozel is the default browser and what a link from another app opens in, how tabs
// behave, where downloads and boards are kept, and importing from another browser (bookmarks, history, and the
// extensions a browser has, whose list opens under its row here and under Extensions).

import type { Settings } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { IS_MAC } from '../lib/platform.ts';
import { BringExtensions, bookmarkWords } from './bring-extensions.ts';
import type { FoundBrowser } from '../../shared/first-run.ts';
import { row, sectionHead, segmented, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'aboutPane' | 'body' | 'deps' | 'render' | 'report' | 'save'>;

export class GeneralPane {
  private readonly host: Host;
  /** The browsers found on this Mac, asked when the import section is first drawn. */
  importBrowsers: FoundBrowser[] | null = null;
  private importLooking = false;
  /** An import from a found browser is under way. */
  private importing = false;
  /** The browser whose extensions list is open under its row (kept across redraws). */
  bring: BringExtensions | null = null;
  /**
   * Where the browsers' rows (General) and their extensions row (Extensions) stand: filled in place when the answer
   * arrives, so a field being typed in keeps its text.
   */
  private importRowsEl: HTMLElement | null = null;
  private bringRowEl: HTMLElement | null = null;

  constructor(host: Host) {
    this.host = host;
  }

  // ----- sections -----

  /** General: whether Mozel is the default browser, and what a link from another app opens in (one group). */
  general(settings: Settings): HTMLElement {
    const a = this.host.aboutPane.about;
    const packaged = a?.info.packaged ?? false;
    const make = h(
      'button',
      {
        class: 'btn',
        disabled: !packaged || (a?.defaultBrowser.isDefault ?? false),
        on: {
          click: () =>
            void api
              .invoke('app:default-browser', { set: true })
              .then((r) => {
                if (this.host.aboutPane.about) this.host.aboutPane.about = { ...this.host.aboutPane.about, defaultBrowser: r };
                this.host.render();
              })
              .catch(this.host.report),
        },
      },
      icon('globe', 13),
      a?.defaultBrowser.isDefault ? 'Mozel is the default browser' : 'Make Mozel the default browser',
    );
    const links = segmented(
      [
        { id: 'little', label: 'Little window first', hint: 'The page stays out of your spaces until you press Keep in Mozel; Escape closes it' },
        { id: 'tab', label: 'Straight into a tab', hint: 'The page opens as a tab of the space in front' },
      ] as const,
      settings.externalLinks,
      (id) => void this.host.save({ externalLinks: id }),
    );
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        sectionHead('Default browser', 'Links from other apps open in Mozel, in a little window first or straight in a tab.'),
        row('Default', h('div', { class: 'row-inline' }, make, h('span', { class: 'hint' }, a === null ? 'Asking macOS…' : packaged ? 'macOS asks you to confirm' : 'Needs the packaged app'))),
        row('Links open in', h('div', { class: 'row-inline' }, links, h('span', { class: 'hint' }, settings.externalLinks === 'little' ? 'The little window keeps a page out of your spaces until you keep it' : 'A link becomes a tab at once'))),
      ),
    );
  }

  /** General › Files: where downloads land, whether each asks first, and where boards are kept (with older notes). */
  downloadsSection(settings: Settings): HTMLElement {
    const notesDir = settings.notesDir;
    const folderBtn = h(
      'button',
      { class: 'btn', title: settings.downloadsDir ?? 'System Downloads folder', on: { click: () => void this.pickDownloadsDir() } },
      icon('folder', 13),
      settings.downloadsDir ? settings.downloadsDir.replace(/^\/Users\/[^/]+/, '~') : 'Downloads (system folder)',
    );
    const reset = settings.downloadsDir
      ? h('button', { class: 'btn ghost sm', on: { click: () => void this.host.save({ downloadsDir: null }) } }, 'Use system folder')
      : null;
    return h(
      'section',
      {},
      sectionHead('Files', 'Where downloads land and where boards are kept. With Ask where to save on, every download opens the save dialog first.'),
      row('Downloads', h('div', { class: 'row-inline' }, folderBtn, reset)),
      row('Ask where to save', toggle('', settings.askWhereToSave, (v) => void this.host.save({ askWhereToSave: v }))),
      row(
        'Boards',
        h(
          'div',
          { class: 'row-inline' },
          h(
            'button',
            {
              class: 'btn',
              title: notesDir ?? 'Mozel’s own folder for boards',
              on: {
                click: () =>
                  void api
                    .invoke('notes:pick-dir')
                    .then(({ path }) => {
                      if (path) void this.host.save({ notesDir: path });
                    })
                    .catch(this.host.report),
              },
            },
            icon('folder', 13),
            notesDir ? notesDir.replace(/^\/Users\/[^/]+/, '~') : 'Application Support › Mozel › notes',
          ),
          notesDir ? h('button', { class: 'btn ghost sm', on: { click: () => void this.host.save({ notesDir: null }) } }, 'Use Mozel’s folder') : null,
          h('button', { class: 'btn ghost sm notes-show', title: 'Opens the folder in Finder', on: { click: () => void api.invoke('notes:show').catch(this.host.report) } }, IS_MAC ? 'Show in Finder' : 'Show the folder'),
          h('span', { class: 'hint' }, 'Boards are kept here, as files any app can open'),
        ),
      ),
    );
  }

  private async loadImportBrowsers(): Promise<void> {
    if (this.importLooking) return;
    this.importLooking = true;
    try {
      this.importBrowsers = await api.invoke('import:browsers');
    } catch (err) {
      this.importBrowsers = [];
      this.host.report(err);
    } finally {
      this.importLooking = false;
    }
    this.fillImportRows();
  }

  private fillImportRows(): void {
    if (this.importRowsEl?.isConnected) this.importRowsEl.replaceChildren(...this.importRowParts());
    if (this.bringRowEl?.isConnected) this.bringRowEl.replaceChildren(...this.bringRowParts());
  }

  /** Opens or closes a browser's extensions under its row; focus stays on the pressed button. */
  private toggleBring(browser: string): void {
    this.bring = this.bring?.browser === browser ? null : new BringExtensions(browser, () => this.toggleBring(browser));
    this.fillImportRows();
    this.host.body.querySelector<HTMLButtonElement>(`.imp-ext[data-browser="${CSS.escape(browser)}"]`)?.focus();
  }

  /** The button that opens a browser's extensions (in the import rows and in Settings › Extensions). */
  private bringButton(found: FoundBrowser, named = false): HTMLButtonElement {
    const open = this.bring?.browser === found.browser;
    return h(
      'button',
      { class: `btn imp-ext${open ? ' on' : ''}`, type: 'button', dataset: { browser: found.browser }, attrs: { 'aria-expanded': String(open) }, on: { click: () => this.toggleBring(found.browser) } },
      icon('puzzle', 13),
      `${named ? found.browser : 'Extensions'} (${found.extensions})`,
    );
  }

  /** Settings › Extensions: the browsers found with store extensions, each opening its list here. */
  bringRow(): HTMLElement {
    if (this.importBrowsers === null) void this.loadImportBrowsers();
    this.bringRowEl = h('div', { class: 'imp-browsers' }, ...this.bringRowParts());
    return this.bringRowEl;
  }

  private bringRowParts(): HTMLElement[] {
    const withSome = (this.importBrowsers ?? []).filter((one) => one.extensions > 0);
    if (withSome.length === 0) return [];
    const open = withSome.some((one) => one.browser === this.bring?.browser);
    const line = row('Other browsers', h('div', { class: 'row-inline' }, ...withSome.map((one) => this.bringButton(one, true))));
    return open && this.bring ? [line, this.bring.el] : [line];
  }

  private importRowParts(): HTMLElement[] {
    if (this.importBrowsers === null) return [h('div', { class: 'hint' }, 'Looking on this Mac…')];
    if (this.importBrowsers.length === 0) return [h('div', { class: 'hint' }, 'No Chrome-family browser was found on this Mac. A browser’s “Bookmarks” or “History” file can still be chosen.')];
    const rows: HTMLElement[] = [];
    for (const found of this.importBrowsers) {
      rows.push(
        h(
          'div',
          { class: 'setting-row imp-row', dataset: { browser: found.browser } },
          h('span', { class: 'label' }, found.browser),
          h(
            'div',
            { class: 'row-inline' },
            found.bookmarks ? h('button', { class: 'btn', type: 'button', dataset: { what: 'bookmarks' }, disabled: this.importing, on: { click: () => void this.importFrom(found.browser, 'bookmarks') } }, icon('bookmark', 13), 'Bookmarks') : null,
            found.history ? h('button', { class: 'btn', type: 'button', dataset: { what: 'history' }, disabled: this.importing, on: { click: () => void this.importFrom(found.browser, 'history') } }, icon('history', 13), 'History') : null,
            found.extensions > 0 ? this.bringButton(found) : null,
          ),
        ),
      );
      if (this.bring?.browser === found.browser) rows.push(this.bring.el);
    }
    return rows;
  }

  favoritesSection(): HTMLElement {
    if (this.importBrowsers === null) void this.loadImportBrowsers();
    const rows = h('div', { class: 'imp-browsers' }, ...this.importRowParts());
    this.importRowsEl = rows;
    return h(
      'section',
      {},
      sectionHead('Import from another browser', 'Bookmarks (Arc’s spaces and pinned tabs too), history and extensions from Chrome, Arc, Brave, Edge or Vivaldi, read on this Mac. Duplicates are skipped.'),
      rows,
      h(
        'div',
        { class: 'row-inline' },
        h('button', { class: 'btn', on: { click: () => void this.importFavorites() } }, icon('import', 13), 'Bookmarks File…'),
        h('button', { class: 'btn', on: { click: () => void this.importHistory() } }, icon('history', 13), 'History File…'),
        h('span', { class: 'hint' }, 'A history file brings its last 5000 pages'),
      ),
    );
  }

  /** A browser found on this Mac, imported without a file dialog (as the first-run sheet does). */
  private async importFrom(browser: string, what: 'bookmarks' | 'history'): Promise<void> {
    // A large history takes a moment to copy: a second press would say "nothing new" over what the first brought.
    this.importing = true;
    this.fillImportRows();
    try {
      const result = await api.invoke('setup:import', { browser, what });
      if (what === 'bookmarks') this.host.deps.onError(`From ${browser}: ${bookmarkWords(result)}`);
      else this.host.deps.onError(result.imported === 0 ? `Nothing new to import from ${browser}` : `Imported ${result.imported.toLocaleString('en-US')} page${result.imported === 1 ? '' : 's'} of history from ${browser}`);
    } catch (err) {
      this.host.report(err);
    }
    this.importing = false;
    this.fillImportRows();
    // The rows were drawn anew: the keyboard is back on what was pressed, unless it went elsewhere.
    if (document.activeElement === document.body) this.host.body.querySelector<HTMLButtonElement>(`.imp-row[data-browser="${CSS.escape(browser)}"] [data-what="${what}"]`)?.focus({ preventScroll: true });
  }

  private async importHistory(): Promise<void> {
    try {
      const result = await api.invoke('history:import');
      if (result) this.host.deps.onError(result.imported === 0 ? `Nothing new to import from ${result.browser}` : `Imported ${result.imported} page${result.imported === 1 ? '' : 's'} from ${result.browser}`);
    } catch (err) {
      this.host.report(err);
    }
  }

  private async importFavorites(): Promise<void> {
    try {
      const result = await api.invoke('favorites:import');
      if (result) this.host.deps.onError(`From ${result.browser}: ${bookmarkWords(result)}`);
    } catch (err) {
      this.host.report(err);
    }
  }

  /** General › Tabs: how a start begins, when a web tab goes to the Archive, and a video's own window. */
  tabsSection(settings: Settings): HTMLElement {
    const options = [
      { id: '0', label: 'Never' },
      { id: '12', label: '12 hours' },
      { id: '24', label: '1 day' },
      { id: '168', label: '1 week' },
    ] as const;
    const startup = [
      { id: 'restore', label: 'Restore everything', hint: 'Spaces, tabs, layouts as you left them' },
      { id: 'fresh', label: 'Start fresh', hint: 'Open web tabs go to the Archive; spaces, pinned tabs and favorites stay' },
    ] as const;
    return h(
      'section',
      {},
      sectionHead('Tabs', 'Web tabs left alone for a while move to History › Archived, where they can be brought back. Pinned tabs and splits stay.'),
      row('On start', segmented(startup, settings.startup, (id) => void this.host.save({ startup: id }))),
      row(
        'Archive after',
        segmented(options, String(settings.archiveAfterHours) as (typeof options)[number]['id'], (id) => void this.host.save({ archiveAfterHours: Number(id) })),
      ),
      row(
        'Picture in picture',
        h(
          'div',
          { class: 'row-inline' },
          toggle('', settings.autoPip, (v) => void this.host.save({ autoPip: v })),
          h('span', { class: 'hint' }, 'A video that plays with sound goes into a small window of its own when its tab is left, and back when the tab is in front again'),
        ),
      ),
    );
  }

  private async pickDownloadsDir(): Promise<void> {
    try {
      const { path } = await api.invoke('downloads:pick-dir');
      if (path) await this.host.save({ downloadsDir: path });
    } catch (err) {
      this.host.report(err);
    }
  }
}
