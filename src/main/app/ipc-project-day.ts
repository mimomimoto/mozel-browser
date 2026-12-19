// A project's day across its conversations, and what to do next (shared/digest.ts); its wiki (shared/wiki.ts); and two
// asks of a conversation's agent: a second opinion from another agent, and Go on after a quit.

import path from 'node:path';
import type { AgentPreset, TabGroup, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { commitsAfter, headCommit } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import { readFile, mkdir } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import { driverOf, SECOND_OPINION, GO_ON_AFTER_CLOSE } from '../../shared/agent.ts';
import { createHash } from 'node:crypto';
import type { ScoreNotes } from '../score-notes.ts';
import { type Wiki, wikiFromRecord, wikiPrompt, WIKI_SHAPE, WIKI_WRITE_MS, wikiPagesFrom, wikiAskPrompt, WIKI_ANSWER_SHAPE, WIKI_ASK_MS, wikiAnswerFrom, wikiPath } from '../../shared/wiki.ts';
import { askOnce, type OnceAgent } from '../agent/once.ts';
import { projectDigest, dayStart, type Suggestion, suggestPrompt, SUGGEST_SHAPE, suggestionsFrom } from '../../shared/digest.ts';
import { type ScoreLine, scoreLine } from '../../shared/score.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import { readJsonFile, writeJsonFileAtomic } from '../store.ts';
import { hostAgent, type MozelAi } from '../mozel-ai.ts';

/** What these handlers need from bootstrap. */
export interface ProjectDayDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly mozelAi: MozelAi;
  readonly openPathFrom: (cwd: string, rawPath: string) => Promise<void>;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly onceAgentFor: (title: string, root?: string | null) => OnceAgent & { by: string; name: string };
  readonly scoreNotes: ScoreNotes;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly router: IpcRouter;
}

/**
 * Registers the handlers of a project's digest, suggestions and wiki, a second opinion and Go on.
 */
