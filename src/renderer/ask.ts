// The ask page: draws one question at a time in a transparent view above everything else (main/ask-view.ts). Main
// sends what to draw (`ask:show`), the page reports the card's size (`ask:measured`), main sends its position
// (`ask:place`), and the answer goes back (`ask:answer`). The page decides nothing about what a question means.

import './styles/ask.css';
// Imported first: during an input-method composition, keys belong to the input method before any field sees them.
import './lib/composing.ts';
import { deed, wayOut, type AskPlace, type AskShow, type AskWords } from '../shared/ask.ts';
import { api, sayReady } from './lib/api.ts';
import { h, icon } from './lib/dom.ts';
import { markPlatform } from './lib/platform.ts';
import { followGlass } from './lib/glass-page.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();
followGlass();

const root = document.getElementById('ask')!;

interface Shown {
  show: AskShow;
  card: HTMLElement;
  notch: HTMLElement;
  remember: HTMLInputElement | null;
  /** The question's field (a security key's PIN), if it has one. */
  field: HTMLInputElement | null;
  /** The card is placed and open. */
  up: boolean;
  answered: boolean;
}
let shown: Shown | null = null;
let arriving = 0;

const words = (parts: AskWords): Array<Node | string> => parts.map((part) => (typeof part === 'string' ? part : h('span', { class: 'site' }, part.site)));

function build(show: AskShow): Shown {
  const q = show.question;
  const remember = q.remember ? h('input', { type: 'checkbox' }) : null;
  const buttons = q.actions.map((action) =>
    h(
      'button',
      {
        type: 'button',
        class: `btn${action.role === 'go' ? ' primary' : ''}${action.role === 'destroy' ? ' destroy' : ''}`,
        dataset: { role: action.role, action: action.id },
        on: { click: (event) => answer(action, event.detail === 0) },
      },
      action.label,
    ),
  );
  // Rows to choose between (the accounts on a security key): each is its own answer.
  const choices = q.choices?.length
    ? h(
        'div',
        { class: 'choices', role: 'group', attrs: { 'aria-labelledby': 'ask-title' } },
        q.choices.map((choice) =>
          h(
            'button',
            { type: 'button', class: 'choice', dataset: { action: choice.id }, on: { click: (event) => answer(choice, event.detail === 0) } },
            h('span', { class: 'choice-name' }, choice.label),
            choice.detail ? h('span', { class: 'choice-also' }, choice.detail) : null,
          ),
        ),
      )
    : null;
  // A field to type into (a security key's PIN): the go action waits until the field holds its least, and Return in it
  // is that action. Its words leave only with the answer (`answer`), and the field is emptied then.
  const spec = q.field;
  const go = q.actions.find((a) => a.role === 'go') ?? null;
  const goButton = go ? buttons[q.actions.indexOf(go)] ?? null : null;
  const field = spec
    ? h('input', {
        type: spec.secret ? 'password' : 'text',
        class: 'ask-field-input',
        attrs: { 'aria-label': spec.label, placeholder: spec.label, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: String(spec.maxLength), ...(spec.error ? { 'aria-invalid': 'true', 'aria-describedby': 'ask-field-error' } : {}) },
      })
    : null;
  if (field && spec && goButton) {
    const fits = (): boolean => field.value.length >= spec.minLength && field.value.length <= spec.maxLength;
    goButton.disabled = !fits();
    field.addEventListener('input', () => (goButton.disabled = !fits()));
  }
  const fieldRow = field && spec ? h('div', { class: 'ask-field' }, field, spec.error ? h('p', { class: 'ask-field-error', id: 'ask-field-error', role: 'alert' }, spec.error) : null) : null;
  const notch = h('i', { class: 'notch', hidden: true });
  const card = h(
    'div',
    {
      class: `card${show.shape === 'mid' ? ' mid' : ''}`,
      // A question that blocks the window is an alertdialog; an offer or a site's permission request is not.
      role: q.kind === 'offer' || q.kind === 'permission' ? 'dialog' : 'alertdialog',
      attrs: { 'aria-labelledby': 'ask-title', ...(q.detail ? { 'aria-describedby': 'ask-detail' } : {}), ...(show.modal ? { 'aria-modal': 'true' } : {}) },
    },
    notch,
    h(
      'div',
      { class: `head${q.detail || q.note ? '' : ' one'}` },
      h('span', { class: `ico${q.kind === 'destroy' ? ' warm' : ''}` }, icon(q.icon, show.shape === 'mid' ? 17 : 15)),
      h(
        'div',
        { class: 'text' },
        h('h2', { class: 'title', id: 'ask-title' }, words(q.title)),
        q.code !== undefined ? h('pre', { class: 'code' }, q.code) : null,
        q.detail ? h('p', { class: 'detail', id: 'ask-detail' }, words(q.detail)) : null,
        q.note ? h('p', { class: 'note' }, q.note) : null,
      ),
    ),
    choices,
    fieldRow,
    // A long checkbox label ("Always for mailto: from this site") gets its own line above the buttons.
    h('div', { class: `actions${q.remember && q.remember.length > 16 ? ' roomy' : ''}` }, remember ? h('label', { class: 'check' }, remember, q.remember) : null, buttons),
  );
  return { show, card, notch, remember, field, up: false, answered: false };
}

