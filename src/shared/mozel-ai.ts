// The AI Mozel itself asks: not the agents the user converses with, but the model behind what
// Mozel does by itself around them: questions about a page, the dashboard's AI-built widgets, the small helpers (a
// task's name, the score's summaries, a project's suggestions) and the one-shot asks of the editor and the terminal.
// The user chooses it in Settings › Agents › Mozel's own AI as host → provider (instance) → model (→ effort where the
// provider has it), once as the default and, where a use should differ, once per use ("Same as default" otherwise).
// The lists come live from the host's own catalog (`AgentHost.modelCatalog`); nothing here knows a host's protocol.

import { HOST_INFO, isHostId, type AgentHostId } from './agent-hosts.ts';

/** The uses, in the order Settings lists them. */
export const AI_USES = ['quick', 'page', 'dashboard', 'boards', 'helpers', 'once'] as const;
export type AiUse = (typeof AI_USES)[number];

/** What Settings says of each use: its row's label, and what the choice is used for. */
export const AI_USE_WORDS: Readonly<Record<AiUse, { name: string; says: string }>> = {
  // A quick chat's agent: unset, the host's own default.
  quick: { name: 'Quick chats', says: 'A chat for no project, begun from Quick Chat' },
  page: { name: 'Page questions', says: 'What you ask about a page, in the panel beside it' },
  dashboard: { name: 'Dashboard widgets', says: 'A widget built with an AI, and what a widget’s model run writes' },
  boards: { name: 'Boards', says: 'The AI panel of a board: what it is asked about a board’s cards' },
  helpers: { name: 'Helpers', says: 'A task’s name, the score’s summaries and a project’s suggestions: small asks of their own' },
  once: { name: 'One-shot asks', says: 'A command asked for in words in a terminal, a project’s wiki: asked once, as a short conversation of its host' },
};

/** One choice: a host, a provider instance of the host's, its model (null: the provider's default) and an effort (null: the model's own). */
export interface AiChoice {
  hostId: AgentHostId;
  instanceId: string;
  model: string | null;
  effort: string | null;
}

/** The setting: the default, and a choice of its own for each use that differs (absent: the same as the default). */
export interface MozelAiSettings {
  default: AiChoice;
  uses: Partial<Record<AiUse, AiChoice>>;
}

/**
 * As it comes: T3 Code's Claude instance on its small model, named by the alias T3 lists for it (`haiku`, resolved to
 * the slug of the day by `pickModel`).
 */
export const DEFAULT_AI_CHOICE: Readonly<AiChoice> = { hostId: 't3', instanceId: 'claudeAgent', model: 'haiku', effort: null };

const ID_MAX = 120;

/** A choice read from a file or a patch, field by field; null where it is not one. */
export function aiChoiceFrom(raw: unknown): AiChoice | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['hostId'] !== 'string' || !isHostId(r['hostId'])) return null;
  if (typeof r['instanceId'] !== 'string' || r['instanceId'].trim() === '' || r['instanceId'].length > ID_MAX) return null;
  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' && value.length <= ID_MAX ? value.trim() : null);
  return { hostId: r['hostId'], instanceId: r['instanceId'].trim(), model: text(r['model']), effort: text(r['effort']) };
}

