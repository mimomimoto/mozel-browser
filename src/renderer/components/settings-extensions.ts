// Settings › Extensions: the installed extensions (turned off or on, removed, updated), adding one from the Chrome Web
// Store or a folder (with its permissions said first), and those another browser has (a copy of one names that browser
// in place of Mozel's own folder; one used from its unpacked folder shows that folder, as one added by hand does).

import type { ExtensionSummary } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { storeSearchUrl } from '../../shared/webstore.ts';
import { row, sectionHead, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'deps' | 'drawNews' | 'generalPane' | 'render' | 'report' | 'save' | 'section' | 'settings'>;

export class ExtensionsPane {
  private readonly host: Host;
  extensions: ExtensionSummary[] = [];
  private pendingExt: ExtensionSummary | null = null;
  private extBusy = false;

  constructor(host: Host) {
    this.host = host;
  }

  /** Main broadcasts the extension list whenever it changes (add, remove, enable). */
  setExtensions(extensions: ExtensionSummary[]): void {
    this.extensions = extensions;
    if (this.host.section === 'Extensions' && this.host.settings) this.host.drawNews();
  }

  extensionsSection(): HTMLElement {
    const settings = this.host.settings;
    const list = h('div', { class: 'ext-list' });
    if (this.extensions.length === 0 && !this.pendingExt) {
      list.appendChild(
        h('div', { class: 'ext-empty' }, h('div', {}, 'No extensions yet.'), h('div', { class: 'small' }, 'Find one in the Chrome Web Store: its page there gets “Add to Mozel” beside the address.')),
      );
    }
    for (const ext of this.extensions) list.appendChild(this.extensionRow(ext));
    const fromStore = this.extensions.some((ext) => ext.storeId !== null);
    // The store is a site: it opens as a tab and Settings steps aside. Typed words go straight to its search.
    const search = h('input', { class: 'field', placeholder: 'Search the Chrome Web Store…', spellcheck: false, attrs: { 'aria-label': 'Search the Chrome Web Store', autocomplete: 'off', name: 'store-search' } });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.host.deps.openUrl(storeSearchUrl(search.value));
    });
    const storeBtn = h('button', { class: 'btn primary', on: { click: () => this.host.deps.openUrl(storeSearchUrl(search.value)) } }, icon('external', 13), 'Open the Store');
    const addBtn = h('button', { class: 'btn', disabled: this.extBusy, on: { click: () => void this.pickExtension() } }, icon('folder', 13), 'Add unpacked…');
    const updateBtn = h('button', { class: 'btn', disabled: this.extBusy || !fromStore, on: { click: () => void this.checkExtensionUpdates() } }, 'Check for Updates');
    return h(
      'section',
      {},
      sectionHead(
        'Installed extensions',
        'From the Chrome Web Store, a folder or another browser. Scripts in pages, popups, storage, tabs, menus, blocking by rules and downloads work; side panels and Google sign-in do not. None run in private spaces.',
      ),
      h('div', { class: 'row-inline ext-store' }, search, storeBtn),
      this.host.generalPane.bringRow(),
      this.pendingExt ? this.extensionConfirm(this.pendingExt) : null,
      list,
      h('div', { class: 'row-inline' }, addBtn, updateBtn, h('span', { class: 'hint' }, 'An extension can read and change every page its permissions cover. Add only what you trust.')),
      settings
        ? row(
            // Short enough for one line in the label column.
            'Daily updates',
            h(
              'div',
              { class: 'row-inline' },
              toggle('', settings.extensionUpdates, (v) => void this.host.save({ extensionUpdates: v })),
              h('span', { class: 'hint' }, 'Once a day the Store’s extensions’ ids and versions go to Google; a newer one is put in place unless it asks for more'),
            ),
          )
        : null,
    );
  }

  private async checkExtensionUpdates(): Promise<void> {
    this.extBusy = true;
    this.host.render();
    try {
      const { updated } = await api.invoke('ext:update');
      const waiting = this.extensions.filter((ext) => ext.update !== null).length;
      this.host.deps.onError(updated > 0 ? `Updated ${updated} extension${updated === 1 ? '' : 's'}` : waiting > 0 ? 'An update waits for your yes' : 'Every extension is up to date');
    } catch (err) {
      this.host.report(err);
    } finally {
      this.extBusy = false;
      this.host.render();
    }
  }

  private extensionRow(ext: ExtensionSummary): HTMLElement {
    const glyph = ext.icon ? h('img', { attrs: { src: ext.icon, alt: '' } }) : h('span', { class: 'initial' }, ext.name.slice(0, 1).toUpperCase());
    const meta: string[] = [];
    if (ext.version) meta.push(`v${ext.version}`);
    if (ext.manifestVersion) meta.push(`MV${ext.manifestVersion}`);
    if (ext.hasPopup) meta.push('popup');
    const on = toggle('', ext.enabled, (enabled) => void this.extAction(api.invoke('ext:enable', { path: ext.path, enabled })));
    on.setAttribute('aria-label', ext.name);
    return h(
      'div',
      { class: `ext-row${ext.enabled ? '' : ' off'}${ext.error ? ' error' : ''}` },
      h('span', { class: 'glyph' }, glyph),
      h(
        'div',
        { class: 'main' },
        h('div', { class: 'title-row' }, h('span', { class: 'name' }, ext.name), h('span', { class: 'meta' }, meta.join(' · '))),
        ext.description ? h('div', { class: 'desc' }, ext.description) : null,
        h('div', { class: 'perms' }, this.permissionText(ext)),
        ext.missing.length > 0 ? h('div', { class: 'perms' }, `Uses parts of Chrome that Mozel does not have: ${ext.missing.join(', ')}. Some of it will not work.`) : null,
        ext.error ? h('div', { class: 'err' }, icon('alert', 12), ext.error) : null,
        ext.update
          ? h(
              'div',
              { class: 'err ext-update' },
              h('span', {}, `Version ${ext.update.version} asks for more: ${ext.update.more.length > 0 ? ext.update.more.join('; ') : 'new permissions'}.`),
              h('button', { class: 'btn sm', disabled: this.extBusy, on: { click: () => void this.extAction(api.invoke('ext:accept-update', { path: ext.path })) } }, 'Update'),
            )
          : null,
        ext.storeId
          ? h('div', { class: 'path' }, 'From the Chrome Web Store')
          : ext.brought?.copied
            ? h('div', { class: 'path' }, `Copied from ${ext.brought.browser} · Mozel won’t update it`)
            : h('div', { class: 'path', title: ext.path }, ext.path),
      ),
      h('div', { class: 'actions' }, on, h('button', { class: 'iconbtn', title: 'Remove', attrs: { 'aria-label': `Remove ${ext.name}` }, on: { click: () => void this.extAction(api.invoke('ext:remove', { path: ext.path })) } }, icon('x', 12))),
    );
  }

  private extensionConfirm(ext: ExtensionSummary): HTMLElement {
    return h(
      'div',
      { class: 'ext-confirm' },
      h('div', { class: 'title-row' }, h('span', { class: 'name' }, `Add “${ext.name}”?`), h('span', { class: 'meta' }, ext.version ? `v${ext.version}` : '')),
      h('div', { class: 'perms' }, this.permissionText(ext)),
      ext.error ? h('div', { class: 'err' }, icon('alert', 12), ext.error) : null,
      h(
        'div',
        { class: 'row-inline' },
        h(
          'button',
          {
            class: 'btn primary',
            disabled: this.extBusy,
            on: {
              click: () => {
                this.pendingExt = null;
                void this.extAction(api.invoke('ext:add', { path: ext.path }));
              },
            },
          },
          'Add extension',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            on: {
              click: () => {
                this.pendingExt = null;
                this.host.render();
              },
            },
          },
          'Cancel',
        ),
      ),
    );
  }

  /** What an extension can do, in words (shared/webstore.ts), with what its manifest names. */
  private permissionText(ext: ExtensionSummary): string {
    const parts: string[] = [];
    if (ext.can.length > 0) parts.push(ext.can.join('. '));
    if (ext.permissions) parts.push(`Uses: ${ext.permissions}`);
    return parts.length ? parts.join(' · ') : 'Asks for nothing that reaches your pages or your data.';
  }

  private async pickExtension(): Promise<void> {
    this.extBusy = true;
    this.host.render();
    try {
      const { summary } = await api.invoke('ext:pick');
      this.pendingExt = summary;
    } catch (err) {
      this.host.report(err);
    } finally {
      this.extBusy = false;
      this.host.render();
    }
  }

  private async extAction(action: Promise<unknown>): Promise<void> {
    this.extBusy = true;
    this.host.render();
    try {
      await action;
    } catch (err) {
      this.host.report(err);
    } finally {
      this.extBusy = false;
      try {
        this.extensions = await api.invoke('ext:list');
      } catch {
        /* keep the last list */
      }
      this.host.render();
    }
  }
}
