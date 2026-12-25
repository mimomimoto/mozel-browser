// Settings › Terminal: one font, size and set of colours for every terminal (the colours also for code in a review's
// diff), and whether sessions outlive Mozel in tmux.

import { DEFAULT_TERMINAL_SETTINGS, TERMINAL_FIXED, type Settings, type TerminalSettings } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { terminalLook } from '../lib/term-look.ts';
import { row, sectionHead, segmented, stepper, toggle } from './settings-rows.ts';
import type { SettingsPanel } from './settings.ts';

const FONTS: Array<{ name: string; family: string }> = [
  { name: 'SF Mono', family: '"SF Mono", Menlo, Monaco, monospace' },
  { name: 'Menlo', family: 'Menlo, Monaco, monospace' },
  { name: 'JetBrains Mono', family: '"JetBrains Mono", "SF Mono", Menlo, monospace' },
  { name: 'Fira Code', family: '"Fira Code", "SF Mono", Menlo, monospace' },
  { name: 'IBM Plex Mono', family: '"IBM Plex Mono", "SF Mono", Menlo, monospace' },
];

/** The font choices: a sample of each, and a field for any other family. */
function fontPicker(current: string, onChange: (family: string) => void): HTMLElement {
  const known = FONTS.find((f) => f.family === current);
  const options = h('div', { class: 'options fonts', attrs: { role: 'group', 'aria-label': 'Font' } });
  for (const font of FONTS) {
    const sample = h('span', { class: 'sample' }, 'Aa 0 {}');
    sample.style.fontFamily = font.family;
    options.appendChild(
      h('button', { class: `option font${font.family === current ? ' selected' : ''}`, attrs: { 'aria-label': font.name, 'aria-pressed': String(font.family === current) }, on: { click: () => onChange(font.family) } }, sample, h('span', { class: 'name' }, font.name)),
    );
  }
  const custom = h('input', { class: 'field mono', value: known ? '' : current, placeholder: 'Custom family, e.g. "Berkeley Mono", monospace', spellcheck: false, attrs: { 'aria-label': 'Font: another family' } });
  // Return, or leaving the field.
  custom.addEventListener('change', () => {
    if (custom.value.trim()) onChange(custom.value.trim());
  });
  return h('div', { class: 'stack' }, options, custom);
}

/** One colour choice for terminal output and code in a review's diff. */
const PALETTES: Array<{ id: TerminalSettings['palette']; name: string; hint: string }> = [
  { id: 'muted', name: 'Muted', hint: 'Greys with soft colour' },
  { id: 'standard', name: 'Colour', hint: 'Ordinary ANSI colours in a terminal, stronger colours for code' },
  { id: 'mono', name: 'Mono', hint: 'No colour: black and white, weight and tone only' },
];

/** What the pane reads and calls on the Settings page. */
type Host = Pick<SettingsPanel, 'render' | 'report' | 'save' | 'settings'>;

