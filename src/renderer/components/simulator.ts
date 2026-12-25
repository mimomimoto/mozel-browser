// The iOS Simulator drawer beside the conversation: shows the running device's screen a few times a second and
// can attach it to the conversation as a picture. Main is asked only while the drawer is open and the window is visible.

import { SIM_FRAME_MS, type SimDevice } from '../../shared/simulator.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';

interface SimulatorDeps {
  report: (error: unknown) => void;
  /** Attaches the screen to the conversation in front; false when no conversation is in front. */
  attach: (mediaType: 'image/png' | 'image/jpeg', data: string) => boolean;
}

export class SimulatorPanel {
  private readonly el: HTMLElement;
  private readonly deps: SimulatorDeps;
  private devices: SimDevice[] | null = null;
  private problem = '';
  private chosen: string | null = null;
  private frame: { mediaType: 'image/png' | 'image/jpeg'; data: string } | null = null;
  private starting: string | null = null;
  /** Counts the drawer's openings, so the loop of an earlier opening stops by itself. */
  private opening = 0;
  private readonly screen = h('img', { class: 'sim-screen', hidden: true, attrs: { alt: '' } });
  private readonly frameNote = h('p', { class: 'sim-note', attrs: { role: 'status' } });

  constructor(el: HTMLElement, deps: SimulatorDeps) {
    this.el = el;
    this.deps = deps;
    this.el.classList.add('sim');
  }

  opened(): void {
    this.opening += 1;
    const opening = this.opening;
    this.devices = null;
    this.problem = '';
    this.draw();
    void this.read(opening);
  }

  closed(): void {
    this.opening += 1;
  }

  private async read(opening: number): Promise<void> {
    try {
      const answer = await api.invoke('simulator:devices');
      if (opening !== this.opening) return;
      if (!answer.ok) {
        this.problem = answer.message;
        this.devices = [];
      } else {
        this.devices = answer.list;
        const booted = answer.list.filter((device) => device.booted);
        if (!booted.some((device) => device.udid === this.chosen)) this.chosen = booted[0]?.udid ?? null;
      }
    } catch (error) {
      this.problem = errorWords(error);
      this.devices = [];
    }
    this.draw();
    if (this.chosen) void this.follow(opening, this.chosen);
  }

  /** Polls the screen while this opening lasts and this device is the one shown. */
  private async follow(opening: number, udid: string): Promise<void> {
    while (opening === this.opening && this.chosen === udid) {
      if (!document.hidden) {
        try {
          this.frame = await api.invoke('simulator:frame', { udid });
          if (opening !== this.opening || this.chosen !== udid) return;
          this.screen.src = `data:${this.frame.mediaType};base64,${this.frame.data}`;
          this.screen.hidden = false;
          this.frameNote.textContent = '';
        } catch (error) {
          if (opening !== this.opening) return;
          this.frameNote.textContent = errorWords(error);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, SIM_FRAME_MS));
    }
  }

  private start(device: SimDevice): void {
    this.starting = device.udid;
    this.draw();
    api.invoke('simulator:boot', { udid: device.udid }).then(
      () => {
        this.starting = null;
        this.chosen = device.udid;
        void this.read(this.opening);
      },
      (error: unknown) => {
        this.starting = null;
        this.problem = errorWords(error);
        this.draw();
      },
    );
  }

  private draw(): void {
    clear(this.el);
    const head = h('header', { class: 'sim-head' }, icon('monitor', 14), h('h2', { class: 'sim-title' }, 'iOS Simulator'));
    this.el.append(head);
    if (this.devices === null) {
      this.el.append(h('p', { class: 'sim-note' }, 'Asking Xcode for its devices…'));
      return;
    }
    if (this.problem !== '') this.el.append(h('p', { class: 'sim-problem', attrs: { role: 'alert' } }, this.problem));
    const booted = this.devices.filter((device) => device.booted);
    if (booted.length > 1)
      head.append(
        h(
          'div',
          { class: 'sim-devices', attrs: { role: 'radiogroup', 'aria-label': 'Running devices' } },
          ...booted.map((device) =>
            h(
              'button',
              {
                class: 'sim-device',
                type: 'button',
                attrs: { role: 'radio', 'aria-checked': String(device.udid === this.chosen) },
                on: {
                  click: () => {
                    this.chosen = device.udid;
                    this.screen.hidden = true;
                    this.draw();
                    void this.follow(this.opening, device.udid);
                  },
                },
              },
              device.name,
            ),
          ),
        ),
      );
    const shown = booted.find((device) => device.udid === this.chosen) ?? null;
    if (shown) {
      this.screen.alt = `The screen of ${shown.name}`;
      const give = h(
        'button',
        {
          class: 'btn sm primary sim-give',
          type: 'button',
          title: 'The screen as it is now, as a picture beside the field of the conversation in front',
          on: {
            click: () => {
              if (!this.frame) return this.deps.report('The screen has not come yet');
              if (!this.deps.attach(this.frame.mediaType, this.frame.data)) this.deps.report('Bring a conversation to the front to give it the screen');
            },
          },
        },
        'To the Conversation',
      );
      this.el.append(
        h('p', { class: 'sim-which' }, h('span', { class: 'sim-name' }, shown.name), h('span', { class: 'sim-runtime' }, shown.runtime)),
        h('div', { class: 'sim-frame' }, this.screen),
        this.frameNote,
        h('div', { class: 'sim-actions' }, give),
        h('p', { class: 'sim-note' }, 'Shown from Xcode’s simctl a few times a second. Taps and typing go to the Simulator app: simctl has no way to send them.'),
      );
      return;
    }
    // None running: each device can be started on a press, without the Simulator app's window.
    this.el.append(h('p', { class: 'sim-note' }, this.devices.length === 0 ? 'No iPhone or iPad simulator on this Mac.' : 'No device is running. Start one:'));
    const list = h('div', { class: 'sim-start-list' });
    for (const device of this.devices.slice(0, 8))
      list.append(
        h(
          'button',
          { class: 'sim-start', type: 'button', disabled: this.starting !== null, on: { click: () => this.start(device) } },
          h('span', { class: 'sim-name' }, device.name),
          h('span', { class: 'sim-runtime' }, this.starting === device.udid ? 'Starting…' : device.runtime),
        ),
      );
    this.el.append(list);
  }
}
