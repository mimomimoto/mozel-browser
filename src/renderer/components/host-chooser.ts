// The right sidebar's chooser: in the place of its list, everything a host holds (its projects with their conversations,
// those of no project, Orca's bots), each with a tick for whether it stands in Mozel. A tick takes effect at once, in
// Mozel alone: its host is told nothing (`hosts:take`, main/app/host-list.ts). Done, or Escape, gives the list back.

import type { AgentHostCard } from '../../shared/agent-hosts.ts';
import { offerFor, standing, type HostOffer, type HostTake, type OfferedChat } from '../../shared/host-offer.ts';
import type { ProjectIcons } from '../../shared/project-icons.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h, icon, relativeTime } from '../lib/dom.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { kindSign } from './host-dividers.ts';

interface HostChooserOptions {
  /** The projects' column of the right sidebar: what it holds steps aside while the chooser is there. */
  place: HTMLElement;
  card: AgentHostCard;
  icons: () => ProjectIcons;
  /** Where focus returns when it closes. */
  back: () => HTMLElement | null;
  closed: () => void;
}

type Tick = 'all' | 'some' | 'none';

let open: { close: () => void } | null = null;

export function openHostChooser(options: HostChooserOptions): void {
  open?.close();
  const { place, card } = options;
  let offer: HostOffer | null = null;
  let said = '';
  const unfolded = new Set<string>();

  const done = h('button', { class: 'btn sm primary hch-done', type: 'button', title: 'Back to the list', on: { click: () => close() } }, 'Done');
  const find = h('input', { class: 'pr-search-input', type: 'search', placeholder: `Search ${card.name}`, spellcheck: false, attrs: { 'aria-label': `Search ${card.name}`, autocomplete: 'off' } });
  const saidEl = h('p', { class: 'hch-said', attrs: { role: 'status' } });
  const list = h('div', { class: 'hch-list' });
  const el = h(
    'section',
    { class: 'hch', attrs: { 'aria-label': `What stands in Mozel from ${card.name}` } },
    h('div', { class: 'hch-top' }, card.mark ? h('img', { class: 'hch-mark', attrs: { src: card.mark, alt: '', width: '16', height: '16', draggable: 'false' } }) : null, h('h2', { class: 'hch-head' }, `From ${card.name}`), done),
    h('div', { class: 'pr-search hch-search', attrs: { role: 'search' } }, find, icon('search', 14)),
    saidEl,
    list,
  );

  const choose = async (take: HostTake): Promise<void> => {
    try {
      offer = await api.invoke('hosts:take', take);
      said = '';
    } catch (error) {
      said = errorWords(error);
    }
    draw();
  };

  /** One thing with its tick: a press takes it in, or out again when all of it stands here. */
  const row = (key: string, cls: string, name: string, tick: Tick, take: (on: boolean) => HostTake, lead: Element, trail: string, says: string): HTMLElement =>
    h(
      'button',
      {
        class: `hch-row ${cls}`,
        type: 'button',
        title: says,
        dataset: { key },
        attrs: { role: 'checkbox', 'aria-checked': tick === 'all' ? 'true' : tick === 'some' ? 'mixed' : 'false' },
        on: { click: () => void choose(take(tick !== 'all')) },
      },
      h('span', { class: 'hch-tick', attrs: { 'aria-hidden': 'true' } }, tick === 'all' ? icon('check', 10) : tick === 'some' ? icon('minus', 10) : null),
      h('span', { class: 'ico', attrs: { 'aria-hidden': 'true' } }, lead),
      h('span', { class: 'label' }, name),
      trail !== '' ? h('span', { class: 'hch-trail' }, trail) : null,
    );
  const chatRow = (chat: OfferedChat, nested: boolean): HTMLElement =>
    row(`chat:${chat.threadId}`, `hch-chat${nested ? ' nested' : ''}${chat.open ? '' : ' settled'}`, chat.title, chat.here ? 'all' : 'none', (on) => ({ hostId: card.hostId, on, threadId: chat.threadId }), icon('chat', 12), relativeTime(chat.at), chat.open ? chat.title : `${chat.title}: done with in ${card.name}`);

  const draw = (): void => {
    saidEl.textContent = said !== '' ? said : (offer?.why ?? '');
    const at = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset['key'] : undefined;
    const top = list.scrollTop;
    clear(list);
    if (!offer || offer.why !== null) return;
    const words = find.value.trim();
    const shown = offerFor(offer, words);
    for (const project of shown.projects) {
      const tick = standing(project);
      const here = project.chats.filter((chat) => chat.here).length;
      const isOpen = words !== '' || unfolded.has(project.root);
      const fold = h(
        'button',
        {
          class: `iconbtn sm chev hch-fold${isOpen ? ' open' : ''}`,
          type: 'button',
          title: isOpen ? `Hide the conversations of ${project.name}` : `Show the conversations of ${project.name}`,
          dataset: { key: `fold:${project.root}` },
          attrs: { 'aria-expanded': String(isOpen) },
          on: {
            click: () => {
              if (!unfolded.delete(project.root)) unfolded.add(project.root);
              draw();
            },
          },
        },
        icon('chevron', 12),
      );
      const count = project.chats.length === 0 ? '' : project.here && here < project.chats.length ? `${here} of ${project.chats.length}` : String(project.chats.length);
      list.append(
        h(
          'div',
          { class: 'hch-project' },
          row(`project:${project.root}`, 'hch-whole', project.name, tick, (on) => ({ hostId: card.hostId, on, root: project.root }), projectMarkOf(options.icons(), project.root, 14), count, `${project.name} · ${project.root}`),
          project.chats.length > 0 && words === '' ? fold : null,
        ),
        ...(isOpen ? project.chats.map((chat) => chatRow(chat, true)) : []),
      );
    }
    const group = (rows: HTMLElement[]): void => {
      if (rows.length === 0) return;
      if (list.childElementCount > 0) list.append(h('div', { class: 'hch-line', attrs: { role: 'separator' } }));
      list.append(...rows);
    };
    group(shown.loose.map((chat) => chatRow(chat, false)));
    group(shown.bots.map((bot) => row(`${bot.kind}:${bot.id}`, 'hch-bot', bot.name, bot.here ? 'all' : 'none', (on) => ({ hostId: card.hostId, on, bot: bot.id, kind: bot.kind }), kindSign(bot.kind === 'bot' ? 'bots' : 'teams'), '', bot.kind === 'bot' ? `${bot.name}, a bot` : `${bot.name}, a bot team`)));
    if (list.childElementCount === 0) list.append(h('p', { class: 'hch-none' }, words !== '' ? 'Nothing matches' : `${card.name} holds nothing yet`));
    list.scrollTop = top;
    if (at !== undefined) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  };

  const close = (): void => {
    if (open?.close !== close) return;
    open = null;
    el.remove();
    place.classList.remove('choosing');
    options.closed();
    options.back()?.focus({ preventScroll: true });
  };

  find.addEventListener('input', draw);
  el.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      // Escape belongs to the chooser: first the words go, then the chooser.
      event.preventDefault();
      event.stopPropagation();
      if (find.value === '') return close();
      find.value = '';
      draw();
      find.focus();
      return;
    }
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const rows = [...list.querySelectorAll<HTMLElement>('.hch-row')];
    const now = rows.findIndex((one) => one === document.activeElement);
    if (by !== 0) {
      event.preventDefault();
      const next = rows[now + by];
      if (next) next.focus();
      else if (now === 0) find.focus();
      return;
    }
    const root = now >= 0 ? /^project:(.*)$/s.exec(rows[now]!.dataset['key'] ?? '')?.[1] : undefined;
    if (root === undefined || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') || unfolded.has(root) === (event.key === 'ArrowRight')) return;
    event.preventDefault();
    if (event.key === 'ArrowRight') unfolded.add(root);
    else unfolded.delete(root);
    draw();
  });

  open = { close };
  place.classList.add('choosing');
  place.append(el);
  find.focus({ preventScroll: true });
  void api.invoke('hosts:offer', { hostId: card.hostId }).then(
    (got) => {
      offer = got;
      draw();
    },
    (error: unknown) => {
      said = errorWords(error);
      draw();
    },
  );
}