/** The whole setting read from a file or a patch: the default as it comes where the file has none; a use that is not a choice is dropped. */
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
 * The old row of Settings › Agents › Page questions (a preset of Mozel's own and a model), carried into the new setting
 * once: the preset's program names T3's instance (Codex's program → `codex`, every other → `claudeAgent`), the model as
 * chosen, else what the row ran on ("Lightest it lists": Claude's `haiku`; Codex's own default). Null where the row was
 * never touched (the default stands).
 */
export function pageChoiceFromOld(pageChat: { presetId: string | null; model: string | null }, presets: ReadonlyArray<{ id: string; command: string; args?: string[] }>): AiChoice | null {
  if (pageChat.presetId === null && pageChat.model === null) return null;
  const preset = presets.find((one) => one.id === pageChat.presetId);
  const program = preset ? (preset.command.split('/').pop() ?? '') : '';
  const codex = /codex/i.test(program) || (preset?.args ?? []).some((arg) => /codex/i.test(arg));
  return { hostId: 't3', instanceId: codex ? 'codex' : 'claudeAgent', model: pageChat.model ?? (codex ? null : 'haiku'), effort: null };
}

// ----- a host's catalog ---------------------------------------------------------------------------

/** A model a provider offers, as the host lists it: its id (T3's slug), its name, its other names, the efforts it takes. */
export interface HostModel {
  id: string;
  name: string;
  aliases: string[];
  isDefault: boolean;
  efforts: string[];
}

/** A provider instance of a host's that can run a thread now (enabled and ready), with its models. */
export interface HostProvider {
  instanceId: string;
  name: string;
  models: HostModel[];
}

/** What one host offers Mozel's own AI: its providers that are ready; empty where the host has no catalog or is away. */
export interface HostModelCatalog {
  hostId: AgentHostId;
  name: string;
  /** Why the list is empty, in the host's words (off, not paired, not running); null when the list stands. */
  why: string | null;
  /** The host is turned off in Settings (the agent menu says so in its own words); absent: on. */
  off?: boolean;
  providers: HostProvider[];
}

/**
 * The model a choice names among a provider's, as the host would take it: by its id, one of its other names, or a word
 * of its id (`haiku` picks the Haiku of the day); null where none matches (the host then runs its own default).
 */
export function pickModel(models: ReadonlyArray<Pick<HostModel, 'id' | 'aliases'>>, wanted: string | null): string | null {
  if (!wanted) return null;
  const exact = models.find((one) => one.id === wanted || one.aliases.includes(wanted));
  if (exact) return exact.id;
  return models.find((one) => one.id.includes(wanted))?.id ?? null;
}

/** The provider of a choice in the catalogs, where its host lists it; null where the host is away or the instance is not ready. */
export function providerOf(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): { catalog: HostModelCatalog; provider: HostProvider } | null {
  const catalog = catalogs.find((one) => one.hostId === choice.hostId);
  const provider = catalog?.providers.find((one) => one.instanceId === choice.instanceId);
  return catalog && provider ? { catalog, provider } : null;
}

/** The choice in words, as a row says it: "Claude · Claude Haiku 5.5 · low" from the catalog, the ids where the host does not list them. */
export function choiceWords(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): string {
  const found = providerOf(catalogs, choice);
  const modelId = found ? pickModel(found.provider.models, choice.model) : null;
  const model = found?.provider.models.find((one) => one.id === modelId);
  const parts = [found?.provider.name ?? choice.instanceId, model?.name ?? choice.model ?? 'its default model', ...(choice.effort ? [choice.effort] : [])];
  return parts.join(' · ');
}

/** Why a choice cannot run now, in words; null when its host lists the provider. */
export function choiceWhyNot(catalogs: ReadonlyArray<HostModelCatalog>, choice: AiChoice): string | null {
  const catalog = catalogs.find((one) => one.hostId === choice.hostId);
  if (!catalog) return `${HOST_INFO[choice.hostId].name} is not linked yet`;
  if (catalog.why) return catalog.why;
  if (!catalog.providers.some((one) => one.instanceId === choice.instanceId)) return `${catalog.name} has no provider “${choice.instanceId}” ready: choose another in Settings › Agents › Mozel’s own AI`;
  return null;
}

// ----- the agent menu -----------------------------------------------------------------------------

/** A model's family and version as its name says them: "Claude Opus 5.5" is the family "claude opus" at [5, 5]. */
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
 * The models a menu shows of a provider's: all of them where there are few; where there
 * are more than `max`, the newest of each family, the one the host calls its default and the ones in `keep` (the one
 * chosen), in the host's order; the rest folded behind "N more models…". A family is told from the name alone, so a
 * model the rule cannot place is never hidden: the default and the chosen always stand.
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

/** A model's name as the chip says it: the provider's own word left out ("Claude Haiku 5.5" is "Haiku 5.5"). */
export const chipModelName = (name: string): string => name.replace(/^Claude\s+/, '');

/** The words every helper ask's title begins with (its callers name them so: "Mozel asks: a widget (…)"). */
export const HELPER_TITLE = 'Mozel asks';

/**
 * Whether a conversation's title is one of Mozel's helper asks: Mozel's plumbing, never one of the user's
 * conversations. The page knows no tags, so it goes by the title Mozel gave (main/mozel-ai.ts goes by the tag first).
 */
export function isHelperTitle(title: string): boolean {
  return title === HELPER_TITLE || title.startsWith(`${HELPER_TITLE}: `);
}
