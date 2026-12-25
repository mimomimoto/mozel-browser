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
type Host = Pick<SettingsPanel, 'body' | 'render' | 'report' | 'section' | 'settings'>;

/** From this many saved logins on, a field over the list finds one (an import brings hundreds). */
const FIND_FROM = 9;

export class PasswordsPane {
  private readonly host: Host;
  /** What is looked for among the saved logins. */
  private find = '';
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
    /** The rows and what each is found by; the one being edited is not among them and stays in sight. */
    const rows: Array<{ el: Element | null; text: string }> = [];
    if (!pw) list.appendChild(h('div', { class: 'hint' }, 'Loading…'));
    else if (pw.entries.length === 0) list.appendChild(h('div', { class: 'ext-empty' }, h('div', {}, 'No saved passwords.'), h('div', { class: 'small' }, 'Fill in a login form, then run “Save Password from This Page” (palette or the key chip in the address bar).')));
    else {
      for (const e of pw.entries) {
        if (this.editingPassword?.id === e.id) {
          list.appendChild(this.passwordEditRow(this.editingPassword));
          continue;
        }
        const whose = `${e.username || '(no username)'} at ${e.host}`;
        list.appendChild(
          h(
            'div',
            { class: 'perm-row pw-row', dataset: { login: e.id } },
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
                  attrs: { 'aria-label': `Edit ${whose}` },
                  on: {
                    click: () => {
                      this.editingPassword = { id: e.id, host: e.host, username: e.username, account: e.account ?? '', focus: 'username' };
                      this.host.render();
                    },
                  },
                },
                icon('pencil', 12),
              ),
              h('button', { class: 'btn sm ghost', title: 'Copy username', attrs: { 'aria-label': `Username of ${whose}: copy` }, on: { click: () => void api.invoke('pw:copy', { id: e.id, what: 'username' }).catch(this.host.report) } }, icon('copy', 12), 'Username'),
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  title: 'Copy password',
                  attrs: { 'aria-label': `Password of ${whose}: copy` },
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
                  attrs: { 'aria-label': `Delete ${whose}` },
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
        rows.push({ el: list.lastElementChild, text: `${e.host} ${e.username} ${e.account ?? ''}`.toLowerCase() });
      }
    }
    const none = h('p', { class: 'sub', hidden: true, attrs: { role: 'status' } });
    const narrow = (): void => {
      const words = this.find.toLowerCase().split(/\s+/).filter(Boolean);
      const lost = rows.filter(({ el, text }) => el?.toggleAttribute('hidden', !words.every((word) => text.includes(word)))).length;
      none.hidden = rows.length === 0 || lost < rows.length;
      none.textContent = none.hidden ? '' : `No saved password matches “${this.find.trim()}”.`;
    };
    const find =
      (pw?.entries.length ?? 0) < FIND_FROM
        ? null
        : h('input', {
            class: 'field sc-filter',
            type: 'text',
            value: this.find,
            placeholder: 'Find a site or a name…',
            spellcheck: false,
            attrs: { 'aria-label': 'Find a saved password', autocomplete: 'off', name: 'password-filter' },
            on: {
              input: (ev) => {
                this.find = (ev.target as HTMLInputElement).value;
                narrow();
              },
            },
          });
    if (find) narrow();
    const field = (part: keyof typeof this.newPassword, placeholder: string, label: string): HTMLInputElement =>
      h('input', {
        class: `field${part === 'password' ? ' mono' : ''}`,
        placeholder,
        value: this.newPassword[part],
        spellcheck: false,
        attrs: { 'aria-label': label },
        on: {
          input: (ev) => (this.newPassword[part] = (ev.target as HTMLInputElement).value),
          keydown: (ev) => {
            if (ev.key === 'Enter' && !ev.isComposing) void add();
          },
        },
      });
    const [host, user, pass] = [field('host', 'Site, e.g. github.com', 'New password: site'), field('username', 'Username or email', 'New password: username or email'), field('password', 'Password', 'New password: password')];
    pass.type = 'password';
    const add = async () => {
      const { host: hostValue, username, password } = this.newPassword;
      // What is missing is asked for by the keyboard standing there.
      if (!hostValue.trim() || !password) return (hostValue.trim() ? pass : host).focus();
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
        find,
        list,
        none,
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
          h('button', { class: 'btn primary', type: 'button', disabled: !(pw?.available ?? false), on: { click: () => void add() } }, icon('key', 13), 'Save'),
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
    // Ended, the keyboard is back on the pencil it began with.
    const back = (): void => this.host.body.querySelector<HTMLElement>(`.pw-row[data-login="${CSS.escape(edit.id)}"] .iconbtn`)?.focus({ preventScroll: true });
    const done = (): void => {
      this.editingPassword = null;
      this.host.render();
      back();
    };
    const save = async (): Promise<void> => {
      if (!edit.host.trim()) return;
      try {
        await api.invoke('pw:edit', { id: edit.id, host: edit.host.trim(), username: edit.username.trim(), account: edit.account.trim() });
        this.editingPassword = null;
        await this.loadPasswords();
        this.host.render();
        back();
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
