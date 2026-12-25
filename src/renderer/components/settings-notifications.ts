// Settings › Notifications: when Mozel tells you that an agent is done, asks or failed, and how.

import { type Settings, NOTIFICATION_SOUNDS } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { row, sectionHead, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'report' | 'save' | 'settings'>;

export class NotificationsPane {
  private readonly host: Host;

  constructor(host: Host) {
    this.host = host;
  }

  notificationsSection(settings: Settings): HTMLElement {
    const n = settings.notifications;
    const set = (patch: Partial<typeof n>) => void this.host.save({ notifications: { ...(this.host.settings ?? settings).notifications, ...patch } });
    // The three notifications an agent may send, as one row of switches.
    const event = (label: string, title: string, on: boolean, change: (v: boolean) => void): HTMLElement => {
      const one = toggle(label, on, change);
      one.title = title;
      return one;
    };
    return h(
      'section',
      {},
      sectionHead(
        'When Mozel tells you',
        'Only for things you are not looking at: a session shown in the focused window never notifies. Clicking a notification brings the session up.',
      ),
      row(
        'When an agent',
        h(
          'div',
          { class: 'row-inline notify-events' },
          event('Finishes', 'An agent session (Claude Code, …) stops producing output; long shell commands too', n.agentDone, (v) => set({ agentDone: v })),
          event('Asks', 'A conversation’s agent waits for an approval, an answer or a secret', n.agentAsks !== false, (v) => set({ agentAsks: v })),
          event('Fails', 'A conversation’s turn stopped on an error', n.agentFailed !== false, (v) => set({ agentFailed: v })),
        ),
      ),
      row(
        'Sound',
        h(
          'div',
          { class: 'row-inline notify-sound' },
          ((): HTMLSelectElement => {
            const select = h('select', { class: 'field notify-sound-pick', attrs: { 'aria-label': 'The sound of a notification' } }, ...NOTIFICATION_SOUNDS.map((name) => h('option', { attrs: { value: name } }, name === 'default' ? 'The system’s own' : name === 'none' ? 'None' : name)));
            select.value = n.sound ?? 'default';
            select.addEventListener('change', () => set({ sound: select.value as (typeof NOTIFICATION_SOUNDS)[number] }));
            return select;
          })(),
          h('button', { class: 'btn sm ghost', type: 'button', title: 'A notification as Mozel makes one, with this sound', on: { click: () => void api.invoke('notify:try').catch(this.host.report) } }, 'Try It'),
        ),
      ),
      row('Reply strip', h('div', { class: 'row-inline' }, toggle('', n.replyBar, (v) => set({ replyBar: v })), h('span', { class: 'hint' }, 'When an AI answers out of view, a strip rises under the page for ten seconds, to reply from where you are'))),
    );
  }
}
