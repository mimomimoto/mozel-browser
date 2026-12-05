// The first-run sheet: one card over the first window of a new profile, every first-run choice on it
// at once, each already made, so that Start Browsing alone is enough. Rows, each headed by a sign, not a word: the look
// (theme and the space's colour), the browsers found on this Mac with what each would bring, the dashboard's look, the
// default browser, the hosts. Under them the one line on what leaves this Mac, always in sight.
//
// The look, the colour and the dashboard's look apply to the window at once; Later (and Escape) puts back what the
// sheet was opened on, Start Browsing keeps them and then does what the switches ask (the imports, macOS's question for
// the default browser). Pairing a host is the host's own flow and happens on its press. The sheet comes up softly after
// a press or at a first start, at once after a key (keyboardDriven()); Reduce Motion fades it. Interface words in
// English, no keys.

import appIconUrl from '../../../assets/brand/icon.svg';
import { HOST_INFO, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { DASH_STYLE_SAYS, DASH_STYLES, type DashStyle } from '../../shared/dash-styles.ts';
import { browserSays, HOST_APPS, hostOrder, SETUP_COLOURS, type FoundBrowser, type SetupLook } from '../../shared/first-run.ts';
import type { Settings } from '../../shared/ipc.ts';
import { SCHEME_PRESETS } from '../../shared/scheme.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';

export interface FirstRunDeps {
  /** The space in front (its colour is the one the sheet changes). */
  space: () => { id: string; colour: string | null } | null;
  /** A page opened behind the sheet (a host's site). */
  openUrl: (url: string) => void;
  report: (err: unknown) => void;
  /** One line after Start Browsing: what came in. */
  say: (words: string) => void;
  /** The sheet came up (true) or went (false): the window's web views are hidden under it. */
  shown: (on: boolean) => void;
}

type ThemeId = Settings['theme'];
const THEMES: Array<{ id: ThemeId; name: string }> = [
  { id: 'system', name: 'System' },
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
];

/** What the sheet was opened on: Later puts it back. */
interface Start {
  theme: ThemeId;
  dashboardStyle: DashStyle;
  colour: { spaceId: string; colour: string | null } | null;
}

/** The soft way a large surface comes and goes (tokens.css, --ease-sheet). */
const SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

export class FirstRunSheet {
  readonly el: HTMLElement;
  private readonly deps: FirstRunDeps;
  private readonly sheet: HTMLElement;
  private readonly scrim: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private open = false;
  private settings: Settings | null = null;
  private look: SetupLook | null = null;
  private hosts: AgentHostCard[] = [];
  private defaultBrowser: { isDefault: boolean; packaged: boolean } | null = null;
  private start: Start | null = null;
  /** What the switches say now: which browsers to bring, and whether to ask to be the default browser. */
  private bringFrom = new Set<string>();
  private makeDefault = false;
  private theme: ThemeId = 'system';
  private colour: string | null = null;
  private dashboardStyle: DashStyle = 'quiet-desk';
  private readonly hostBusy = new Set<AgentHostId>();
  private readonly hostSaid = new Map<AgentHostId, string>();
  /** Numbered openings: an answer for an earlier one is dropped. */
  private serial = 0;

  constructor(deps: FirstRunDeps) {
    this.deps = deps;
    this.rows = h('div', { class: 'frs-rows' });
    const later = h('button', { class: 'btn ghost frs-later', type: 'button', title: 'Close: the look goes back to how it was, nothing is brought in', on: { click: () => void this.close(false) } }, 'Later');
    this.startBtn = h('button', { class: 'btn primary frs-start', type: 'button', on: { click: () => void this.close(true) } }, 'Start Browsing');
    this.sheet = h(
      'section',
      { class: 'frs-sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'frs-title', 'aria-describedby': 'frs-lead' } },
      h(
        'header',
        { class: 'frs-head' },
        h('img', { class: 'frs-icon', attrs: { src: appIconUrl, width: '34', height: '34', alt: '', draggable: 'false' } }),
        h('div', { class: 'frs-head-words' }, h('h2', { class: 'frs-title', id: 'frs-title' }, 'Set up Mozel'), h('p', { class: 'frs-lead', id: 'frs-lead' }, 'Everything here is already chosen. Start, or change what you like first.')),
      ),
      this.rows,
      h(
        'p',
        { class: 'frs-privacy' },
        icon('shield', 14),
        h('span', {}, 'Words you type in the address field go to Google for suggestions. Mozel checks for its own updates every six hours, and once a day for newer versions of extensions you add from the Chrome Web Store. No telemetry, no crash reports.'),
      ),
      h('footer', { class: 'frs-foot' }, h('span', { class: 'frs-note' }, 'Change any of this later in Settings.'), later, this.startBtn),
    );
    this.scrim = h('div', { class: 'frs-scrim' });
    this.el = h('div', { class: 'frs', hidden: true }, this.scrim, this.sheet);
    // Its keys before anyone else's while it is up: Escape is Later, Tab stays inside the sheet.
    window.addEventListener(
      'keydown',
      (event) => {
        if (!this.open) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          void this.close(false);
        } else if (event.key === 'Tab') this.trap(event);
      },
      true,
    );
    api.on('settings:changed', (settings) => {
      this.settings = settings;
    });
    api.on('hosts:update', (cards) => {
      this.hosts = cards;
      if (this.open) this.draw();
    });
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** Brings the sheet up (the first start of a profile, or Settings › About). */
  show(): void {
    if (this.open) return;
    this.open = true;
    const serial = ++this.serial;
    const still = keyboardDriven();
    this.look = null;
    this.start = null;
    this.hostBusy.clear();
    this.hostSaid.clear();
    this.el.hidden = false;
    this.el.classList.toggle('still', still);
    this.deps.shown(true);
    this.draw();
    this.enter(still);
    requestAnimationFrame(() => this.startBtn.focus({ preventScroll: true }));
    void Promise.all([api.invoke('settings:get'), api.invoke('setup:look'), api.invoke('hosts:state'), api.invoke('app:default-browser', { set: false })]).then(([settings, look, hosts, browser]) => {
      if (serial !== this.serial || !this.open) return;
      this.settings = settings;
      this.look = look;
      this.hosts = hosts;
      this.defaultBrowser = browser;
      const space = this.deps.space();
      this.start = { theme: settings.theme, dashboardStyle: settings.dashboardStyle, colour: space ? { spaceId: space.id, colour: space.colour } : null };
      this.theme = settings.theme;
      this.dashboardStyle = settings.dashboardStyle;
      this.colour = space?.colour ?? null;
      // The first browser found is brought by default: the one most people come from. The others wait for a press.
      this.bringFrom = new Set(look.browsers.slice(0, 1).map((one) => one.browser));
      this.makeDefault = false;
      this.draw();
    }, this.deps.report);
  }

  /** The sheet rises a little and comes in (after a press, or by itself at a first start); a key brings it at once. */
  private enter(still: boolean): void {
    if (still) return;
    const reduce = prefersReducedMotion();
    this.scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduce ? 160 : 260, easing: 'ease' });
    this.sheet.animate(reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(10px) scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: reduce ? 160 : 360, easing: SHEET_EASE });
    if (reduce) return;
    // What it holds comes a moment after the card that holds it.
    for (const part of this.sheet.children) (part as HTMLElement).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 120, easing: 'ease', fill: 'backwards' });
  }

  /** Later (Escape, Later) puts back the look; Start Browsing keeps it and brings in what the switches ask. */
  async close(started: boolean): Promise<void> {
    if (!this.open) return;
    this.open = false;
    this.serial += 1;
    const still = keyboardDriven();
    const start = this.start;
    const bring = this.look?.browsers.filter((one) => this.bringFrom.has(one.browser)) ?? [];
    const askDefault = this.makeDefault && this.defaultBrowser?.packaged === true && this.defaultBrowser.isDefault === false;
    await this.leave(still);
    this.el.hidden = true;
    this.deps.shown(false);
    if (!started && start) {
      const calls: Array<Promise<unknown>> = [];
      if (this.theme !== start.theme || this.dashboardStyle !== start.dashboardStyle) calls.push(api.invoke('settings:set', { theme: start.theme, dashboardStyle: start.dashboardStyle }));
      if (start.colour && this.colour !== start.colour.colour) calls.push(api.invoke('space:colours', { spaceId: start.colour.spaceId, colour: start.colour.colour }));
      await Promise.all(calls).catch(this.deps.report);
    }
    await api.invoke('setup:end', { started }).catch(this.deps.report);
    if (!started) return;
    const said: string[] = [];
    for (const found of bring) {
      const words: string[] = [];
      try {
        if (found.bookmarks) {
          const result = await api.invoke('setup:import', { browser: found.browser, what: 'bookmarks' });
          words.push(`${result.imported.toLocaleString('en-US')} ${result.imported === 1 ? 'bookmark' : 'bookmarks'}`);
        }
        if (found.history) {
          const result = await api.invoke('setup:import', { browser: found.browser, what: 'history' });
          words.push(`${result.imported.toLocaleString('en-US')} ${result.imported === 1 ? 'page' : 'pages'} of history`);
        }
      } catch (err) {
        this.deps.report(err);
      }
      if (words.length > 0) said.push(`From ${found.browser}: ${words.join(' and ')} in`);
    }
    if (askDefault) await api.invoke('app:default-browser', { set: true }).catch(this.deps.report);
    if (said.length > 0) this.deps.say(said.join(' · '));
  }

  private async leave(still: boolean): Promise<void> {
    if (still) return;
    const reduce = prefersReducedMotion();
    const duration = reduce ? 160 : 260;
    this.scrim.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: 'ease', fill: 'forwards' });
    const going = this.sheet.animate(reduce ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(10px) scale(0.97)' }], { duration, easing: SHEET_EASE, fill: 'forwards' });
    await going.finished.catch(() => undefined);
    for (const one of [...this.scrim.getAnimations(), ...this.sheet.getAnimations()]) one.cancel();
  }

  /** Tab and Shift-Tab go round inside the sheet. */
  private trap(event: KeyboardEvent): void {
    const parts = [...this.sheet.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]')].filter((one) => one.offsetParent !== null);
    if (parts.length === 0) return;
    const first = parts[0]!;
    const last = parts[parts.length - 1]!;
    const at = document.activeElement;
    if (event.shiftKey && (at === first || !this.sheet.contains(at))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (at === last || !this.sheet.contains(at))) {
      event.preventDefault();
      first.focus();
    }
  }

  // ----- the rows -------------------------------------------------------------------------------------------------

  private draw(): void {
    // Drawn again in place (a host's state, an answer): the keyboard stays on the part it was on.
    const kept = document.activeElement instanceof HTMLElement && this.rows.contains(document.activeElement) ? (document.activeElement.dataset['part'] ?? null) : null;
    const rows = [this.lookRow(), this.bringRow(), this.dashboardRow(), this.defaultRow(), this.hostsRow()].filter((one): one is HTMLElement => one !== null);
    this.rows.replaceChildren(...rows);
    if (kept) this.rows.querySelector<HTMLElement>(`[data-part="${CSS.escape(kept)}"]`)?.focus({ preventScroll: true });
  }

  /** A row: its sign (with the row's name for a screen reader and a tooltip), then what is chosen in it. */
  private row(kind: string, sign: Parameters<typeof icon>[0], name: string, ...body: Array<HTMLElement | null>): HTMLElement {
    return h('div', { class: `frs-row frs-row-${kind}`, attrs: { role: 'group', 'aria-label': name } }, h('span', { class: 'frs-sign', title: name, attrs: { 'aria-hidden': 'true' } }, icon(sign, 15)), h('div', { class: 'frs-body' }, ...body));
  }

  /** A group of radio buttons drawn as buttons: arrows move the choice, as in the app's other groups. */
  private radios<T extends string>(label: string, cls: string, options: Array<{ id: T; face: HTMLElement[]; title?: string }>, chosen: T, pick: (id: T) => void): HTMLElement {
    const group = h('div', { class: cls, attrs: { role: 'radiogroup', 'aria-label': label } });
    const buttons = options.map((one) =>
      h(
        'button',
        {
          class: `frs-radio${one.id === chosen ? ' on' : ''}`,
          type: 'button',
          title: one.title ?? '',
          dataset: { part: `${cls}-${one.id}`, value: one.id },
          attrs: { role: 'radio', 'aria-checked': String(one.id === chosen), tabindex: one.id === chosen ? '0' : '-1' },
          on: { click: () => pick(one.id) },
        },
        ...one.face,
      ),
    );
    group.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const at = buttons.findIndex((one) => one === document.activeElement);
      const next = buttons[(at + step + buttons.length) % buttons.length]!;
      next.click();
      // Drawn again: the keyboard follows the choice.
      this.rows.querySelector<HTMLElement>(`[data-part="${CSS.escape(next.dataset['part'] ?? '')}"]`)?.focus({ preventScroll: true });
    });
    group.append(...buttons);
    return group;
  }

  private toggle(label: string, on: boolean, part: string, flip: (next: boolean) => void, disabled = false): HTMLButtonElement {
    return h('button', { class: `toggle${on ? ' on' : ''}`, type: 'button', disabled, dataset: { part }, attrs: { role: 'switch', 'aria-checked': String(on), 'aria-label': label }, on: { click: () => flip(!on) } }, h('span', { class: 'knob' }));
  }

  // The look: theme and the space's colour, applied to the window as they are chosen.
  private lookRow(): HTMLElement {
    const themes = this.radios(
      'Theme',
      'frs-themes',
      THEMES.map((one) => ({ id: one.id, face: [h('span', { class: `frs-theme-face frs-face-${one.id}`, attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'frs-theme-name' }, one.name)] })),
      this.theme,
      (id) => {
        this.theme = id;
        this.draw();
        void api.invoke('settings:set', { theme: id }).catch(this.deps.report);
      },
    );
    const presets = SETUP_COLOURS.map((id) => SCHEME_PRESETS.find((one) => one.id === id)).filter((one): one is (typeof SCHEME_PRESETS)[number] => one !== undefined);
    const swatch = (seed: string | null): HTMLElement => {
      const dot = h('span', { class: `frs-swatch${seed ? '' : ' default'}`, attrs: { 'aria-hidden': 'true' } });
      if (seed) dot.style.setProperty('--sw', seed);
      return dot;
    };
    const colours = this.radios(
      'Colour',
      'frs-colours',
      [{ id: 'default', face: [swatch(null)], title: 'Mozel’s own colours' }, ...presets.map((one) => ({ id: one.seed, face: [swatch(one.seed)], title: one.name }))],
      this.colour ?? 'default',
      (id) => {
        const space = this.deps.space();
        if (!space) return;
        const seed = id === 'default' ? null : id;
        this.colour = seed;
        this.draw();
        void api.invoke('space:colours', { spaceId: space.id, colour: seed }).catch(this.deps.report);
      },
    );
    for (const button of colours.querySelectorAll<HTMLElement>('.frs-radio')) button.setAttribute('aria-label', button.title);
    return this.row('look', 'palette', 'Look', themes, colours);
  }

  // The browsers found on this Mac: what each would bring, and a switch for each. None found: no row.
  private bringRow(): HTMLElement | null {
    if (this.look === null) return this.row('bring', 'import', 'Bring from another browser', h('p', { class: 'frs-quiet' }, 'Looking on this Mac…'));
    if (this.look.browsers.length === 0) return null;
    return this.row(
      'bring',
      'import',
      'Bring from another browser',
      ...this.look.browsers.map((found: FoundBrowser) => {
        const on = this.bringFrom.has(found.browser);
        return h(
          'div',
          { class: 'frs-line frs-browser', dataset: { browser: found.browser } },
          h('span', { class: 'frs-mono', attrs: { 'aria-hidden': 'true' } }, found.browser.replace(/^Google /, '').slice(0, 1)),
          h('span', { class: 'frs-words' }, h('b', {}, found.browser), h('small', { class: 'frs-counts' }, browserSays(found))),
          this.toggle(`Bring from ${found.browser}`, on, `bring-${found.browser}`, (next) => {
            if (next) this.bringFrom.add(found.browser);
            else this.bringFrom.delete(found.browser);
            this.draw();
          }),
        );
      }),
    );
  }

  // The dashboard's look, by a small face of each style's own idea.
  private dashboardRow(): HTMLElement {
    const styles = this.radios(
      'Dashboard',
      'frs-styles',
      DASH_STYLES.map((id) => ({ id, title: DASH_STYLE_SAYS[id].for, face: [h('span', { class: `frs-thumb frs-thumb-${id}`, attrs: { 'aria-hidden': 'true' } }, h('i', {}), h('i', {}), h('i', {}), h('i', {})), h('span', { class: 'frs-style-name' }, DASH_STYLE_SAYS[id].name)] })),
      this.dashboardStyle,
      (id) => {
        this.dashboardStyle = id;
        this.draw();
        void api.invoke('settings:set', { dashboardStyle: id }).catch(this.deps.report);
      },
    );
    return this.row('dashboard', 'grid', 'Dashboard', styles);
  }

  // Links from other apps: a switch, asked of macOS on Start Browsing. A run from source cannot, and says so.
  private defaultRow(): HTMLElement {
    const state = this.defaultBrowser;
    if (state?.isDefault) return this.row('default', 'link', 'Default browser', h('div', { class: 'frs-line' }, h('span', { class: 'frs-words' }, h('b', {}, 'Mozel is your default browser'), h('small', {}, 'Links from other apps open here.')), h('span', { class: 'frs-done' }, icon('check', 13))));
    const packaged = state?.packaged ?? this.look?.packaged ?? false;
    return this.row(
      'default',
      'link',
      'Default browser',
      h(
        'div',
        { class: 'frs-line' },
        h('span', { class: 'frs-words' }, h('b', {}, 'Make Mozel the default browser'), h('small', { class: 'frs-default-hint' }, packaged ? 'Links from Mail, Slack and Notes open here. macOS asks once.' : 'Needs the packaged app: this Mozel runs from source.')),
        this.toggle(
          'Make Mozel the default browser',
          this.makeDefault && packaged,
          'default',
          (next) => {
            this.makeDefault = next;
            this.draw();
          },
          !packaged,
        ),
      ),
    );
  }

  // The hosts: found ones first, each with its own one press; the others with where to get them.
  private hostsRow(): HTMLElement {
    const installed = this.look?.hostApps;
    if (!installed) return this.row('hosts', 'bot', 'Agents', h('p', { class: 'frs-quiet' }, 'Looking on this Mac…'));
    const cards = new Map(this.hosts.map((card) => [card.hostId, card]));
    const connected = new Set(this.hosts.filter((card) => card.enabled && card.kind === 'connected').map((card) => card.hostId));
    const tiles = hostOrder(installed, connected).map((id) => this.hostTile(id, cards.get(id), installed[id] || connected.has(id)));
    return this.row('hosts', 'bot', 'Agents', h('div', { class: 'frs-hosts' }, ...tiles));
  }

  private hostTile(id: AgentHostId, card: AgentHostCard | undefined, here: boolean): HTMLElement {
    const name = card?.name ?? HOST_INFO[id].name;
    const mark = card?.mark ? h('img', { class: 'frs-host-mark', attrs: { src: card.mark, alt: '', width: '24', height: '24' } }) : h('span', { class: 'frs-mono frs-host-mark', attrs: { 'aria-hidden': 'true' } }, name.slice(0, 1));
    const busy = this.hostBusy.has(id);
    const problem = this.hostSaid.get(id) ?? null;
    let said: string | HTMLElement;
    let act: HTMLElement | null = null;
    const run = (words: string, work: () => Promise<unknown>): HTMLButtonElement =>
      h(
        'button',
        {
          class: 'btn frs-host-act',
          type: 'button',
          disabled: busy,
          dataset: { part: `host-${id}` },
          on: {
            click: () => {
              this.hostBusy.add(id);
              this.hostSaid.delete(id);
              this.draw();
              void work()
                .catch((err: unknown) => {
                  const message = err instanceof Error ? err.message : String(err);
                  this.hostSaid.set(id, message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
                })
                .finally(() => {
                  this.hostBusy.delete(id);
                  void api.invoke('hosts:state').then((next) => {
                    this.hosts = next;
                    if (this.open) this.draw();
                  }, this.deps.report);
                });
            },
          },
        },
        words,
      );
    const detected = h('span', { class: 'frs-detected' }, h('i', { class: 'frs-dot', attrs: { 'aria-hidden': 'true' } }), 'Detected');
    if (!here) {
      said = 'Not on this Mac';
      act = h('button', { class: 'btn ghost frs-host-get', type: 'button', dataset: { part: `get-${id}` }, title: `Opens ${name}’s site in a tab behind this`, on: { click: () => { this.deps.openUrl(HOST_APPS[id].site); this.hostSaid.set(id, `${name}’s site is open in a tab`); this.draw(); } } }, 'Get', icon('external', 12));
    } else if (card?.enabled && card.kind === 'connected') {
      said = 'Connected';
      act = h('span', { class: 'frs-done', title: 'Connected' }, icon('check', 13));
    } else if (card?.pairQuick && (!card.enabled || card.kind === 'needs-pairing')) {
      // T3 Code pairs on one press where its own `t3` command is here (Settings › Agents does the same).
      said = detected;
      act = run(busy ? 'Pairing…' : 'Pair', async () => {
        if (!card.enabled) await api.invoke('hosts:enable', { hostId: id, on: true });
        await api.invoke('hosts:pair-quick', { hostId: id });
      });
    } else if (!card?.enabled) {
      said = detected;
      act = run(busy ? 'Turning on…' : 'Turn On', () => api.invoke('hosts:enable', { hostId: id, on: true }));
    } else if (card.kind === 'needs-pairing') {
      said = 'Its code goes in Settings › Agents';
    } else if (card.kind === 'not-running') {
      said = 'Not running: open it, and Mozel connects';
      act = card.capabilities.openApp ? run('Open', () => api.invoke('hosts:open', { hostId: id })) : null;
    } else if (card.kind === 'connecting') {
      said = 'Connecting…';
    } else said = card.said || 'Settings › Agents says more';
    return h(
      'div',
      { class: `frs-host${here ? ' here' : ''}`, dataset: { host: id, installed: String(here) } },
      mark,
      h('span', { class: 'frs-words' }, h('b', {}, name), h('small', { class: 'frs-host-said' }, said), problem ? h('small', { class: 'frs-host-problem', attrs: { role: 'alert' } }, problem) : null),
      act,
    );
  }
}