function draw(show: AskShow): void {
  cancelAnimationFrame(arriving);
  const next = build(show);
  shown = next;
  root.removeAttribute('data-open');
  root.toggleAttribute('data-still', show.still);
  root.toggleAttribute('data-light', show.light);
  root.replaceChildren(...(show.modal ? [h('div', { class: 'scrim', on: { mousedown: (event) => onScrim(event) } })] : []), next.card);
  // Layout size (a transform does not change it): main places the view by it.
  void api.invoke('ask:measured', { id: show.id, width: next.card.offsetWidth, height: next.card.offsetHeight }).catch(() => undefined);
}

function place(to: AskPlace): void {
  const current = shown;
  if (!current || current.show.id !== to.id) return;
  const { card, notch } = current;
  if (to.mid) {
    card.style.left = '';
    card.style.top = '';
    notch.hidden = true;
  } else {
    card.style.left = `${to.x}px`;
    card.style.top = `${to.y}px`;
    card.style.setProperty('--ox', `${to.origin.x}px`);
    card.style.setProperty('--oy', `${to.origin.y}px`);
    notch.hidden = to.notch === null;
    if (to.notch) {
      notch.className = `notch ${to.notch.side}`;
      card.style.setProperty('--notch', `${to.notch.at}px`);
    }
  }
  // When the view covers only the card, the shadow fades out before the view's edge (otherwise it ends in a hard line).
  // The card and its notch are never faded.
  const fade = !current.show.modal && !to.mid;
  root.toggleAttribute('data-fade', fade);
  if (fade) {
    const room = (space: number, most: number): string => `${Math.max(0, Math.min(most, space))}px`;
    root.style.setProperty('--fl', room(to.x - 8, 12));
    root.style.setProperty('--ft', room(to.y - 2, 12));
    root.style.setProperty('--fr', room(to.width - to.x - card.offsetWidth - 2, 24));
    root.style.setProperty('--fb', room(to.height - to.y - card.offsetHeight - 2, 28));
  }
  if (!to.arrive || current.up) return;
  current.up = true;
  const role = current.show.focus;
  // A field takes the keyboard first; with rows to choose between, focus starts on the first row.
  if (current.field) current.field.focus({ preventScroll: true });
  else if (role) (card.querySelector<HTMLElement>('.choice') ?? card.querySelector<HTMLElement>(`[data-role="${role}"]`))?.focus({ preventScroll: true });
  if (current.show.still) {
    root.setAttribute('data-open', '');
    return;
  }
  // Two frames: the first paints the card at its start, the second lets it move. The view was just shown, so frames
  // begin only once it is on screen.
  arriving = requestAnimationFrame(() => {
    arriving = requestAnimationFrame(() => {
      if (shown === current && !current.answered) root.setAttribute('data-open', '');
    });
  });
}

