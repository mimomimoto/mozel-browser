// The cards for what only the user can answer through the host: a secret, a link, a report and a proposal. A card is
// kept across redraws, so what is typed into it stays.

import type { AgentRequest, FeedbackOutline } from '../../shared/agent.ts';
import { secretPrivacyNote } from '../../shared/t3-cards.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import type { Instance } from './conversation-instance.ts';
import { mark, put, proposalHead } from './conversation-kit.ts';
import type { ConversationHost } from './conversation.ts';

/** Makes the host's cards. */
export class ConversationCards {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /**
   * A card for what only the user can answer through the host (T3 Code's secret, link, feedback cards). Secret values go
   * to main once over their own channel (`t3:secret-answer`) and nowhere else: not the draft, history, a toast or the
   * console. Fields are emptied as the answer goes, and the card says Sent, never what was sent.
   */
  hostCard(inst: Instance, request: Extract<AgentRequest, { kind: 'secret' | 'link' | 'feedback' | 'proposal' }>): { id: string; el: HTMLElement; wipe: () => void } {
    const titleId = `cv-hc-${request.id}`;
    const error = h('p', { class: 'cv-hc-error', hidden: true, attrs: { role: 'alert' } });
    const el = h('div', { class: `cv-hc cv-hc-${request.kind}`, dataset: { id: request.id }, attrs: { role: 'group', 'aria-labelledby': titleId } });
    const failed = (err: unknown): void => {
      error.textContent = (err instanceof Error ? err.message : 'Could not answer the request. Try again.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      error.hidden = false;
    };
    // Shown once answered here, until the host's record removes the card.
    const answered = (words: string): void => {
      clear(el);
      el.append(h('p', { class: 'cv-hc-done', attrs: { role: 'status' } }, icon('check', 12), h('span', { id: titleId }, words)));
    };
    if (request.kind === 'secret') {
      const many = request.fields.length > 1 || request.fields[0]?.key !== '';
      const inputs = request.fields.map((field, i) => {
        const input = h('input', {
          class: 'field cv-hc-input',
          type: field.secret ? 'password' : 'text',
          placeholder: field.placeholder,
          spellcheck: false,
          // No autocomplete or password manager may offer to save or fill it.
          attrs: { id: `${titleId}-${i}`, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', ...(many ? {} : { 'aria-labelledby': titleId }) },
        });
        const show = field.secret
          ? h('button', { class: 'iconbtn sm cv-hc-show', type: 'button', title: `Show ${field.label}`, attrs: { 'aria-pressed': 'false', 'aria-controls': `${titleId}-${i}` } }, icon('eye', 13))
          : null;
        show?.addEventListener('mousedown', (event) => event.preventDefault());
        show?.addEventListener('click', () => {
          const shown = input.type === 'password';
          input.type = shown ? 'text' : 'password';
          show.setAttribute('aria-pressed', String(shown));
          show.title = `${shown ? 'Hide' : 'Show'} ${field.label}`;
          show.setAttribute('aria-label', show.title);
          clear(show);
          show.append(icon(shown ? 'eyeoff' : 'eye', 13));
        });
        const row = h('div', { class: 'cv-hc-field' }, input, show);
        return { field, input, show, block: many ? h('div', { class: 'cv-hc-labelled' }, h('label', { class: 'cv-hc-label', attrs: { for: `${titleId}-${i}` } }, field.label), row) : row };
      });
      const save = h('button', { class: 'btn sm primary cv-hc-save', type: 'button', disabled: true }, 'Save Securely');
      const decline = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Decline');
      const ready = (): void => {
        save.disabled = inputs.some((one) => one.input.value.trim() === '');
      };
      let busy = false;
      const send = async (declined: boolean): Promise<void> => {
        if (busy || (!declined && save.disabled)) return;
        busy = true;
        error.hidden = true;
        const values = declined ? null : inputs.map((one) => ({ key: one.field.key, value: one.input.value }));
        // Emptied as the answer goes, so the browser cannot offer to save it.
        for (const one of inputs) {
          one.input.value = '';
          one.input.type = one.field.secret ? 'password' : 'text';
        }
        save.disabled = true;
        decline.disabled = true;
        try {
          await api.invoke('t3:secret-answer', { threadId: inst.threadId, requestId: request.id, values });
        } catch (err) {
          // Not sent: the values go back into their fields for another try; the error text is main's, never the values.
          if (values) values.forEach((one, i) => (inputs[i]!.input.value = one.value));
          busy = false;
          decline.disabled = false;
          ready();
          failed(err);
          return;
        }
        answered(declined ? 'Declined' : 'Sent');
      };
      for (const one of inputs) {
        one.input.addEventListener('input', () => {
          error.hidden = true;
          ready();
        });
        one.input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          void send(false);
        });
      }
      save.addEventListener('click', () => void send(false));
      decline.addEventListener('click', () => void send(true));
      const host = request.page ? new URL(request.page).host : '';
      put(
        el,
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, request.label)),
        request.reason !== '' ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.page
          ? h(
              'div',
              { class: 'cv-hc-page' },
              h('button', { class: 'btn sm', type: 'button', title: `Open ${request.page} in a tab`, on: { click: () => this.host.deps.openLink(request.page!) } }, h('span', {}, `Open ${host}`), icon('external', 12)),
              request.pageShown ? h('p', { class: 'cv-hc-url' }, request.pageShown) : null,
            )
          : null,
        ...inputs.map((one) => one.block),
        error,
        h('p', { class: 'cv-secret-where cv-hc-where' }, icon('lock', 11), h('span', {}, secretPrivacyNote(request))),
        h('div', { class: 'cv-ask-actions' }, save, h('span', { class: 'spacer' }), decline),
      );
      return {
        id: request.id,
        el,
        wipe: () => {
          for (const one of inputs) one.input.value = '';
        },
      };
    }
    if (request.kind === 'proposal') return this.proposalCard(inst, request, el, titleId, error, failed);
    if (request.kind === 'link') {
      const decline = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Decline');
      decline.addEventListener('click', () => {
        decline.disabled = true;
        error.hidden = true;
        api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: 'deny' }).then(
          () => answered('Declined'),
          (err: unknown) => {
            decline.disabled = false;
            failed(err);
          },
        );
      });
      put(
        el,
        h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, request.target === 'a machine' ? 'Link a machine to this environment' : `Link ${request.target} to this environment`)),
        request.reason !== '' ? h('p', { class: 'cv-ask-why', title: 'In the agent’s words' }, request.reason) : null,
        request.access ? h('p', { class: 'cv-hc-note' }, `The agent suggests ${request.access}; the choice is yours.`) : null,
        h('p', { class: 'cv-hc-note' }, request.answerable ? 'The machine, the access and the pairing code are chosen in T3 Code.' : 'Answered in T3 Code: it lets only a session that manages access answer this.'),
        error,
        h('div', { class: 'cv-ask-actions' }, h('button', { class: 'btn sm primary cv-hc-open', type: 'button', on: { click: () => void api.invoke('t3:open').catch((err: unknown) => failed(err)) } }, 'Open T3 Code'), h('span', { class: 'spacer' }), request.answerable ? decline : null),
      );
      return { id: request.id, el, wipe: () => undefined };
    }
    // A report for the T3 Code team: exactly what Send sends, the outline or (when switched on) the conversation's text too.
    let include = false;
    const outlineEl = h('div', { class: 'cv-hc-outline' });
    const drawOutline = (): void => {
      clear(outlineEl);
      const outline: FeedbackOutline | null = include && request.conversation ? request.conversation : request.outline;
      if (!outline) return;
      outlineEl.append(
        h(
          'details',
          { class: 'cv-hc-trace' },
          h('summary', {}, outline.summary),
          h('ol', {}, ...outline.lines.map((line) => h('li', {}, h('span', { class: 'cv-hc-trace-line' }, line.line), line.text !== undefined ? h('p', { class: 'cv-hc-trace-text' }, line.text) : null))),
        ),
      );
    };
    drawOutline();
    const sw = h('button', { class: 'toggle cv-hc-include', type: 'button', attrs: { role: 'switch', 'aria-checked': 'false', 'aria-label': 'Include the conversation' } }, h('span', { class: 'knob' }));
    sw.addEventListener('click', () => {
      include = !include;
      sw.classList.toggle('on', include);
      sw.setAttribute('aria-checked', String(include));
      drawOutline();
    });
    const sendBtn = h('button', { class: 'btn sm primary cv-hc-send', type: 'button' }, 'Send');
    const keep = h('button', { class: 'btn sm ghost cv-hc-decline', type: 'button' }, 'Don’t Send');
    const reply = (send: boolean): void => {
      sendBtn.disabled = true;
      keep.disabled = true;
      error.hidden = true;
      api.invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice: send ? 'allow' : 'deny', ...(send && include ? { option: 'include-conversation' } : {}) }).then(
        () => answered(send ? 'Sent' : 'Not sent'),
        (err: unknown) => {
          sendBtn.disabled = false;
          keep.disabled = false;
          failed(err);
        },
      );
    };
    sendBtn.addEventListener('click', () => reply(true));
    keep.addEventListener('click', () => reply(false));
    put(
      el,
      h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, 'Send this report to the T3 team?')),
      h('p', { class: 'cv-hc-note' }, 'This is everything that leaves your machine. Nothing is sent unless you press Send.'),
      request.conversation ? h('div', { class: 'cv-hc-switch' }, h('span', { class: 'cv-hc-switch-words' }, h('span', {}, 'Include the conversation'), h('span', { class: 'cv-hc-note' }, request.hint)), sw) : null,
      h('dl', { class: 'cv-hc-report' }, ...request.fields.flatMap((field) => [h('dt', {}, field.label), h('dd', {}, field.value)])),
      outlineEl,
      error,
      h('div', { class: 'cv-ask-actions' }, sendBtn, h('span', { class: 'spacer' }), keep),
    );
    return { id: request.id, el, wipe: () => undefined };
  }

  /**
   * A card an Orca bot left in its chat, under the line that announces it: a proposed bot (its name may be changed, then
   * Create Bot), an import (each part may be left out), or an account to connect (Open Orca). Each has Not Now. Presses
   * answer through Orca's own methods.
   */
  private proposalCard(inst: Instance, request: Extract<AgentRequest, { kind: 'proposal' }>, el: HTMLElement, titleId: string, error: HTMLElement, failed: (err: unknown) => void): { id: string; el: HTMLElement; wipe: () => void } {
    const p = request.proposal;
    const nameInput = p.name !== null ? h('input', { class: 'field cv-hc-input cv-pc-name', type: 'text', value: p.name, spellcheck: false, attrs: { id: `${titleId}-name`, autocomplete: 'off', maxlength: '64' } }) : null;
    const kept = new Set(p.items.filter((item) => item.choosable).map((item) => item.index));
    const act = p.act ? h('button', { class: 'btn sm primary cv-pc-act', type: 'button' }) : null;
    const notNow = h('button', { class: 'btn sm ghost cv-pc-not-now', type: 'button' }, 'Not Now');
    const blocked = h('p', { class: 'cv-hc-note cv-pc-blocked', hidden: true, attrs: { role: 'status' } });
    let busy = false;
    const ready = (): void => {
      if (!act) return;
      const name = nameInput?.value.trim() ?? '';
      // The name Orca refused, until it is changed here (Orca's own card asks for another name the same way).
      const taken = p.blocked !== '' && nameInput !== null && name.toLowerCase() === (p.name ?? '').toLowerCase();
      blocked.textContent = taken ? p.blocked : '';
      blocked.hidden = !taken;
      act.textContent = p.of === 'import' ? (kept.size === 1 ? 'Import 1 Item' : `Import ${kept.size} Items`) : (p.act ?? '');
      act.disabled = busy || (nameInput !== null && name === '') || taken || (p.of === 'import' && kept.size === 0);
    };
    const send = (choice: 'allow' | 'deny'): void => {
      if (busy) return;
      busy = true;
      notNow.disabled = true;
      ready();
      error.hidden = true;
      const leaveOut = p.items.filter((item) => item.choosable && !kept.has(item.index)).map((item) => item.index);
      const name = nameInput?.value.trim() ?? '';
      api
        .invoke('agent:answer', { threadId: inst.threadId, requestId: request.id, choice, ...(choice === 'allow' && nameInput && name !== '' ? { name } : {}), ...(choice === 'allow' && leaveOut.length > 0 ? { leaveOut } : {}) })
        .then(
          () => {
            // Shown until Orca's record of the answer removes the card.
            clear(el);
            el.append(h('p', { class: 'cv-hc-done', attrs: { role: 'status' } }, icon('check', 12), h('span', { id: titleId }, choice === 'deny' ? 'Not now' : p.of === 'bot' ? `Creating ${name}…` : 'Sent')));
          },
          (err: unknown) => {
            busy = false;
            notNow.disabled = false;
            ready();
            failed(err);
          },
        );
    };
    act?.addEventListener('click', () => send('allow'));
    notNow.addEventListener('click', () => send('deny'));
    nameInput?.addEventListener('input', () => {
      error.hidden = true;
      ready();
    });
    nameInput?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (act && !act.disabled) send('allow');
    });
    // An import's parts, by group in Orca's words; a part that comes over may be left out (a check box each).
    const groups: HTMLElement[] = [];
    for (const group of [...new Set(p.items.map((item) => item.group))]) {
      const rows = p.items
        .filter((item) => item.group === group)
        .map((item) => {
          const words = h('span', { class: 'cv-pc-item-words' }, h('span', { class: 'cv-pc-item-what' }, item.to !== '' ? `${item.what} → ${item.to}` : item.what), item.why !== '' ? h('span', { class: 'cv-pc-item-why' }, item.why) : null);
          if (!item.choosable) return h('li', { class: 'cv-pc-item' }, words);
          const box = h('input', { type: 'checkbox', checked: true, attrs: { 'aria-label': `Import ${item.what}` } });
          box.addEventListener('change', () => {
            if (box.checked) kept.add(item.index);
            else kept.delete(item.index);
            ready();
          });
          return h('li', { class: 'cv-pc-item' }, h('label', { class: 'cv-pc-item-pick' }, box, words));
        });
      groups.push(h('div', { class: 'cv-pc-group' }, h('p', { class: 'cv-pc-group-head' }, group), h('ul', { class: 'cv-pc-items' }, ...rows)));
    }
    ready();
    put(
      el,
      h('div', { class: 'cv-ask-head' }, mark('waits'), h('strong', { id: titleId }, proposalHead(p))),
      p.says !== '' ? h('p', { class: 'cv-ask-why', title: p.of === 'bot' ? `What it is for, in ${p.from}’s words` : '' }, p.says) : null,
      p.lines.length > 0 ? h('ul', { class: 'cv-pc-lines' }, ...p.lines.map((line) => h('li', {}, line))) : null,
      p.takesOver.length > 0 ? h('p', { class: 'cv-hc-note' }, `Takes over ${p.takesOver.join(', ')}`) : null,
      nameInput ? h('div', { class: 'cv-hc-labelled' }, h('label', { class: 'cv-hc-label', attrs: { for: `${titleId}-name` } }, 'Name'), h('div', { class: 'cv-hc-field' }, nameInput)) : null,
      nameInput ? blocked : null,
      ...groups,
      p.hostOnly !== '' ? h('p', { class: 'cv-hc-note' }, p.hostOnly) : null,
      error,
      h(
        'div',
        { class: 'cv-ask-actions' },
        act,
        // Where only Orca can act, the card offers Open Orca and stays until it is answered.
        act ? null : h('button', { class: 'btn sm primary cv-hc-open', type: 'button', on: { click: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch((err: unknown) => failed(err)) } }, 'Open Orca'),
        h('span', { class: 'spacer' }),
        notNow,
      ),
    );
    return { id: request.id, el, wipe: () => undefined };
  }
}
