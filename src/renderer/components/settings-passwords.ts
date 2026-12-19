// Settings › Passwords: the saved logins (found, revealed, copied, edited in place, removed) and a new one; the saved
// cards and the sites marked Never follow (components/cards-part.ts).

import type { PasswordEntry } from '../../shared/ipc.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed, forget, keep } from '../lib/ask.ts';
import { h, icon } from '../lib/dom.ts';
import { IS_MAC } from '../lib/platform.ts';
import { cardsPart } from './cards-part.ts';
import { sectionHead } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'render' | 'report' | 'section' | 'settings'>;

export class PasswordsPane {
  private readonly host: Host;
  passwords: { available: boolean; entries: PasswordEntry[] } | null = null;
  private newPassword = { host: '', username: '', password: '' };
  /** A saved login whose site, username and account are being edited: the draft, kept across redraws. */
  private editingPassword: { id: string; host: string; username: string; account: string; focus: 'host' | 'username' | 'account' } | null = null;

  constructor(host: Host) {
    this.host = host;
  }

  /** Main reports the store changed (saved from a page, removed here): re-read when shown. */
  refreshPasswords(): void {
    this.passwords = null;
    if (this.host.section === 'Passwords' && this.host.settings) void this.loadPasswords();
  }

  async loadPasswords(): Promise<void> {
    try {
      const loaded = await api.invoke('pw:list');
      const changed = JSON.stringify(loaded) !== JSON.stringify(this.passwords);
      this.passwords = loaded;
      if (changed && this.host.section === 'Passwords') this.host.render();
    } catch (err) {
      this.passwords = { available: false, entries: [] };
      this.host.report(err);
    }
  }