export function registerProjectDayHandlers(deps: ProjectDayDeps) {
  const { userData, settings, state, send, mozelAi, openPathFrom, agents, tasks, onceAgentFor, scoreNotes, showBeside, router } = deps;
  /** Every conversation of a project that is not put away, as the score reads it, with the summaries there are. */
  const projectLines = (folder: string): ScoreLine[] =>
    tasks.list().flatMap((task): ScoreLine[] => {
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (task.root !== folder || task.archivedAt !== null || !thread) return [];
      const line = scoreLine(thread);
      for (const turn of line.turns) turn.note = scoreNotes.of(thread.id, turn.id);
      return [line];
    });
  /** The agent a project's suggestions are asked of: the one its newest task was given to, else the first there is. */
  const suggesterOf = (folder: string): AgentPreset | null => {
    const able = settings.presets().filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '' && driverOf(preset) !== null);
    const newest = tasks
      .list()
      .filter((task) => task.root === folder && task.archivedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return able.find((preset) => preset.id === newest?.presetId) ?? able[0] ?? null;
  };
  router.handle('project:digest', ({ folder }) => {
    const now = Date.now();
    // (Who is asked for suggestions: Mozel's own AI for helpers.)
    return { digest: projectDigest(projectLines(folder), dayStart(now), now), asks: mozelAi.words('helpers') };
  });
  /** One question a project at a time: a second press while it is asked gets the same answer. */
  const suggesting = new Map<string, Promise<{ by: string; tasks: Suggestion[] }>>();
  router.handle('project:suggest', ({ folder }) => {
    // Only in a folder that is a project's in this window (a private space's too: its own page asks).
    const group = state
      .listSpaces()
      .flatMap((space) => space.groups)
      .find((one) => one.root === folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const asked = suggesting.get(folder);
    if (asked) return asked;
    const work = (async (): Promise<{ by: string; tasks: Suggestion[] }> => {
      // Mozel's own AI for helpers (Settings › Agents): a short thread of its host in this project where the host knows
      // the folder (it may read there), else without a project; what stands in the way is said.
      const agent = hostAgent(mozelAi, 'helpers', `Mozel asks: suggestions for ${group.name}`, folder);
      const now = Date.now();
      const value = await askOnce(agent, { cwd: folder, prompt: suggestPrompt(group.name, projectDigest(projectLines(folder), dayStart(now), now)), shape: SUGGEST_SHAPE, what: 'list of tasks', timeoutMs: 5 * 60_000 });
      const found = suggestionsFrom(value);
      if (typeof found === 'string') throw new Error(found);
      return { by: agent.by, tasks: found };
    })().finally(() => suggesting.delete(folder));
    suggesting.set(folder, work);
    return work;
  });
  // A project's wiki (shared/wiki.ts): written on a press by the project's agent, which reads and changes nothing
  // (agent/once.ts); kept in the profile, one file a project; shown on the project's page.
  const wikiDir = path.join(userData, 'wikis');
  const wikiFileOf = (folder: string): string => path.join(wikiDir, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json`);
  const writingWiki = new Map<string, Promise<Wiki>>();
  const projectNamed = (folder: string): TabGroup | undefined =>
    state
      .listSpaces()
      .flatMap((space) => space.groups)
      .find((one) => one.root === folder);
  router.handle('project:wiki', async ({ folder }) => {
    if (!projectNamed(folder)) throw new Error('That folder is not a project open in Mozel.');
    const raw = (await readJsonFile(wikiFileOf(folder))) as Record<string, unknown> | null;
    const wiki = raw && raw['folder'] === folder ? wikiFromRecord(raw) : null;
    return { wiki, since: wiki?.head ? await commitsAfter(folder, wiki.head) : null, writing: writingWiki.has(folder) };
  });
  router.handle('project:wiki-write', ({ folder }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const asked = writingWiki.get(folder);
    if (asked) return asked;
    const work = (async (): Promise<Wiki> => {
      // On Mozel's own AI for one-shot asks (Settings › Agents): a thread of its host, reading in the project.
      const agent = onceAgentFor(`Mozel asks: a wiki for ${group.name}`, folder);
      const preset = { name: agent.name };
      // The project's own wish for its sections (`.mozel/wiki.json`, like Devin's `.devin/wiki.json`), read as words, a
      // few kilobytes at most.
      const steering = await readFile(path.join(folder, '.mozel', 'wiki.json'), 'utf8').then((text) => text.slice(0, 4000), () => null);
      const head = await headCommit(folder);
      const value = await askOnce(agent, { cwd: folder, prompt: wikiPrompt(group.name, steering), shape: WIKI_SHAPE, what: 'wiki', timeoutMs: WIKI_WRITE_MS });
      const pages = wikiPagesFrom(value);
      if (typeof pages === 'string') throw new Error(pages);
      const wiki: Wiki = { at: Date.now(), by: preset.name, head, pages };
      await mkdir(wikiDir, { recursive: true });
      await writeJsonFileAtomic(wikiFileOf(folder), { version: 1, folder, ...wiki });
      return wiki;
    })().finally(() => {
      // Said once it is no longer being written (kept, or failed): the page reads it again.
      writingWiki.delete(folder);
      send('project:wiki-written', { folder });
    });
    writingWiki.set(folder, work);
    send('project:wiki-written', { folder });
    return work;
  });
  // A question to the wiki: the project's agent reads (and searches) only, with the wiki as a map, and answers briefly.
  router.handle('project:wiki-ask', async ({ folder, question }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    if (question.trim() === '') throw new Error('A question needs words');
    // On Mozel's own AI for one-shot asks (Settings › Agents): a thread of its host, reading in the project.
    const agent = onceAgentFor(`Mozel asks: the wiki of ${group.name}`, folder);
    const preset = { name: agent.name };
    const raw = (await readJsonFile(wikiFileOf(folder))) as Record<string, unknown> | null;
    const wiki = raw && raw['folder'] === folder ? wikiFromRecord(raw) : null;
    const value = await askOnce(agent, { cwd: folder, prompt: wikiAskPrompt(group.name, question.trim(), wiki), shape: WIKI_ANSWER_SHAPE, what: 'answer', timeoutMs: WIKI_ASK_MS });
    const answer = wikiAnswerFrom(value);
    if (typeof answer === 'string') throw new Error(answer);
    return { ...answer, by: preset.name, at: Date.now() };
  });
  // A file a section of the wiki names: a path inside the project, as the section gave it, in the app the system has for it.
  router.handle('project:open-file', async ({ folder, path: file }) => {
    const group = projectNamed(folder);
    if (!group) throw new Error('That folder is not a project open in Mozel.');
    const inside = wikiPath(file);
    if (inside === null) throw new Error('That is not a file of the project.');
    await openPathFrom(folder, inside);
  });
  // A second opinion: a branch of everything said so far, beside the conversation, handed to the other agent, which
  // is asked to read the work and change nothing (and asks first, whatever the conversation may do).
  router.handle('agent:second-opinion', async ({ threadId, presetId }) => {
    const source = state.findAgentItem(threadId);
    const other = settings.presets().find((preset) => preset.id === presetId);
    if (!other) throw new Error('That agent is not there any more');
    const branch = agents.fork(threadId, null, `${other.name}’s opinion · ${agents.thread(threadId)?.title ?? 'A conversation'}`);
    agents.handOver(branch.id, presetId);
    agents.configure(branch.id, { access: 'supervised', plan: false });
    const tab = state.createAgentItem({ threadId: branch.id, title: agents.thread(branch.id)?.title ?? branch.title, presetId, cwd: branch.cwd }, source ? { background: true } : {});
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    if (source) showBeside(source.id, tab.id);
    await tasks.wrap({ presetId, cwd: branch.cwd, title: agents.thread(branch.id)?.title ?? branch.title, threadId: branch.id, tabId: tab.id });
    void agents.send(branch.id, { text: SECOND_OPINION, origin: 'review' }).catch((err: unknown) => send('toast', { message: `It could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
    return { itemId: tab.id };
  });
  router.handle('agent:go-on', ({ threadId }) => agents.send(threadId, { text: GO_ON_AFTER_CLOSE, origin: 'resume' }));

  return { suggesterOf, projectNamed };
}
