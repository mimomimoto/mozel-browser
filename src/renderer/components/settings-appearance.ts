// Settings › Appearance: light or dark, one colour, how much shows through the glass, and the chrome's size.

import type { Settings, ThemeSetting } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { IS_MAC } from '../lib/platform.ts';
import { THROUGH_MAX, THROUGH_MIN, THROUGH_STEP } from '../../shared/material.ts';
import { colourPalette, paletteHasFocus, refocusPalette } from './colour-palette.ts';
import { row, segmented, stepper } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

const THEMES: Array<{ id: ThemeSetting; label: string; hint: string }> = [
  { id: 'system', label: 'System', hint: 'Light and dark as macOS changes them' },
  { id: 'light', label: 'Light', hint: 'Web pages are told so too' },
  { id: 'dark', label: 'Dark', hint: 'Web pages are told so too' },
];

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'body' | 'deps' | 'report' | 'save'>;

export class AppearancePane {
  private readonly host: Host;

  constructor(host: Host) {
    this.host = host;
  }

  appearance(settings: Settings): HTMLElement {
    return h(
      'section',
      { class: 'st-appearance' },
      row('Theme', segmented(THEMES, settings.theme, (theme) => void this.host.save({ theme }))),
      row(
        'Colour',
        colourPalette({
          value: this.host.deps.openSpace()?.colour ?? null,
          onPick: (colour) => {
            const hadFocus = paletteHasFocus();
            // (Every space's: one that is to have a colour of its own gets it from its own menu.)
            void api.invoke('space:colour', { spaceId: null, colour }).then(
              () => refocusPalette(this.host.body, hadFocus),
              (error: unknown) => this.host.report(error),
            );
          },
        }),
      ),
      // (Only macOS draws the desktop behind the window.)
      IS_MAC ? row('Shows through', stepper(settings.material.through, THROUGH_MIN, THROUGH_MAX, THROUGH_STEP, (v) => void this.host.save({ material: { through: Math.round(v) } }), '%')) : null,
      row('UI scale', stepper(settings.uiScale, 90, 150, 10, (v) => void this.host.save({ uiScale: Math.round(v) }), '%')),
    );
  }
}
