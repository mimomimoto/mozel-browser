// What an imported Mozel export may change in the settings. An export comes from elsewhere: it is read as data, never as
// instructions for this machine. Pure.

import { invokeSchemas } from '../shared/ipc.ts';

/**
 * Appearance and behaviour settings. Deliberately excluded:
 * - ownScripts: they carry commands;
 * - projectEnv, trayKeep, worktreeDir: they belong to folders on this machine;
 * - t3, orca, mozelAi, agentTools: which programs and models here Mozel speaks with, and which may speak with it;
 * - updates: where the app fetches its next version from;
 * - downloadsDir, askWhereToSave, notesDir: folders on this machine, and whether files land in one without asking;
 * - summonShortcut, floatShortcut, windowShotShortcut: system-wide keys; shortcuts, scriptKeys: this keyboard's and this
 *   user's keys;
 * - searchTemplate: the search engine is Google, not a setting;
 * - blockTrackers, extensionUpdates, lightModel: what leaves this machine while the user browses or works, or by itself;
 * - shell, siteZoom: this window's layout and the user's zoom levels here.
 * A key the schema lacks is left out.
 */
export const IMPORTABLE_SETTINGS = [
  'theme',
  'darkSites',
  'externalLinks',
  'archiveAfterHours',
  'clearSettledAfterDays',
  'notifications',
  'startup',
  'uiScale',
  'material',
  'autoPip',
  'terminal',
  'agentSendKey',
  'reviewSplit',
  'reviewIgnoreSpace',
] as const;

/**
 * The applicable part of an imported settings object: known keys, each validated against the same schema as a change
 * from the Settings page. `left` names what was not taken.
 */
export function importableSettings(raw: unknown): { patch: Record<string, unknown>; left: string[] } {
  const patch: Record<string, unknown> = {};
  const left: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { patch, left };
  const schema = invokeSchemas['settings:set'];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(IMPORTABLE_SETTINGS as readonly string[]).includes(key)) {
      left.push(key);
      continue;
    }
    try {
      patch[key] = (schema.parse({ [key]: value }) as Record<string, unknown>)[key];
    } catch {
      left.push(key);
    }
  }
  return { patch, left };
}
