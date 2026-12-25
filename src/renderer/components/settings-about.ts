// Settings › About: the version, updates, the first-run sheet again, and a backup of everything Mozel keeps.

import type { AppInfo, UpdateStatus, Settings } from '../../shared/ipc.ts';
import { updateStatusText } from '../../shared/updates.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { wordmark } from '../lib/brand.ts';
import appIconUrl from '../../../assets/icon.svg';
import { row, sectionHead, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'deps' | 'drawNews' | 'render' | 'report' | 'save' | 'section' | 'settings'>;

export class AboutPane {
  private readonly host: Host;
  /** About: version and default-browser state; null until loaded. */
  about: { info: AppInfo; defaultBrowser: { isDefault: boolean; packaged: boolean } } | null = null;
  private update: UpdateStatus = { phase: 'off' };

  constructor(host: Host) {
    this.host = host;
  }

  /** About › Back up and restore: everything Mozel keeps, as one file. */
  dataSection(): HTMLElement {
    const run = (channel: 'data:export' | 'data:import') => () =>
      void api
        .invoke(channel)
        .then(({ path }) => {
          if (channel === 'data:import' && path) this.host.report(new Error('Relaunching with the restored data…'));
        })
        .catch(this.host.report);
    return h(
      'section',
      {},
      sectionHead('Back up and restore', 'Spaces, tabs, folders, bookmarks, favorites and settings as one file: a backup, or a way to another Mac.'),
      h(
        'div',
        { class: 'row-inline' },
        h('button', { class: 'btn', on: { click: run('data:export') } }, icon('download', 13), 'Back Up…'),
        h('button', { class: 'btn ghost', on: { click: run('data:import') } }, icon('import', 13), 'Restore…'),
        h('span', { class: 'hint' }, 'Restoring asks first, replaces what is here and relaunches. Passwords stay out of the file'),
      ),
    );
  }

  /** Main reports an updater change (checking, downloading, ready, error). */
  onUpdateStatus(status: UpdateStatus): void {
    this.update = status;
    if (this.host.section === 'About' && this.host.settings) this.host.render();
  }

  async loadAbout(): Promise<void> {
    try {
      const [info, defaultBrowser, update] = await Promise.all([api.invoke('app:info'), api.invoke('app:default-browser', { set: false }), api.invoke('update:status')]);
      const same = JSON.stringify([this.about, this.update]) === JSON.stringify([{ info, defaultBrowser }, update]);
      this.about = { info, defaultBrowser };
      this.update = update;
      // About shows the version; General shows whether Mozel is the default browser.
      if (!same && (this.host.section === 'About' || this.host.section === 'General')) this.host.drawNews();
    } catch (err) {
      this.host.report(err);
    }
  }

  aboutSection(settings: Settings): HTMLElement {
    const a = this.about;
    const info = a?.info;
    const update = this.update;
    const updates = settings.updates;
    const updateText = updateStatusText(update, info?.version ?? '');
    const packaged = info?.packaged ?? false;
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        // The app's own icon, as the Dock shows it.
        h('div', { class: 'about-brand' }, h('img', { class: 'about-icon', attrs: { src: appIconUrl, width: '56', height: '56', alt: '', draggable: 'false' } }), wordmark(34)),
        sectionHead(`Mozel ${info?.version ?? ''}`, info ? `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}` : 'Loading…'),
        h('div', { class: 'hint' }, packaged ? 'Packaged app.' : 'Running from source (npm run dev). Signing, default-browser registration and updates need the packaged app: npm run package.'),
        info?.uncleanExit ? h('div', { class: 'hint warn' }, 'The previous run did not quit cleanly. Your state was restored from the last save; the crash log has the details.') : null,
        h(
          'div',
          { class: 'row-inline' },
          h('span', { class: 'hint' }, 'Open source under the MIT License, with third-party software under its own licences.'),
          h('button', { class: 'btn ghost sm about-licences', type: 'button', on: { click: () => void api.invoke('app:show-licences').catch(this.host.report) } }, 'Licences'),
        ),
      ),
      this.host.deps.openSetup
        ? h(
            'section',
            { class: 'st-setup' },
            sectionHead('Setup', 'The sheet of the first start: the look and its colour, what to bring from another browser, the default browser and the hosts.'),
            h('div', { class: 'row-inline' }, h('button', { class: 'btn st-setup-open', type: 'button', on: { click: () => this.host.deps.openSetup?.() } }, 'Show Setup Again')),
          )
        : null,
      h(
        'section',
        {},
        sectionHead('Updates', 'Mozel downloads a new version in the background; you choose when to restart. A run from source contacts nothing.'),
        // Two rows: whether Mozel checks automatically, and the updater's state with the one action for it.
        row(
          'Automatic',
          h('div', { class: 'row-inline' }, toggle('Check for updates automatically', updates.auto, (v) => void this.host.save({ updates: { auto: v } })), h('span', { class: 'hint' }, 'Every six hours')),
        ),
        row(
          'Status',
          h(
            'div',
            { class: 'row-inline' },
            h('span', { class: 'hint status update-status', attrs: { role: 'status' } }, updateText),
            update.phase === 'ready'
              ? h('button', { class: 'btn primary update-install', type: 'button', on: { click: () => void api.invoke('update:install').catch(this.host.report) } }, 'Restart to Update')
              : h('button', { class: 'btn ghost sm update-check', type: 'button', disabled: !(update.phase === 'off' || update.phase === 'idle' || update.phase === 'error'), on: { click: () => void api.invoke('update:check').catch(this.host.report) } }, 'Check Now'),
          ),
        ),
      ),
    );
  }
}
