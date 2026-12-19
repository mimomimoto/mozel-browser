// The parts every Settings page is built from (components/settings.ts and its panes): a group's heading with its icon,
// a row of a label and its control, and the controls themselves (segmented choices, a switch, a number stepper).

import { h, icon, type IconName } from '../lib/dom.ts';

/** Each group's icon by heading (a host's group shows the host's own mark instead). */
const HEAD_ICONS: Record<string, IconName> = {
  'Default browser': 'globe',
  Tabs: 'stack',
  Files: 'folder',
  'Import from another browser': 'import',
  Theme: 'moon',
  Accent: 'drop',
  Window: 'monitor',
  'Mozel’s own AI': 'spark',
  Conversations: 'bubble',
  'Keys for other services': 'key',
  'Mozel’s tools for agents': 'globe',
  'When Mozel tells you': 'bell',
  'Font and colours': 'type',
  'Trackers and ads': 'shield',
  Search: 'search',
  'Clear browsing data': 'broom',
  'Site permissions': 'lock',
  'Saved passwords': 'key',
  'Add a password': 'plus',
  'Installed extensions': 'puzzle',
  Commands: 'command',
  'From anywhere': 'globe',
  Scripts: 'terminal',
  'Keys that stay as they are': 'lock',
  Updates: 'reload',
  'Back up and restore': 'archive',
};

/** A group's icon: by heading, or by kind for a heading that carries a name (a space's colours, the version). */
function headIcon(title: string): IconName {
  return HEAD_ICONS[title] ?? (title.startsWith('Colours') ? 'palette' : title.startsWith('Mozel ') ? 'info' : 'settings');
}

/** A group's heading: its icon (hidden from screen readers), then its text. */
export function headTitle(title: string): HTMLElement {
  return h('h3', {}, icon(headIcon(title), 16), title);
}

export function sectionHead(title: string, sub: string): HTMLElement {
  return h('div', { class: 'section-head' }, headTitle(title), h('p', { class: 'sub' }, sub));
}

export function row(label: string, control: HTMLElement): HTMLElement {
  return h('div', { class: 'setting-row' }, h('span', { class: 'label' }, label), control);
}

export function segmented<T extends string>(options: ReadonlyArray<{ id: T; label: string; hint?: string }>, value: T, onChange: (id: T) => void, disabled = false): HTMLElement {
  const el = h('div', { class: `segmented${disabled ? ' disabled' : ''}` });
  for (const option of options) {
    el.appendChild(
      h(
        'button',
        { class: `seg${option.id === value ? ' on' : ''}`, title: option.hint ?? '', disabled, on: { click: () => option.id !== value && onChange(option.id) } },
        option.label,
      ),
    );
  }
  return el;
}

export function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const btn = h(
    'button',
    { class: `toggle${value ? ' on' : ''}`, attrs: { role: 'switch', 'aria-checked': String(value) }, on: { click: () => onChange(!value) } },
    h('span', { class: 'knob' }),
  );
  return label ? h('label', { class: 'toggle-row' }, btn, h('span', {}, label)) : btn;
}

export function stepper(value: number, min: number, max: number, step: number, onChange: (v: number) => void, unit = ''): HTMLElement {
  const input = h('input', { class: 'field num', value: String(value), spellcheck: false, attrs: { inputmode: 'decimal' } });
  const commit = (next: number) => {
    const clamped = Math.min(max, Math.max(min, next));
    if (Number.isFinite(clamped) && clamped !== value) onChange(clamped);
    else input.value = String(value);
  };
  input.addEventListener('change', () => commit(Number(input.value)));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') commit(Number(input.value));
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      commit(value + step);
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      commit(value - step);
    }
  });
  return h(
    'div',
    { class: 'stepper' },
    h('button', { class: 'step', title: 'Decrease', disabled: value <= min, on: { click: () => commit(value - step) } }, '−'),
    input,
    h('button', { class: 'step', title: 'Increase', disabled: value >= max, on: { click: () => commit(value + step) } }, '+'),
    unit ? h('span', { class: 'unit' }, unit) : null,
  );
}
