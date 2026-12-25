// The parts every Settings page is built from (components/settings.ts and its panes): a group's heading with its icon,
// a row of a label and its control, and the controls themselves (segmented choices, a switch, a number stepper).

import { h, icon, type IconName } from '../lib/dom.ts';

/** Each group's icon by heading (a host's group shows the host's own mark instead). */
const HEAD_ICONS: Record<string, IconName> = {
  'Default browser': 'globe',
  Tabs: 'stack',
  Files: 'folder',
  'Import from another browser': 'import',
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

/** A group's icon: by heading, or by kind for a heading that carries a name (the version). */
function headIcon(title: string): IconName {
  return HEAD_ICONS[title] ?? (title.startsWith('Mozel ') ? 'info' : 'settings');
}

/** A group's heading: its icon (hidden from screen readers), then its text. */
export function headTitle(title: string): HTMLElement {
  return h('h3', {}, icon(headIcon(title), 16), title);
}

export function sectionHead(title: string, sub: string): HTMLElement {
  return h('div', { class: 'section-head' }, headTitle(title), h('p', { class: 'sub' }, sub));
}

export function row(label: string, control: HTMLElement): HTMLElement {
  if (label !== '') nameControls(label, control);
  return h('div', { class: 'setting-row' }, h('span', { class: 'label' }, label), control);
}

/** A switch, a group of choices and a stepper have no words of their own: a screen reader hears the row's. */
function nameControls(label: string, control: HTMLElement): void {
  const parts = (selector: string): HTMLElement[] => [...(control.matches(selector) ? [control] : []), ...control.querySelectorAll<HTMLElement>(selector)];
  for (const el of parts('.toggle, .segmented, .stepper .field')) if (!el.hasAttribute('aria-label') && !el.closest('label')) el.setAttribute('aria-label', label);
  for (const step of parts('.stepper .step')) step.setAttribute('aria-label', `${label}: ${step.title.toLowerCase()}`);
}

/** `again`: a choice that opens something to choose in (a folder) answers a press also while it is the one chosen. */
export function segmented<T extends string>(options: ReadonlyArray<{ id: T; label: string; hint?: string; again?: boolean }>, value: T, onChange: (id: T) => void, disabled = false): HTMLElement {
  const el = h('div', { class: `segmented${disabled ? ' disabled' : ''}`, attrs: { role: 'group' } });
  for (const option of options) {
    el.appendChild(
      h(
        'button',
        { class: `seg${option.id === value ? ' on' : ''}`, title: option.hint ?? '', disabled, attrs: { 'aria-pressed': String(option.id === value) }, on: { click: () => (option.again === true || option.id !== value) && onChange(option.id) } },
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
  // The next step starts from the last one, also before the row is drawn again.
  let now = value;
  const commit = (next: number) => {
    const clamped = Math.min(max, Math.max(min, next));
    const taken = Number.isFinite(clamped) && clamped !== now;
    if (taken) now = clamped;
    input.value = String(now);
    if (taken) onChange(now);
  };
  // An emptied field is no number (`Number('')` is 0): the value stands. Full-width digits are digits.
  const typed = (): number => (input.value.trim() === '' ? NaN : Number(input.value.normalize('NFKC')));
  input.addEventListener('change', () => commit(typed()));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') commit(typed());
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      commit(now + step);
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      commit(now - step);
    }
  });
  return h(
    'div',
    { class: 'stepper' },
    h('button', { class: 'step', title: 'Decrease', disabled: value <= min, on: { click: () => commit(now - step) } }, '−'),
    input,
    h('button', { class: 'step', title: 'Increase', disabled: value >= max, on: { click: () => commit(now + step) } }, '+'),
    unit ? h('span', { class: 'unit' }, unit) : null,
  );
}