function answer(action: { id: string }, byKey: boolean): void {
  const current = shown;
  // Only a placed card can be answered (main takes no answer before).
  if (!current || current.answered || !current.up) return;
  current.answered = true;
  cancelAnimationFrame(arriving);
  // Animates out the way it came, unless answered by keyboard.
  root.toggleAttribute('data-still', byKey);
  root.removeAttribute('data-open');
  // The field's words go with the go action only, and leave the page with it.
  const go = current.show.question.actions.find((a) => a.role === 'go');
  const value = current.field && go?.id === action.id ? current.field.value : undefined;
  if (current.field) current.field.value = '';
  void api.invoke('ask:answer', { id: current.show.id, action: action.id, remember: current.remember?.checked ?? false, byKey, ...(value !== undefined ? { value } : {}) }).catch(() => undefined);
}

function onScrim(event: MouseEvent): void {
  // A press on the scrim is the way out and never takes focus from the card.
  event.preventDefault();
  const out = shown ? wayOut(shown.show.question) : null;
  if (out) answer(out, false);
}

document.addEventListener('keydown', (event) => {
  const current = shown;
  if (!current || current.answered) return;
  const q = current.show.question;
  const targets = [...current.card.querySelectorAll<HTMLElement>('button, input')];
  const index = targets.indexOf(document.activeElement as HTMLElement);
  if (event.key === 'Escape') {
    event.preventDefault();
    const out = wayOut(q);
    if (out) answer(out, true);
    return;
  }
  // Return in the field is the go action, once the field holds enough.
  if (event.key === 'Enter' && current.field && document.activeElement === current.field && !event.isComposing) {
    event.preventDefault();
    const act = deed(q);
    const spec = q.field;
    if (act && spec && current.field.value.length >= spec.minLength) answer(act, true);
    return;
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    const act = deed(q);
    if (act) answer(act, true);
    return;
  }
  if (event.key === 'Tab') {
    // The view holds only the card: Tab cycles inside it.
    event.preventDefault();
    const next = index < 0 ? (event.shiftKey ? targets.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length;
    targets[next]?.focus({ preventScroll: true });
    return;
  }
  // Arrow keys move between choice rows and stay among them.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.classList.contains('choice') && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    const rows = [...current.card.querySelectorAll<HTMLElement>('.choice')];
    const at = rows.indexOf(active);
    rows[Math.min(rows.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus({ preventScroll: true });
    return;
  }
  // In the field the arrows move the caret, not the focus.
  if (index >= 0 && document.activeElement !== current.field && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    event.preventDefault();
    targets[Math.min(targets.length - 1, Math.max(0, index + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus({ preventScroll: true });
  }
});

// Focus came to this view but is on nothing (F6, or a press on the card's background): move it to the question's
// default answer, the way out for a page's request.
function takeKeyboard(): void {
  const current = shown;
  if (!current?.up || current.answered || current.card.contains(document.activeElement)) return;
  const role = current.show.focus ?? 'out';
  (current.field ?? current.card.querySelector<HTMLElement>('.choice') ?? current.card.querySelector<HTMLElement>(`[data-role="${role}"]`) ?? current.card.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
}
window.addEventListener('focus', takeKeyboard);
api.on('ask:focus', takeKeyboard);

api.on('ask:show', (show) => draw(show));
api.on('ask:place', (to) => place(to));
api.on('ask:clear', () => {
  cancelAnimationFrame(arriving);
  shown = null;
  root.removeAttribute('data-open');
  root.replaceChildren();
});
// Main waits for this before it shows anything.
sayReady('ask:ready');
