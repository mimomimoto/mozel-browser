// The dashboard's styles: five ways to draw the same board, the first the default. A style chooses fonts, frames, rules,
// marks, density and where the accent is used; its colours are always the space's (the browser's colour setting). Pure.

export const DASH_STYLES = ['quiet-desk', 'star-chart', 'mission', 'morning-paper', 'sumi-night'] as const;
export type DashStyle = (typeof DASH_STYLES)[number];
export const DEFAULT_DASH_STYLE: DashStyle = 'quiet-desk';

/** Each style's name, and what it is for (the choice's tooltip in Settings). */
export const DASH_STYLE_SAYS: Record<DashStyle, { name: string; for: string }> = {
  'quiet-desk': { name: 'Quiet Desk', for: 'Every day: soft cards, room to breathe, one sans' },
  'star-chart': { name: 'Star Chart', for: 'At a glance: the more a widget calls for you, the bigger the dot before its title' },
  mission: { name: 'Mission', for: 'For many widgets: packed panels, lamps, times first and when each was read' },
  'morning-paper': { name: 'Morning Paper', for: 'To read: each widget says its state in one sentence, its source at the foot' },
  'sumi-night': { name: 'Sumi Night', for: 'Quiet: no frames, mincho, a crest for each kind of source' },
};

/** A value read back from disk or sent by a page: one of the five, else the default. */
export function dashStyleOf(raw: unknown): DashStyle {
  return typeof raw === 'string' && (DASH_STYLES as readonly string[]).includes(raw) ? (raw as DashStyle) : DEFAULT_DASH_STYLE;
}

/**
 * How many rows fewer a list or a ranking draws in a style than the board's own count for its size: Mission's foot
 * ("As of 9:05 · Every 15 min") takes a line (a list at M shows three rows, at L eight).
 */
export function rowsFewer(style: DashStyle): number {
  return style === 'mission' ? 1 : 0;
}

/** The longest name the dashboard is given (a row of the sidebar shows about 24 characters before it is cut). */
export const DASHBOARD_NAME_MAX = 40;

/**
 * A name given to the dashboard on its row, as it is kept:
 * one line, spaces folded, at most `DASHBOARD_NAME_MAX` characters. Empty means the dashboard is called "Dashboard".
 */
export function cleanDashboardName(raw: string): string {
  return [...raw.replace(/\s+/g, ' ').trim()].slice(0, DASHBOARD_NAME_MAX).join('').trim();
}

/** What the dashboard is called: the name the user gave it, else "Dashboard". */
export function dashboardName(name: string | null | undefined): string {
  const clean = cleanDashboardName(name ?? '');
  return clean === '' ? 'Dashboard' : clean;
}