  passwordsSection(): HTMLElement {
    const pw = this.passwords;
    const list = h('div', { class: 'perm-list' });
    if (!pw) list.appendChild(h('div', { class: 'hint' }, 'Loading…'));
    else if (pw.entries.length === 0) list.appendChild(h('div', { class: 'ext-empty' }, h('div', {}, 'No saved passwords.'), h('div', { class: 'small' }, 'Fill in a login form, then run “Save Password from This Page” (palette or the key chip in the address bar).')));
    else {
      for (const e of pw.entries) {
        if (this.editingPassword?.id === e.id) {
          list.appendChild(this.passwordEditRow(this.editingPassword));
          continue;
        }
        list.appendChild(
          h(
            'div',
            { class: 'perm-row pw-row' },
            h('span', { class: 'origin' }, e.host),
            h(
              'span',
              { class: 'decisions' },
              e.username || h('span', { class: 'pw-unnamed' }, '(no username)'),
              e.account ? h('span', { class: 'pw-account' }, ` · account ${e.account}`) : null,
              h('span', { class: 'when' }, ` · ${new Date(e.updatedAt).toLocaleDateString()}`),
            ),
            h(
              'span',
              { class: 'row-inline' },
              h(
                'button',
                {
                  class: 'iconbtn',
                  title: 'Edit site and username',
                  on: {
                    click: () => {
                      this.editingPassword = { id: e.id, host: e.host, username: e.username, account: e.account ?? '', focus: 'username' };
                      this.host.render();
                    },
                  },
                },
                icon('pencil', 12),
              ),
              h('button', { class: 'btn sm ghost', title: 'Copy username', on: { click: () => void api.invoke('pw:copy', { id: e.id, what: 'username' }).catch(this.host.report) } }, icon('copy', 12), 'Username'),
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  title: 'Copy password',
                  on: {
                    click: (event) => {
                      // Where Touch ID is unavailable, a confirmation comes before the copy, beside this button.
                      const button = event.currentTarget as HTMLElement;
                      const anchor = keep(() => button);
                      void api
                        .invoke('pw:copy', { id: e.id, what: 'password', anchor })
                        .catch(this.host.report)
                        .finally(() => forget(anchor));
                    },
                  },
                },
                icon('copy', 12),
                'Password',
              ),
              h(
                'button',
                {
                  class: 'iconbtn',
                  title: 'Delete',
                  on: {
                    click: (event) => {
                      const button = event.currentTarget as HTMLElement;
                      void confirmed(destroyQuestion({ icon: 'key', title: 'Delete this saved password?', detail: [{ site: e.username || '(no username)' }, ' at ', { site: e.host }], deed: 'Delete Password' }), () => button).then((yes) => {
                        if (yes) void api.invoke('pw:remove', { id: e.id }).then(() => this.loadPasswords()).catch(this.host.report);
                      });
                    },
                  },
                },
                icon('x', 12),
              ),
            ),
          ),
        );
      }
    }
    const host = h('input', { class: 'field', placeholder: 'Site, e.g. github.com', value: this.newPassword.host, spellcheck: false, on: { input: (ev) => (this.newPassword.host = (ev.target as HTMLInputElement).value) } });
    const user = h('input', { class: 'field', placeholder: 'Username or email', value: this.newPassword.username, spellcheck: false, on: { input: (ev) => (this.newPassword.username = (ev.target as HTMLInputElement).value) } });
    const pass = h('input', { class: 'field mono', placeholder: 'Password', value: this.newPassword.password, spellcheck: false, on: { input: (ev) => (this.newPassword.password = (ev.target as HTMLInputElement).value) } });
    pass.type = 'password';
    const add = async () => {
      const { host: hostValue, username, password } = this.newPassword;
      if (!hostValue.trim() || !password) return;
      try {
        await api.invoke('pw:save', { host: hostValue.trim(), username: username.trim(), password });
        this.newPassword = { host: '', username: '', password: '' };
        await this.loadPasswords();
        this.host.render();
      } catch (err) {
        this.host.report(err);
      }
    };
    return h(
      'div',
      { class: 'stack sections' },
      h(
        'section',
        {},
        sectionHead(
          'Saved passwords',
          pw && !pw.available
            ? IS_MAC
              ? 'Encryption is not available on this Mac, so passwords cannot be saved.'
              : 'No system keyring is running (such as GNOME Keyring or KWallet), so Mozel saves no passwords: without one they would be sealed with a key everyone has.'
            : 'Kept on this Mac, encrypted with a key in your Keychain; nothing syncs. On a site with one, the key in the address bar fills it in.',
        ),
        list,
      ),
      h(
        'section',
        {},
        sectionHead('Add a password', 'Or save one from a login form. A CSV exported from the Passwords app or another browser can be imported; delete the file after.'),
        h('div', { class: 'row-inline' }, h('button', { class: 'btn ghost', disabled: !(pw?.available ?? false), on: { click: () => void api.invoke('pw:import-csv').then(() => this.refreshPasswords()).catch(this.host.report) } }, icon('import', 13), 'Import CSV…')),
        h('div', { class: 'row-inline' }, host, user, pass),
        h(
          'div',
          { class: 'row-inline' },
          h('button', { class: 'btn primary', disabled: !(pw?.available ?? false), on: { click: () => void add() } }, icon('key', 13), 'Save'),
          h(
            'button',
            {
              class: 'btn ghost',
              on: {
                click: () => {
                  void api.invoke('pw:generate').then(({ password }) => {
                    this.newPassword.password = password;
                    pass.value = password;
                    pass.type = 'text';
                  });
                },
              },
            },
            'Generate',
          ),
          h('span', { class: 'hint' }, '20 characters, letters, digits and symbols'),
        ),
      ),
    );
  }

  /** A saved login's row while its site, username and account are edited: the password is not touched or revealed. */
  private passwordEditRow(edit: { id: string; host: string; username: string; account: string; focus: 'host' | 'username' | 'account' }): HTMLElement {
    const done = (): void => {
      this.editingPassword = null;
      this.host.render();
    };
    const save = async (): Promise<void> => {
      if (!edit.host.trim()) return;
      try {
        await api.invoke('pw:edit', { id: edit.id, host: edit.host.trim(), username: edit.username.trim(), account: edit.account.trim() });
        this.editingPassword = null;
        await this.loadPasswords();
        this.host.render();
      } catch (err) {
        this.host.report(err);
      }
    };
    const field = (part: 'host' | 'username' | 'account', placeholder: string, label: string): HTMLInputElement => {
      const input = h('input', {
        class: 'field',
        placeholder,
        value: edit[part],
        spellcheck: false,
        attrs: { 'aria-label': label, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off' },
        dataset: { part },
        on: {
          input: (ev) => (edit[part] = (ev.target as HTMLInputElement).value),
          focus: () => (edit.focus = part),
          keydown: (ev) => {
            const key = ev.key;
            if (key === 'Enter') {
              ev.preventDefault();
              void save();
            } else if (key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              done();
            }
          },
        },
      });
      return input;
    };
    const fields = [field('host', 'Site, e.g. github.com', 'Site'), field('username', 'Username or email', 'Username'), field('account', 'Account (optional)', 'Account')];
    const row = h(
      'div',
      { class: 'pw-edit', attrs: { role: 'group', 'aria-label': 'Edit saved password' } },
      ...fields,
      h(
        'span',
        { class: 'row-inline' },
        h('button', { class: 'btn sm ghost', type: 'button', on: { click: done } }, 'Cancel'),
        h('button', { class: 'btn sm primary', type: 'button', on: { click: () => void save() } }, 'Save'),
      ),
    );
    // The focused field keeps focus when the list is redrawn (a save elsewhere redraws it).
    requestAnimationFrame(() => {
      const target = fields.find((f) => f.dataset['part'] === edit.focus);
      if (target && target.isConnected && document.activeElement !== target) {
        target.focus();
        const end = target.value.length;
        target.setSelectionRange(end, end);
      }
    });
    return row;
  }

  /** Saved cards and the sites marked Never, after the logins (components/cards-part.ts). */
  cardsSection(): HTMLElement {
    return cardsPart(() => {
      if (this.host.section === 'Passwords') this.host.render();
    }, this.host.report);
  }
}
