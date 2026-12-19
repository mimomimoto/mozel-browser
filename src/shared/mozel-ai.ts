// The AI Mozel itself asks, as opposed to the agents the user converses with: questions about a page, a board's AI
// panel, the small helpers (a task's name, the score's summaries, a project's suggestions) and the one-shot
// asks of the editor and the terminal. The user chooses host, provider instance, model and effort in Settings › Agents
// › Mozel's own AI, once as the default and optionally per use. The lists come from the host's catalog
// (`AgentHost.modelCatalog`); nothing here knows a host's protocol.

import { HOST_INFO, isHostId, type AgentHostId } from './agent-hosts.ts';

/** The uses, in the order Settings lists them. */
export const AI_USES = ['quick', 'page', 'boards', 'helpers', 'once'] as const;
export type AiUse = (typeof AI_USES)[number];

/** Each use's label and description in Settings. */
export const AI_USE_WORDS: Readonly<Record<AiUse, { name: string; says: string }>> = {
  // A quick chat's agent; unset means the host's own default.
  quick: { name: 'Quick chats', says: 'A chat for no project, begun from Quick Chat' },
  page: { name: 'Page questions', says: 'What you ask about a page, in the panel beside it' },
  boards: { name: 'Boards', says: 'The AI panel of a board: what it is asked about a board’s cards' },
  helpers: { name: 'Helpers', says: 'A task’s name, the score’s summaries and a project’s suggestions: small asks of their own' },
  once: { name: 'One-shot asks', says: 'A command asked for in words in a terminal, a project’s wiki: asked once, as a short conversation of its host' },
};

/** One choice: a host, one of its provider instances, a model (null: the provider's default) and an effort (null: the model's own). */
export interface AiChoice {
  hostId: AgentHostId;
  instanceId: string;
  model: string | null;
  effort: string | null;
}

/** The setting: the default, and a choice for each use that differs (absent: the default). */
export interface MozelAiSettings {
  default: AiChoice;
  uses: Partial<Record<AiUse, AiChoice>>;
}

/** The default: T3 Code's Claude instance on its small model, by the alias T3 lists (`haiku`, resolved by `pickModel`). */
export const DEFAULT_AI_CHOICE: Readonly<AiChoice> = { hostId: 't3', instanceId: 'claudeAgent', model: 'haiku', effort: null };

const ID_MAX = 120;

/** A choice read from a file or a patch, field by field; null when it is not valid. */
export function aiChoiceFrom(raw: unknown): AiChoice | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['hostId'] !== 'string' || !isHostId(r['hostId'])) return null;
  if (typeof r['instanceId'] !== 'string' || r['instanceId'].trim() === '' || r['instanceId'].length > ID_MAX) return null;
  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' && value.length <= ID_MAX ? value.trim() : null);
  return { hostId: r['hostId'], instanceId: r['instanceId'].trim(), model: text(r['model']), effort: text(r['effort']) };
}

/** The whole setting read from a file or a patch: the built-in default when the file has none; invalid uses are dropped. */
export function mozelAiFrom(raw: unknown): MozelAiSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const uses: Partial<Record<AiUse, AiChoice>> = {};
  const given = r['uses'] && typeof r['uses'] === 'object' ? (r['uses'] as Record<string, unknown>) : {};
  for (const use of AI_USES) {
    const choice = aiChoiceFrom(given[use]);
    if (choice) uses[use] = choice;
  }
  return { default: aiChoiceFrom(r['default']) ?? { ...DEFAULT_AI_CHOICE }, uses };
}

/** The choice a use runs on: its own where it has one, else the default. */
export const aiChoiceFor = (settings: MozelAiSettings, use: AiUse): AiChoice => settings.uses[use] ?? settings.default;

/**
 * Migrates the former Settings › Agents › Page questions row (a Mozel preset and a model) into the new setting, once.
 * The preset's program picks T3's instance (Codex's program: `codex`, any other: `claudeAgent`); the model is the
 * chosen one, else what the row ran on (Claude's `haiku`; Codex's own default). Null when the row was never touched.
 */
export function pageChoiceFromOld(pageChat: { presetId: string | null; model: string | null }, presets: ReadonlyArray<{ id: string; command: string; args?: string[] }>): AiChoice | null {
  if (pageChat.presetId === null && pageChat.model === null) return null;
  const preset = presets.find((one) => one.id === pageChat.presetId);
  const program = preset ? (preset.command.split('/').pop() ?? '') : '';
  const codex = /codex/i.test(program) || (preset?.args ?? []).some((arg) => /codex/i.test(arg));
  return { hostId: 't3', instanceId: codex ? 'codex' : 'claudeAgent', model: pageChat.model ?? (codex ? null : 'haiku'), effort: null };
}

// ----- a host's catalog ---------------------------------------------------------------------------

/** A model a provider offers, as the host lists it: id (T3's slug), name, aliases, supported efforts. */
export interface HostModel {
  id: string;
  name: string;
  aliases: string[];
  isDefault: boolean;
  efforts: string[];
}

