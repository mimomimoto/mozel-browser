// What a Mozel export may change in the settings when it is imported. An export is a file from
// somewhere else: it is read as data, never as instructions for this machine. Pure.

import { invokeSchemas } from '../shared/ipc.ts';

/**
 * How the app looks and behaves. Left out on purpose:
 * - ownScripts, dictation: they carry commands (a script of one's own may even run by itself);
 * - updates: where this app fetches its next version from;
 * - downloadsDir, askWhereToSave, notesDir: folders on this machine, and whether files land in
 *   one without a question;
 * - summonShortcut: a system-wide key; shortcuts: the keys of this keyboard and this user's hands;
 * - searchTemplate, searchEngines: the search engine is Google, not a setting, and there are no
 *   site search keywords;
 * - blockTrackers, extensionUpdates, lightModel: what leaves this machine while
 *   the user browses or works, or by itself;
 * - shell, siteZoom: this window's own shape and what the user zoomed here.
 * Keys of older builds that are no longer settings (attention, settleAfterDays, clearByProject,
 * sleepAfterMinutes, agentsGentle, defaultZoom, themes, agentPresets, savedPrompts, …) are left where they are in an export,
 * as is any key the schema does not have.
 */
export const IMPORTABLE_SETTINGS = [
  'theme',
  'accent',
  'colour',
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
  'agentsAwake',
] as const;

/**
 * The part of an imported settings object that may be applied: known keys, each checked against
 * the same schema a change from the Settings page goes through. `left` names what was not taken.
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
