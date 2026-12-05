// What a profile held of the settings Mozel no longer has: saved prompts, terminal presets, the door's rules for calls
// from outside, and the keys and sign-ins of agents outside Mozel (the mozel command's among them). The stores no longer
// read them, and write their files back without them; so that nothing the user made is lost, the first start that finds
// any of them writes them once to a file of their own in the profile (`removed-settings-<date>.json`, readable by the
// user only), and says nothing about it.
//
// No secret is copied: not a key's token, not a rule's address (its id is its secret), not the value of a preset's
// environment line (only its name). Nothing is taken out of the old files here, and nothing is sent anywhere.

import { existsSync, readdirSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AGENT_PRESETS } from '../shared/ipc.ts';
import { readJsonFile } from './store.ts';

/** The name of the file, by the local date it is written on. */
const FILE = /^removed-settings-\d{4}-\d{2}-\d{2}\.json$/;

/** What is kept of the removed settings, as written to the file. */
export interface RemovedSettings {
  version: 1;
  written: string;
  note: string;
  savedPrompts: Array<{ name: string; text: string }>;
  presets: Array<Record<string, unknown>>;
  doorRules: Array<{ title: string; prompt: string; presetId: string; folder: string; isolation: string; createdAt: number | null }>;
  doorKeys: Array<{ name: string; level: string; via: string; createdAt: number | null; expiresAt: number | null; mozelCommand: boolean }>;
}

const NOTE =
  'Mozel no longer has these settings: saved prompts, terminal presets, the door’s rules for calls from outside, and the keys and sign-ins of agents outside Mozel. This is what this profile held of them, kept once for you to read. No key, token or rule address is in it; the old keys and rule addresses let nothing in any more.';

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record).filter((one): one is Record<string, unknown> => one !== null) : []);
const text = (value: unknown, max = 20_000): string | null => (typeof value === 'string' && value !== '' ? value.slice(0, max) : null);
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A preset as kept: what it was called and what it started; of its environment, the names alone. */
function presetOf(raw: Record<string, unknown>): Record<string, unknown> | null {
  const id = text(raw['id'], 64);
  const name = text(raw['name'], 60);
  const command = typeof raw['command'] === 'string' ? raw['command'].slice(0, 500) : null;
  const args = Array.isArray(raw['args']) ? raw['args'].filter((arg): arg is string => typeof arg === 'string').slice(0, 50) : [];
  if (id === null || name === null || command === null) return null;
  // One of Mozel's own three, as it came: nothing of the user's to keep.
  const own = AGENT_PRESETS.find((preset) => preset.id === id);
  const extra = ['driver', 'model', 'access', 'plan', 'use', 'account'].filter((key) => raw[key] !== undefined);
  if (own && own.name === name && own.command === command && args.length === 0 && raw['kind'] === own.kind && extra.length === 0 && raw['env'] === undefined) return null;
  const env = Array.isArray(raw['env']) ? raw['env'].filter((line): line is string => typeof line === 'string').map((line) => line.split('=')[0]!.trim()).filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) : [];
  return {
    id,
    name,
    kind: raw['kind'] === 'shell' ? 'shell' : 'agent',
    command,
    args,
    ...Object.fromEntries(extra.flatMap((key) => (['string', 'boolean'].includes(typeof raw[key]) ? [[key, raw[key]]] : []))),
    ...(env.length > 0 ? { envNames: env } : {}),
  };
}

/** What the profile's files hold of the removed settings; null when they hold none. */
export async function removedSettingsOf(userData: string, now: Date = new Date()): Promise<RemovedSettings | null> {
  const settings = record(await readJsonFile(path.join(userData, 'settings.json'))) ?? {};
  const door = record(await readJsonFile(path.join(userData, 'door.json'))) ?? {};
  const savedPrompts = list(settings['savedPrompts']).flatMap((one) => {
    const name = text(one['name'], 40);
    const words = text(one['text']);
    return name !== null && words !== null ? [{ name, text: words }] : [];
  });
  const presets = list(settings['agentPresets']).map(presetOf).filter((one): one is Record<string, unknown> => one !== null);
  const doorRules = list(door['hooks']).flatMap((one) => {
    const prompt = text(one['prompt']);
    if (prompt === null) return [];
    return [{ title: text(one['title'], 200) ?? prompt.split('\n')[0]!.slice(0, 72), prompt, presetId: text(one['presetId'], 64) ?? '', folder: text(one['folder'], 4096) ?? '', isolation: one['isolation'] === 'worktree' ? 'worktree' : 'local', createdAt: time(one['createdAt']) }];
  });
  const doorKeys = list(door['keys']).flatMap((one) => {
    const name = text(one['name'], 60);
    if (name === null) return [];
    return [{ name, level: one['level'] === 'tasks' ? 'tasks' : 'read', via: one['via'] === 'browser' ? 'browser' : 'key', createdAt: time(one['createdAt']), expiresAt: time(one['expiresAt']), mozelCommand: one['command'] === true }];
  });
  if (savedPrompts.length + presets.length + doorRules.length + doorKeys.length === 0) return null;
  return { version: 1, written: now.toISOString(), note: NOTE, savedPrompts, presets, doorRules, doorKeys };
}

/** The file's name for a day, by the local date. */
export function removedSettingsFile(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `removed-settings-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
}

/**
 * Writes what the profile held of the removed settings to its file, once: not when such a file is there already (of
 * any day), and not when there is nothing to keep. Returns the file written, or null. Run before any store writes its
 * file back.
 */
export async function keepRemovedSettings(userData: string, now: Date = new Date()): Promise<string | null> {
  if (!existsSync(userData) || readdirSync(userData).some((name) => FILE.test(name))) return null;
  const kept = await removedSettingsOf(userData, now);
  if (kept === null) return null;
  const file = path.join(userData, removedSettingsFile(now));
  // `wx`: a file of that name is never written over.
  await writeFile(file, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  await chmod(file, 0o600);
  return file;
}
