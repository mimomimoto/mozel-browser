// The Colour row of a project's icons and of a folder's colour: None (the row's own ink), the eight team hues Mozel's
// agents wear (their night and day values, tokens.css `--team-N`), then Custom…, which opens the bots' colour chooser
// under it (components/bot-colour.ts: sixty colours and a hex field). A radio group: the arrows move and choose, as the
// bots' Colour row does; a press chooses. Choosing keeps the popover open (an icon may be chosen too). Parts are named
// `mkc-*`.

import { MARK_TEAM_NAMES, MARK_TEAMS, markColourName, markTint, teamOf, type MarkColour } from '../../shared/mark-colour.ts';
import { h } from '../lib/dom.ts';
import { closeColourChooser, colourChooserOpen, openColourChooser } from './bot-colour.ts';

export interface MarkColoursOptions {
  value: MarkColour | null;
  /** The letters the Custom chooser's preview wears (the project's or the folder's first). */
  letters: string;
  /** The popover the row stands in: when it goes, the chooser goes with it. */
  host: HTMLElement;
  pick: (colour: MarkColour | null) => void;
}

export interface MarkColours {
  el: HTMLElement;
  /** Gives the keyboard to the swatch in use. */
  focus: () => void;
}

/** A swatch's dot: the colour by night and by day (what a sign is drawn in), none as a ring with a stroke across. */
function dot(colour: MarkColour | null): HTMLElement {
  const el = h('span', { class: `mkc-dot${colour === null ? ' none' : ''}`, attrs: { 'aria-hidden': 'true' } });
  if (colour) {
    const tint = markTint(colour);
    el.style.setProperty('--tint-night', tint.night);
    el.style.setProperty('--tint-day', tint.day);
  }
  return el;
}

export function markColours(options: MarkColoursOptions): MarkColours {
  let value = options.value;
  const choices: Array<MarkColour | null> = [null, ...Array.from({ length: MARK_TEAMS }, (_, n) => `team-${n}`)];
  const group = h('div', { class: 'mkc-row', attrs: { role: 'radiogroup', 'aria-label': 'Colour' } });
  const swatches = choices.map((colour, index) =>
    h(
      'button',
      {
        class: 'mkc-swatch',
        type: 'button',
        title: colour === null ? 'No colour' : MARK_TEAM_NAMES[teamOf(colour)!]!,
        dataset: { colour: colour ?? 'none' },
        attrs: { role: 'radio', 'aria-checked': 'false', 'aria-label': markColourName(colour), tabindex: '-1' },
        on: {
          click: () => choose(colour),
          keydown: (event) => {
            const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
            if (step === 0) return;
            event.preventDefault();
            const next = (index + step + choices.length) % choices.length;
            choose(choices[next]!);
            swatches[next]!.focus();
          },
        },
      },
      dot(colour),
    ),
  );
  const custom = h('button', {
    class: 'mkc-swatch mkc-custom',
    type: 'button',
    attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    on: {
      click: () => {
        // A second press closes it (the swatch is its toggle).
        if (colourChooserOpen()) return closeColourChooser();
        openColourChooser({ anchor: custom, again: () => (custom.isConnected ? custom : null), host: options.host, value: value && teamOf(value) === null ? value : null, letters: options.letters, choose: (hex) => choose(hex) });
      },
    },
  });
  group.append(...swatches);
  const el = h('div', { class: 'mkc' }, group, custom);

  const reflect = (): void => {
    const own = value !== null && teamOf(value) === null;
    for (const [index, swatch] of swatches.entries()) {
      const on = choices[index] === value;
      swatch.setAttribute('aria-checked', String(on));
      swatch.classList.toggle('on', on);
      swatch.tabIndex = on || (own && index === 0) || (value === null && index === 0) ? 0 : -1;
    }
    custom.classList.toggle('on', own);
    custom.setAttribute('aria-pressed', String(own));
    custom.title = own ? `Your colour ${value}` : 'Custom colour…';
    custom.setAttribute('aria-label', own ? `Custom colour, ${value}: change` : 'Custom colour…');
    custom.replaceChildren(own ? dot(value) : h('span', { class: 'mkc-wheel', attrs: { 'aria-hidden': 'true' } }));
  };
  const choose = (colour: MarkColour | null): void => {
    if (colour === value) return;
    value = colour;
    reflect();
    options.pick(colour);
  };
  reflect();
  return {
    el,
    focus: () => (swatches.find((swatch) => swatch.tabIndex === 0) ?? swatches[0]!).focus(),
  };
}
