// Settings › Passwords, after the logins: saved payment cards (main/cards.ts) and the sites marked Never (no offer to
// save a login there). A card is listed by network, last four digits, expiry and nickname; its full number is shown
// only after authentication (Touch ID, as for copying a password) and hidden again after a while. Mozel never stores a
// security code.

import { cardDigits, expiryWords, readExpiry } from '../../shared/autofill.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import type { CardEntry } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { confirmed, forget, keep } from '../lib/ask.ts';
import { h, icon } from '../lib/dom.ts';

/** How long a revealed number stays shown. */
const SHOWN_MS = 30_000;

let cards: { available: boolean; cards: CardEntry[] } | null = null;
let never: string[] | null = null;
const shown = new Map<string, { number: string; timer: number }>();
const draft = { number: '', name: '', expiry: '', nickname: '' };
let redraw: () => void = () => undefined;
let listening = false;
/** The part as last drawn, so a redraw keeps its scroller's position. */
let holderNow: HTMLElement | null = null;

const scrollerOf = (el: HTMLElement | null): HTMLElement | null => {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
};

async function load(report: (err: unknown) => void): Promise<void> {
  try {
    const [loaded, hosts] = await Promise.all([api.invoke('card:list'), api.invoke('pw:never')]);
    const changed = JSON.stringify(loaded) !== JSON.stringify(cards) || JSON.stringify(hosts.hosts) !== JSON.stringify(never);
    cards = loaded;
    never = hosts.hosts;
    if (changed) redraw();
  } catch (err) {
    cards = { available: false, cards: [] };
    never = [];
    report(err);
  }
}

/** "4242 4242 4242 4242" (American Express groups as 4, 6, 5). */
const grouped = (number: string): string => (number.length === 15 ? `${number.slice(0, 4)} ${number.slice(4, 10)} ${number.slice(10)}` : number.replace(/(\d{4})(?=\d)/g, '$1 '));

/** Redraws a row in place (a number shown or hidden) so nothing else on the page moves. */
function swap(card: CardEntry, report: (err: unknown) => void): void {
  const row = holderNow?.querySelector<HTMLElement>(`.card-row[data-card="${CSS.escape(card.id)}"]`);
  if (row) row.replaceWith(cardRow(card, report));
}

function hide(id: string, report: (err: unknown) => void): void {
  const held = shown.get(id);
  if (!held) return;
  window.clearTimeout(held.timer);
  shown.delete(id);
  const card = cards?.cards.find((c) => c.id === id);
  if (card) swap(card, report);
}

/** The page is left (another page, Settings closed): a number shown after the user proved themselves is not left on it. */
export function hideCardNumbers(): void {
  for (const { timer } of shown.values()) window.clearTimeout(timer);
  shown.clear();
}

function cardRow(card: CardEntry, report: (err: unknown) => void): HTMLElement {
  const open = shown.get(card.id);
  const show = h(
    'button',
    {
      class: 'btn sm ghost',
      title: open ? 'Hide the number' : 'Show the number',
      attrs: { 'aria-label': `${open ? 'Hide' : 'Show'} the number of the ${card.brand} card ending in ${card.last4}` },
      on: {
        click: (event) => {
          if (open) return hide(card.id, report);
          // Where Touch ID is unavailable a confirmation comes first, anchored beside this button.
          const button = event.currentTarget as HTMLElement;
          const anchor = keep(() => button);
          void api
            .invoke('card:reveal', { id: card.id, anchor })
            .then((answer) => {
              if (!answer) return;
              shown.set(card.id, { number: answer.number, timer: window.setTimeout(() => hide(card.id, report), SHOWN_MS) });
              swap(card, report);
            })
            .catch(report)
            .finally(() => forget(anchor));
        },
      },
    },
    open ? 'Hide' : 'Show',
  );
  const remove = h('button', {
    class: 'iconbtn',
    title: 'Remove',
    attrs: { 'aria-label': `Remove the ${card.brand} card ending in ${card.last4}` },
    on: {
      click: (event) => {
        const button = event.currentTarget as HTMLElement;
        void confirmed(destroyQuestion({ icon: 'card', title: 'Remove this card?', detail: [{ site: `${card.brand} •••• ${card.last4}` }], deed: 'Remove Card' }), () => button).then((yes) => {
          if (!yes) return;
          hide(card.id, report);
          void api.invoke('card:remove', { id: card.id }).then(() => load(report)).catch(report);
        });
      },
    },
  });
  remove.append(icon('x', 12));
  const expiry = expiryWords(card.expMonth, card.expYear);
  return h(
    'div',
    { class: 'perm-row card-row', dataset: { card: card.id } },
    h('span', { class: `origin${open ? ' mono' : ''}` }, open ? grouped(open.number) : `${card.brand} •••• ${card.last4}`),
    h('span', { class: 'decisions' }, [expiry ? `Expires ${expiry}` : 'No expiry', card.nickname].filter(Boolean).join(' · ')),
    h('span', { class: 'row-inline' }, show, remove),
  );
}

