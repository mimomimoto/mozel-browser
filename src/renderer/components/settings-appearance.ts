// Settings › Appearance: the theme, the open space's colours, the accent, and the window's glass and size.

import type { AccentSetting, Space, Settings, ThemeSetting } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { IS_MAC } from '../lib/platform.ts';
import { THROUGH_MAX, THROUGH_MIN, THROUGH_STEP } from '../../shared/material.ts';
import { buildScheme } from '../../shared/scheme.ts';
import { colourPalette, paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { row, sectionHead, stepper } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

const ACCENT_OPTIONS: Array<{ id: AccentSetting; name: string }> = [
  { id: 'mono', name: 'Auto' },
  { id: 'blue', name: 'Blue' },
  { id: 'violet', name: 'Violet' },
  { id: 'green', name: 'Green' },
  { id: 'amber', name: 'Amber' },
  { id: 'rose', name: 'Rose' },
];

const THEMES: Array<{ id: ThemeSetting; name: string; hint: string }> = [
  { id: 'system', name: 'System', hint: 'follows macOS' },
  { id: 'light', name: 'Sunny', hint: 'sand and sea' },
  { id: 'dark', name: 'Midnight', hint: 'a teal night' },
];

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'body' | 'deps' | 'report' | 'save'>;

export class AppearancePane {
  private readonly host: Host;

  constructor(host: Host) {
    this.host = host;
  }

  appearance(settings: Settings): HTMLElement {
    // The colours are the open space's; the theme and the glass are the app's. The attention and destructive colours are
    // always Auto, derived from these.
    const space = this.host.deps.openSpace();
    const colour = space?.colour ?? null;
    const accentNow: AccentSetting = space?.accent ?? 'mono';
    const setColours = (patch: Partial<Pick<Space, 'colour' | 'accent'>>): void => {
      if (space) void api.invoke('space:colours', { spaceId: space.id, ...patch }).catch((err: unknown) => this.host.report(err));
    };
    const themeOptions = h('div', { class: 'options' });
    for (const theme of THEMES) {
      // With a main colour the two looks are named for what they are, not for the sky.
      const own = colour !== null;
      const name = own && theme.id === 'light' ? 'Light' : own && theme.id === 'dark' ? 'Dark' : theme.name;
      const hint = own && theme.id === 'light' ? 'your colour, pale glass' : own && theme.id === 'dark' ? 'your colour, deep glass' : theme.hint;
      const option = h(
        'button',
        { class: `option swatch ${theme.id}${settings.theme === theme.id ? ' selected' : ''}`, on: { click: () => void this.host.save({ theme: theme.id }) } },
        h('span', { class: 'preview' }, h('i', {}), h('i', {}), h('i', {})),
        h('span', { class: 'name' }, name),
        h('span', { class: 'hint' }, hint),
      );
      const looks = (['light', 'dark'] as const).map((mode) => buildScheme(colour, mode));
      if (looks[0] && looks[1]) {
        const [light, deep] = [looks[0], looks[1]];
        option.style.setProperty('--tp-light', light.chrome['--g1']!);
        option.style.setProperty('--tp-light-text', light.chrome['--fg']!);
        option.style.setProperty('--tp-light-soft', light.chrome['--fg-muted']!);
        option.style.setProperty('--tp-dark', deep.chrome['--g0']!);
        option.style.setProperty('--tp-dark-soft', deep.chrome['--fg-muted']!);
        option.style.setProperty('--tp-dark-raised', deep.chrome['--g2']!);
      }
      themeOptions.appendChild(option);
    }
    // The accent's chips; Auto shows the colour it derived (the one in force here).
    const accentOptions = h('div', { class: 'accents', attrs: { role: 'group' } });
    for (const option of ACCENT_OPTIONS) {
      accentOptions.appendChild(
        h(
          'button',
          {
            class: `accent-swatch${accentNow === option.id ? ' selected' : ''}`,
            title: option.id === 'mono' ? (colour ? 'Auto: a tone of the main colour that reads on it' : 'Auto: the built-in sea (seafoam at night, deep teal by day)') : option.name,
            dataset: { accent: option.id, ...(option.id === 'mono' ? { auto: 'accent' } : {}) },
            attrs: { 'aria-pressed': String(accentNow === option.id) },
            on: { click: () => setColours({ accent: option.id === 'mono' ? null : option.id }) },
          },
          h('span', { class: 'dot' }),
          h('span', { class: 'name' }, option.name),
        ),
      );
    }
    const through = settings.material.through;
    return h(
      'div',
      { class: 'stack sections' },
      h('section', {}, sectionHead('Theme', 'Applies to the chrome and tells web pages your preferred colour scheme.'), themeOptions),
      h(
        'section',
        { class: 'space-colours' },
        sectionHead(space ? `Colours of “${space.name}”` : 'Colours', 'Each space has a main colour, and an accent made from it. Text and marks are worked out from them and keep their contrast.'),
        colourPalette({
          value: colour,
          noneLabel: 'Default (Midnight and Sunny)',
          noneSeed: null,
          onPick: (picked) => {
            const hadFocus = paletteHasFocus();
            if (!space) return;
            void api
              .invoke('space:colours', { spaceId: space.id, colour: picked })
              .then(() => refocusPalette(this.host.body, hadFocus))
              .catch((err: unknown) => this.host.report(err));
          },
        }),
      ),
      h('section', {}, sectionHead('Accent', 'The active row, rings, selections and links. Auto is made from the main colour, to read on it.'), accentOptions),
      // The window's glass and the chrome's size, one section.
      h(
        'section',
        { class: 'glass-section' },
        sectionHead('Window', 'The window is frosted glass in the colours of the space in front. Web pages keep their own size.'),
        IS_MAC
          ? row(
              'Shows through',
              h(
                'div',
                { class: 'row-inline' },
                stepper(through, THROUGH_MIN, THROUGH_MAX, THROUGH_STEP, (v) => void this.host.save({ material: { through: Math.round(v) } }), '%'),
                h('span', { class: 'hint' }, 'How much of the desktop shows through, blurred. Words stay readable at every share'),
              ),
            )
          : null,
        row('UI scale', h('div', { class: 'row-inline' }, stepper(settings.uiScale, 90, 150, 10, (v) => void this.host.save({ uiScale: Math.round(v) }), '%'), h('span', { class: 'hint' }, 'Sidebar, panels and palette'))),
        IS_MAC ? null : h('div', { class: 'hint' }, 'The desktop shows through on macOS. Here the glass stands on its own colour.'),
      ),
    );
  }
}
