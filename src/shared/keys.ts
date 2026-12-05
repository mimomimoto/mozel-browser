// Keyboard shortcut labels are written once, in macOS glyphs (⌘ ⇧ ⌥ ⌃). On Windows and Linux
// the same label reads "Ctrl+Shift+…", and ⌘ becomes Ctrl. Menu accelerators do the same with
// Electron's CommandOrControl; the two must stay in step (src/main/menu.ts).

export type Platform = 'darwin' | 'win32' | 'linux';

const KEY_NAMES: Record<string, string> = { '↩': 'Enter', '⇥': 'Tab', '⎋': 'Esc', '⌫': 'Backspace', '␣': 'Space' };

/** Rewrites every glyph combination in `text` for the platform; macOS text comes back unchanged. */
export function formatKeys(text: string, platform: Platform): string {
  if (platform === 'darwin') return text;
  return text.replace(/([⌃⌥⇧⌘]+)(\S)/gu, (_match, mods: string, key: string) => {
    const parts: string[] = [];
    // ⌃⌘ pairs (next/previous split) have no Ctrl+Ctrl equivalent: they become Ctrl+Alt+Shift.
    const both = mods.includes('⌃') && mods.includes('⌘');
    if (mods.includes('⌃') || mods.includes('⌘')) parts.push('Ctrl');
    if (mods.includes('⌥') || both) parts.push('Alt');
    if (mods.includes('⇧') || both) parts.push('Shift');
    return `${parts.join('+')}+${KEY_NAMES[key] ?? key.toUpperCase()}`;
  });
}