function addCard(report: (err: unknown) => void, available: boolean): HTMLElement {
  const input = (key: keyof typeof draft, placeholder: string, label: string, mono = false): HTMLInputElement =>
    h('input', {
      class: `field${mono ? ' mono' : ''}`,
      placeholder,
      value: draft[key],
      spellcheck: false,
      attrs: { 'aria-label': label },
      on: {
        input: (ev) => (draft[key] = (ev.target as HTMLInputElement).value),
        keydown: (ev) => {
          if (ev.key === 'Enter' && !ev.isComposing) void save();
        },
      },
    });
  const number = input('number', 'Card number', 'New card: number', true);
  number.inputMode = 'numeric';
  number.autocomplete = 'off';
  const name = input('name', 'Name on card', 'New card: name on the card');
  const expiry = input('expiry', 'MM/YY', 'New card: expiry, month and year', true);
  expiry.style.flex = '0 0 104px';
  const nickname = input('nickname', 'Nickname (optional)', 'New card: nickname, optional');
  const save = async (): Promise<void> => {
    if (draft.number.trim() === '') return number.focus();
    const digits = cardDigits(draft.number);
    if (!digits) {
      report(new Error('That is not a card number'));
      return;
    }
    const when = draft.expiry.trim() ? readExpiry(draft.expiry) : null;
    if (draft.expiry.trim() && !when) {
      report(new Error('Write the expiry as MM/YY'));
      return;
    }
    try {
      await api.invoke('card:save', { number: digits, name: draft.name.trim(), expMonth: when?.month ?? 0, expYear: when?.year ?? 0, nickname: draft.nickname.trim() });
      Object.assign(draft, { number: '', name: '', expiry: '', nickname: '' });
      await load(report);
      redraw();
    } catch (err) {
      report(err);
    }
  };
  return h(
    'div',
    { class: 'stack' },
    h('div', { class: 'row-inline' }, number, expiry),
    h('div', { class: 'row-inline' }, name, nickname),
    h('div', { class: 'row-inline' }, h('button', { class: 'btn primary', disabled: !available, on: { click: () => void save() } }, icon('card', 13), 'Save Card'), h('span', { class: 'hint' }, 'No security code: Mozel never keeps one')),
  );
}

/**
 * The part, rebuilt whenever Settings draws the Passwords page. `rerender` redraws that page (when the lists arrive or
 * change); `report` shows an error.
 */
export function cardsPart(rerender: () => void, report: (err: unknown) => void): HTMLElement {
  redraw = () => {
    const scroller = scrollerOf(holderNow);
    const top = scroller?.scrollTop ?? 0;
    rerender();
    if (scroller) scroller.scrollTop = top;
  };
  if (!listening) {
    listening = true;
    api.on('card:changed', () => void load(report));
    api.on('pw:changed', () => void load(report));
  }
  if (cards === null || never === null) void load(report);
  const list = h('div', { class: 'perm-list' });
  if (!cards) list.append(h('div', { class: 'hint' }, 'Loading…'));
  else if (cards.cards.length === 0) list.append(h('div', { class: 'ext-empty' }, h('div', {}, 'No saved cards.'), h('div', { class: 'small' }, 'Pay on a site and Mozel offers to save the card, or add one here.')));
  else for (const card of cards.cards) list.append(cardRow(card, report));
  const parts: HTMLElement[] = [
    h(
      'section',
      {},
      h(
        'div',
        { class: 'section-head' },
        h('h3', {}, icon('card', 16), 'Cards'),
        h('p', { class: 'sub' }, cards && !cards.available ? 'Encryption is not available on this Mac, so cards cannot be saved.' : 'Kept on this Mac, the number sealed with your Keychain. Filling a card in or showing its number asks for Touch ID first.'),
      ),
      list,
    ),
    h('section', {}, h('div', { class: 'section-head' }, h('h3', {}, icon('plus', 16), 'Add a card')), addCard(report, cards?.available ?? false)),
  ];
  if (never && never.length > 0) {
    const sites = h('div', { class: 'perm-list' });
    for (const host of never) {
      sites.append(
        h(
          'div',
          { class: 'perm-row never-row' },
          h('span', { class: 'origin' }, host),
          h('span', { class: 'decisions' }, 'Not offered for saving'),
          h('span', { class: 'row-inline' }, h('button', { class: 'btn sm ghost', attrs: { 'aria-label': `Offer Again on ${host}` }, on: { click: () => void api.invoke('pw:never-remove', { host }).then(() => load(report)).catch(report) } }, 'Offer Again')),
        ),
      );
    }
    parts.push(h('section', {}, h('div', { class: 'section-head' }, h('h3', {}, icon('key', 16), 'Never saved'), h('p', { class: 'sub' }, 'Sites where you chose Never for This Site.')), sites));
  }
  const holder = h('div', { class: 'stack sections' });
  holder.append(...parts);
  holderNow = holder;
  return holder;
}