export class TerminalPane {
  private readonly host: Host;
  /** tmux path, '' when absent, null until asked. */
  private tmux: string | null = null;

  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Terminal: font, size and colours (of terminal output and of code in a review's diff), where a new terminal starts,
   * and the sessions kept in tmux.
   */
  codeSection(settings: Settings): HTMLElement {
    const term = settings.terminal;
    const set = (patch: Partial<TerminalSettings>) => void this.host.save({ terminal: { ...(this.host.settings ?? settings).terminal, ...patch } });
    if (this.tmux === null) {
      void api
        .invoke('term:tmux')
        .then(({ path }) => {
          this.tmux = path ?? '';
          this.host.render();
        })
        .catch(() => (this.tmux = ''));
    }
    const preview = h(
      'div',
      { class: `term-preview palette-${term.palette}` },
      h('div', {}, h('span', { class: 'c-muted' }, '~/mozel '), h('span', { class: 'c-fg' }, 'on '), h('span', { class: 'c-green' }, 'main'), h('span', { class: 'c-muted' }, ' · '), h('span', { class: 'c-yellow' }, '2 changed')),
      h('div', {}, h('span', { class: 'c-fg' }, '$ npm run check'), h('span', { class: `cursor ${TERMINAL_FIXED.cursorStyle}${TERMINAL_FIXED.cursorBlink ? ' blink' : ''}` })),
      h('div', {}, h('span', { class: 'c-green' }, '✓ '), h('span', { class: 'c-fg' }, 'typecheck · lint · 42 tests '), h('span', { class: 'c-blue' }, '1.8s')),
      h('div', {}, h('span', { class: 'c-red' }, '✗ '), h('span', { class: 'c-fg' }, 'tests/shell.test.ts '), h('span', { class: 'c-magenta' }, 'timed out')),
    );
    // The preview uses the colours a terminal will, computed in the same place (lib/term-look.ts).
    const look = terminalLook(term);
    const theme = look.theme;
    // On the pane's own ground, with text at full ink as a terminal draws it: faded as a whole, the sample read fainter
    // than any terminal does.
    const colours = { bg: look.pane, fg: theme.foreground, muted: theme.brightBlack, red: theme.red, green: theme.green, yellow: theme.yellow, blue: theme.blue, magenta: theme.magenta };
    for (const [name, value] of Object.entries(colours)) if (value) preview.style.setProperty(`--pv-${name}`, value);
    preview.style.fontFamily = term.fontFamily;
    preview.style.fontSize = `${term.fontSize}px`;
    preview.style.lineHeight = String(TERMINAL_FIXED.lineHeight);
    const part = (kind: string, text: string): HTMLElement => h('span', { class: kind }, text);
    // A few lines in the code colours (the page carries them as --syn-...: renderer/lib/code-colours.ts).
    const code = h(
      'div',
      { class: 'code-preview', attrs: { 'aria-hidden': 'true' } },
      h('div', {}, part('c', '// Greets whoever comes by')),
      h('div', {}, part('k', 'export function '), part('f', 'greet'), part('o', '('), 'name', part('o', ': '), part('t', 'string'), part('o', ', '), 'times ', part('o', '= '), part('n', '2'), part('o', '): '), part('t', 'string'), part('o', ' {')),
      h('div', {}, '  ', part('k', 'const '), 'words ', part('o', '= '), part('s', '`hello, ${name}`'), part('o', ';')),
      h('div', {}, '  ', part('k', 'return '), 'words', part('o', '.'), part('f', 'repeat'), part('o', '('), 'times', part('o', ');')),
      h('div', {}, part('o', '}')),
    );
    code.style.fontFamily = term.fontFamily;
    code.style.fontSize = `${term.fontSize}px`;
    return h(
      'section',
      {},
      sectionHead('Font and colours', 'For every terminal, and for code in a review. Changes apply at once.'),
      preview,
      code,
      row('Font', fontPicker(term.fontFamily, (family) => set({ fontFamily: family }))),
      row('Size', stepper(term.fontSize, 8, 32, 0.5, (v) => set({ fontSize: v }), 'px')),
      row(
        'Colours',
        segmented(
          PALETTES.map((p) => ({ id: p.id, label: p.name, hint: p.hint })),
          term.palette,
          (id) => set({ palette: id }),
        ),
      ),
      // Where a new terminal starts: home, the front project, or a folder of the user's.
      row(
        'Start in',
        h(
          'div',
          { class: 'row-inline' },
          segmented(
            [
              { id: 'home', label: 'Home', hint: 'Your home folder' },
              { id: 'project', label: 'Project', hint: 'The project in front, else your home folder' },
              { id: 'folder', label: 'Folder', hint: 'A folder you choose', again: true },
            ],
            term.startIn === 'home' || term.startIn === 'project' ? term.startIn : 'folder',
            (id) => {
              if (id !== 'folder') return set({ startIn: id });
              void api
                .invoke('terminal:pick-dir')
                .then(({ path }) => {
                  if (path) set({ startIn: path });
                })
                .catch(this.host.report);
            },
          ),
          term.startIn !== 'home' && term.startIn !== 'project' ? h('span', { class: 'hint', title: term.startIn }, term.startIn.replace(/^\/Users\/[^/]+/, '~')) : null,
        ),
      ),
      row(
        'Keep sessions',
        h(
          'div',
          { class: 'row-inline' },
          toggle('', term.persistSessions, (v) => set({ persistSessions: v })),
          h('span', { class: 'hint' }, this.tmux === null ? 'Checking for tmux…' : this.tmux ? `Shells run in Mozel’s own tmux (${this.tmux}) and come back after a restart; tmux scrolls them` : 'No tmux here: shells start fresh after a restart (brew install tmux)'),
        ),
      ),
      h('div', { class: 'row-inline end' }, h('button', { class: 'btn ghost sm', on: { click: () => void this.host.save({ terminal: { ...DEFAULT_TERMINAL_SETTINGS } }) } }, 'Reset to defaults')),
    );
  }
}