/** A host's provider instance that can run a thread now (enabled and ready), with its models. */
export interface HostProvider {
  instanceId: string;
  name: string;
  models: HostModel[];
}

/** What one host offers Mozel's own AI: its ready providers; empty when the host has no catalog or is unreachable. */
export interface HostModelCatalog {
  hostId: AgentHostId;
  name: string;
  /** Why the list is empty, in the host's words (off, not paired, not running); null when it is not. */
  why: string | null;
  /** The host is turned off in Settings; absent means on. */
  off?: boolean;
  providers: HostProvider[];
}

/**
 * The model a choice names among a provider's, as the host would resolve it: by id, alias, or a word of the id
 * (`haiku` picks the current Haiku). Null when none matches; the host then runs its own default.
 */
export function pickModel(models: ReadonlyArray<Pick<HostModel, 'id' | 'aliases'>>, wanted: string | null): string | null {
  if (!wanted) return null;
  const exact = models.find((one) => one.id === wanted || one.aliases.includes(wanted));
  if (exact) return exact.id;
  return models.find((one) => one.id.includes(wanted))?.id ?? null;
}

/** The provider of a choice in the catalogs; null when the host is unreachable or the instance is not ready. */
export function providerOf(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): { catalog: HostModelCatalog; provider: HostProvider } | null {
  const catalog = catalogs.find((one) => one.hostId === choice.hostId);
  const provider = catalog?.providers.find((one) => one.instanceId === choice.instanceId);
  return catalog && provider ? { catalog, provider } : null;
}

/** The choice as a row shows it: "Claude · Claude Haiku 5.5 · low" from the catalog, the raw ids when the host does not list them. */
export function choiceWords(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): string {
  const found = providerOf(catalogs, choice);
  const modelId = found ? pickModel(found.provider.models, choice.model) : null;
  const model = found?.provider.models.find((one) => one.id === modelId);
  const parts = [found?.provider.name ?? choice.instanceId, model?.name ?? choice.model ?? 'its default model', ...(choice.effort ? [choice.effort] : [])];
  return parts.join(' · ');
}

/** Why a choice cannot run now; null when its host lists the provider. */
export function choiceWhyNot(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): string | null {
  const catalog = catalogs.find((one) => one.hostId === choice.hostId);
  if (!catalog) return `${HOST_INFO[choice.hostId].name} is not linked yet`;
  if (catalog.why) return catalog.why;
  if (!catalog.providers.some((one) => one.instanceId === choice.instanceId)) return `${catalog.name} has no provider “${choice.instanceId}” ready: choose another in Settings › Agents › Mozel’s own AI`;
  return null;
}

// ----- the agent menu -----------------------------------------------------------------------------

/** A model's family and version from its name: "Claude Opus 5.5" is family "claude opus" at [5, 5]. */
export function modelFamily(name: string): { family: string; version: number[] } {
  const found = name.match(/\d+(?:[.-]\d+)*/);
  const version = found ? found[0].split(/[.-]/).map(Number) : [];
  const family = name
    .replace(/\d+(?:[.-]\d+)*/g, ' ')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return { family, version };
}

const newer = (a: number[], b: number[]): boolean => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
};

/**
 * The models a menu shows for a provider: all of them up to `max`. Beyond that, the newest of each family, the host's
 * default and those in `keep` (the chosen one), in the host's order; the rest go behind "N more models…". Families are
 * read from names alone, so the default and the chosen model are always shown even when the rule cannot place them.
 */
export function shownModels<T extends Pick<HostModel, 'id' | 'name' | 'isDefault'>>(models: readonly T[], keep: ReadonlyArray<string | null> = [], max = 6): { shown: T[]; more: T[] } {
  if (models.length <= max) return { shown: [...models], more: [] };
  const best = new Map<string, T>();
  for (const one of models) {
    const { family, version } = modelFamily(one.name);
    const had = best.get(family);
    if (!had || newer(version, modelFamily(had.name).version)) best.set(family, one);
  }
  const chosen = new Set([...best.values()].map((one) => one.id));
  for (const one of models) if (one.isDefault || keep.includes(one.id)) chosen.add(one.id);
  return { shown: models.filter((one) => chosen.has(one.id)), more: models.filter((one) => !chosen.has(one.id)) };
}

/** A model's name on the chip, without the provider's word ("Claude Haiku 5.5" becomes "Haiku 5.5"). */
export const chipModelName = (name: string): string => name.replace(/^Claude\s+/, '');

/** The prefix of every helper ask's title ("Mozel asks: a title (…)"). */
export const HELPER_TITLE = 'Mozel asks';

/**
 * Whether a conversation is one of Mozel's helper asks rather than a user conversation. The page has no tags, so it
 * goes by the title (main/mozel-ai.ts checks the tag first).
 */
export function isHelperTitle(title: string): boolean {
  return title === HELPER_TITLE || title.startsWith(`${HELPER_TITLE}: `);
}
