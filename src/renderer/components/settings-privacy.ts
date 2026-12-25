// Settings › Privacy: trackers and ads, search, clearing browsing data, and what sites may use (the decisions kept per
// site and per kind of link).

import type { ExternalDecision, PermissionDecision, BlockerStatus } from '../../shared/ipc.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { h, icon } from '../lib/dom.ts';
import { row, sectionHead, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'render' | 'report' | 'save' | 'section' | 'settings'>;

export class PrivacyPane {
  private readonly host: Host;
  permissions: { origins: PermissionDecision[]; schemes: ExternalDecision[] } | null = null;
  blocker: BlockerStatus | null = null;
  private clearChoice = { cookies: true, cache: true, storage: true };

  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Search (Settings › Privacy): Google and its suggestions, stated in words, not offered as choices. It is stated here
   * because the text leaves the machine as it is typed.
   */
  private searchSection(): HTMLElement {
    return h(
      'section',
      {},
      sectionHead(
        'Search',
        'Words typed in the address bar or the palette are searched with Google, and go to Google as you type them, for its suggestions. Never from a private space, and never an address.',
      ),
    );
  }

  privacySection(): HTMLElement {
    const nothing = (): boolean => !Object.values(this.clearChoice).some(Boolean);
    const clearNow = h(
      'button',
      {
        class: 'btn',
        disabled: nothing(),
        on: {
          click: () => {
            const choice = { ...this.clearChoice };
            // Sites keep a sign-in in their cookies, some of them in their storage.
            const detail = choice.cookies ? 'You will be signed out of sites.' : choice.storage ? 'You will be signed out of some sites.' : 'You stay signed in.';
            void confirmed(destroyQuestion({ icon: 'trash', title: 'Clear the selected browsing data?', detail, deed: 'Clear Data' }), () => clearNow).then((yes) => {
              if (yes) void api.invoke('privacy:clear', choice).catch(this.host.report);
            });
          },
        },
      },
      icon('trash', 13),
      'Clear now',
    );
    const check = (key: keyof typeof this.clearChoice, label: string) =>
      h(
        'label',
        { class: 'check-row' },
        h('input', {
          type: 'checkbox',
          checked: this.clearChoice[key],
          on: {
            change: (e) => {
              this.clearChoice[key] = (e.target as HTMLInputElement).checked;
              clearNow.disabled = nothing();
            },
          },
        }),
        h('span', {}, label),
      );
    const list = h('div', { class: 'perm-list' });
    const perms = this.permissions;
    if (!perms) list.appendChild(h('div', { class: 'hint' }, 'Loading…'));
    else if (perms.origins.length === 0 && perms.schemes.length === 0) list.appendChild(h('div', { class: 'ext-empty' }, 'No remembered decisions. Sites ask each time.'));
    else {
      const byOrigin = new Map<string, PermissionDecision[]>();
      for (const d of perms.origins) byOrigin.set(d.origin, [...(byOrigin.get(d.origin) ?? []), d]);
      for (const [origin, decisions] of byOrigin) {
        list.appendChild(
          h(
            'div',
            { class: 'perm-row' },
            h('span', { class: 'origin', title: origin }, origin),
            h('span', { class: 'decisions' }, decisions.map((d) => `${d.permission}: ${d.allowed ? 'allowed' : 'blocked'}`).join(' · ')),
            h('button', { class: 'btn sm ghost', attrs: { 'aria-label': `Forget ${origin}` }, on: { click: () => void this.resetOrigin(origin) } }, 'Forget'),
          ),
        );
      }
      for (const s of perms.schemes) {
        list.appendChild(
          h(
            'div',
            { class: 'perm-row' },
            // The site first: a long address must not push its own end out of sight.
            h('span', { class: 'origin', title: s.origin === 'typed' ? '' : s.origin }, s.origin === 'typed' ? 'Links you type' : s.origin),
            h('span', { class: 'decisions' }, `${s.scheme}: links ${s.allowed ? 'always open in the other app' : 'are always blocked'}`),
            h('button', { class: 'btn sm ghost', attrs: { 'aria-label': `Forget ${s.scheme}: links of ${s.origin === 'typed' ? 'what you type' : s.origin}` }, on: { click: () => void this.resetScheme(s.scheme, s.origin) } }, 'Forget'),
          ),
        );
      }
    }
    const settings = this.host.settings!;
    const b = this.blocker;
    const blockerSection = h(
      'section',
      {},
      sectionHead(
        'Trackers and ads',
        'Requests to known tracking and ad hosts are cancelled before they leave this Mac. A site’s info popover counts them and turns blocking off for that site.',
      ),
      row(
        'Block trackers',
        h(
          'div',
          { class: 'row-inline' },
          toggle('', settings.blockTrackers, (v) => void this.host.save({ blockTrackers: v })),
          h('span', { class: 'hint' }, b ? `${b.builtin} hosts on the list${b.blockedTotal === null ? '' : ` · ${b.blockedTotal} requests blocked since start`}` : 'Loading…'),
        ),
      ),
      b && b.allowed.length > 0
        ? row(
            'Allowed sites',
            h(
              'div',
              { class: 'perm-list' },
              ...b.allowed.map((host) =>
                h('div', { class: 'perm-row' }, h('span', { class: 'origin' }, host), h('span', { class: 'decisions' }, 'blocking off'), h('button', { class: 'btn sm ghost', attrs: { 'aria-label': `Block again on ${host}` }, on: { click: () => void this.blockerAction(api.invoke('blocker:allow', { host, allowed: false })) } }, 'Block again')),
              ),
            ),
          )
        : null,
    );
    return h(
      'div',
      { class: 'stack sections' },
      blockerSection,
      this.searchSection(),
      h(
        'section',
        {},
        sectionHead('Clear browsing data', 'Removes what sites stored in the shared web session. Private spaces keep nothing; History has a Clear… of its own.'),
        h('div', { class: 'row-inline' }, check('cookies', 'Cookies and sign-ins'), check('cache', 'Cache'), check('storage', 'Site storage (localStorage, IndexedDB, service workers)')),
        h('div', { class: 'row-inline' }, clearNow),
      ),
      h('section', {}, sectionHead('Site permissions', 'Decisions you asked Mozel to remember (camera, microphone, location, notifications, tabs a page opens by itself, links for other apps). Forget one and the site asks again.'), list),
    );
  }

  async loadBlocker(): Promise<void> {
    try {
      const loaded = await api.invoke('blocker:status');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.blocker);
      this.blocker = loaded;
      if (changed && this.host.section === 'Privacy') this.host.render();
    } catch (err) {
      this.blocker = { enabled: false, builtin: 0, allowed: [], blockedTotal: 0 };
      this.host.report(err);
    }
  }

  private async blockerAction(action: Promise<unknown>): Promise<void> {
    try {
      await action;
    } catch (err) {
      this.host.report(err);
    }
    await this.loadBlocker();
  }

  async loadPermissions(): Promise<void> {
    try {
      const loaded = await api.invoke('privacy:permissions');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.permissions);
      this.permissions = loaded;
      if (changed && this.host.section === 'Privacy') this.host.render();
    } catch (err) {
      this.permissions = { origins: [], schemes: [] };
      this.host.report(err);
    }
  }

  private async resetOrigin(origin: string): Promise<void> {
    try {
      await api.invoke('site:reset', { origin });
      await this.loadPermissions();
    } catch (err) {
      this.host.report(err);
    }
  }

  private async resetScheme(scheme: string, origin: string): Promise<void> {
    try {
      await api.invoke('privacy:reset-scheme', { scheme, origin });
      await this.loadPermissions();
    } catch (err) {
      this.host.report(err);
    }
  }
}
