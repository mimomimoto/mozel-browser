// What stands in Mozel of what its hosts hold (T3 Code, Orca): the projects and the bots the user took in, the
// conversations archived here, and those put to sleep here. A host's own list is not the model for any of it: what is made
// there does not appear here by itself, and what is put away here stays there as it was. (The conversations that stand
// here are the state's rows; only what the state does not hold is kept in this file.)
//
// Stored in the profile as `agents-list.json`, written at each change. No Electron, so tests can run it with a folder of
// their own.

import path from 'node:path';
import { HOST_IDS, type AgentHostId } from '../shared/agent-hosts.ts';
import { sectionKey } from '../shared/project-sections.ts';
import { readJsonFile, savesDone, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;
const FILE = 'agents-list.json';
const PROJECTS_MAX = 2_000;
const ARCHIVED_MAX = 1_000;
const BOTS_MAX = 500;
const SLEEPING_MAX = 1_000;

/** A conversation archived in Mozel. Its host keeps it in its own list. */
interface ArchivedRow {
  threadId: string;
  hostId: AgentHostId;
  title: string;
  /** Its project's folder; null for a quick chat, which History lists. */
  root: string | null;
  /** The last thing said in it, for the list. */
  lastSaid: string;
  at: number;
}

/** A bot or a bot team of Orca's, as it is named in the list. */
export type BotKey = `bot:${string}` | `group:${string}`;

/** The lists that are begun once: a host's projects, and the bots. */
type Part = AgentHostId | 'bots';

const isHost = (one: unknown): one is AgentHostId => HOST_IDS.some((id) => id === one);
const isRoot = (one: unknown): one is string => typeof one === 'string' && path.isAbsolute(one) && one.length <= 4096;
const isId = (one: unknown): one is string => typeof one === 'string' && one !== '' && one.length <= 300;
const listOf = (one: unknown): unknown[] => (Array.isArray(one) ? one : []);
const record = (one: unknown): Record<string, unknown> => (one !== null && typeof one === 'object' && !Array.isArray(one) ? (one as Record<string, unknown>) : {});

export class KeptList {
  private readonly file: string;
  private readonly changed: () => void;
  private readonly projects = new Map<string, { hostId: AgentHostId; root: string; title?: string }>();
  private readonly put = new Map<string, ArchivedRow>();
  private readonly bots = new Set<BotKey>();
  private readonly sleeping = new Map<string, number>();
  private readonly parts = new Set<Part>();
  private saving = false;

  constructor(dir: string, changed: () => void = () => undefined) {
    this.file = path.join(dir, FILE);
    this.changed = changed;
  }

  async load(): Promise<void> {
    const raw = record(await readJsonFile(this.file));
    for (const one of listOf(raw['begun'])) if (isHost(one) || one === 'bots') this.parts.add(one);
    for (const one of listOf(raw['projects']).slice(0, PROJECTS_MAX).map(record)) {
      const { hostId, root, title } = one;
      if (isHost(hostId) && isRoot(root)) this.projects.set(sectionKey(root, hostId), { hostId, root, ...(typeof title === 'string' ? { title: title.slice(0, 300) } : {}) });
    }
    for (const one of listOf(raw['archived']).slice(0, ARCHIVED_MAX).map(record)) {
      const { threadId, hostId, title, root, lastSaid, at } = one;
      if (!isId(threadId) || !isHost(hostId) || typeof title !== 'string') continue;
      this.put.set(threadId, { threadId, hostId, title: title.slice(0, 300), root: isRoot(root) ? root : null, lastSaid: typeof lastSaid === 'string' ? lastSaid.slice(0, 200) : '', at: typeof at === 'number' ? at : 0 });
    }
    for (const one of listOf(raw['bots']).slice(0, BOTS_MAX)) if (isId(one) && /^(bot|group):./.test(one)) this.bots.add(one as BotKey);
    for (const [threadId, until] of Object.entries(record(raw['sleeping'])).slice(0, SLEEPING_MAX)) if (isId(threadId) && typeof until === 'number') this.sleeping.set(threadId, until);
  }

  /** Every save asked for so far has landed. */
  async flush(): Promise<void> {
    if (this.saving) await new Promise<void>((resolve) => queueMicrotask(resolve));
    await savesDone(this.file);
  }

  // ----- the first start of a list ---------------------------------------------------------------

  /** Whether this part was ever filled: until then what stands in Mozel is taken in as it is. */
  begun(part: Part): boolean {
    return this.parts.has(part);
  }

  begin(part: Part): void {
    if (this.parts.has(part)) return;
    this.parts.add(part);
    this.save();
  }

  // ----- projects ----------------------------------------------------------------------------------

  hasProject(hostId: AgentHostId, root: string): boolean {
    return this.projects.has(sectionKey(root, hostId));
  }

  /** The folders taken in from a host, in the order they came. */
  rootsOf(hostId: AgentHostId): string[] {
    return [...this.projects.values()].flatMap((one) => (one.hostId === hostId ? [one.root] : []));
  }

  /** The hosts a folder was taken in from. */
  hostsOf(root: string): AgentHostId[] {
    return HOST_IDS.filter((hostId) => this.hasProject(hostId, root));
  }

  addProject(hostId: AgentHostId, root: string): boolean {
    if (!isRoot(root) || this.hasProject(hostId, root) || this.projects.size >= PROJECTS_MAX) return false;
    this.projects.set(sectionKey(root, hostId), { hostId, root });
    this.save();
    return true;
  }

  /** What the host called the project when that was last read; null before. */
  projectTitle(hostId: AgentHostId, root: string): string | null {
    return this.projects.get(sectionKey(root, hostId))?.title ?? null;
  }

  heardTitle(hostId: AgentHostId, root: string, title: string): void {
    const project = this.projects.get(sectionKey(root, hostId));
    if (!project || project.title === title) return;
    project.title = title;
    this.save();
  }

  /** The project goes from Mozel, and with it what was archived of it here. */
  dropProject(hostId: AgentHostId, root: string): boolean {
    let gone = this.projects.delete(sectionKey(root, hostId));
    for (const row of [...this.put.values()]) if (row.hostId === hostId && row.root === root) gone = this.put.delete(row.threadId) || gone;
    if (gone) this.save();
    return gone;
  }

  // ----- conversations archived here ---------------------------------------------------------------

  /** The newest first. */
  archived(): ArchivedRow[] {
    return [...this.put.values()].sort((a, b) => b.at - a.at).map((one) => ({ ...one }));
  }

  archivedRow(threadId: string): ArchivedRow | null {
    const row = this.put.get(threadId);
    return row ? { ...row } : null;
  }

  archive(row: ArchivedRow): void {
    this.put.delete(row.threadId);
    this.put.set(row.threadId, { ...row, title: row.title.slice(0, 300), lastSaid: row.lastSaid.replace(/\s+/g, ' ').trim().slice(0, 200) });
    this.sleeping.delete(row.threadId);
    // The oldest make room.
    while (this.put.size > ARCHIVED_MAX) this.put.delete(this.archived().at(-1)!.threadId);
    this.save();
  }

  /** Out of the archive: it stands in Mozel again, or its host has it no more. */
  forget(threadId: string): boolean {
    const slept = this.sleeping.delete(threadId);
    const gone = this.put.delete(threadId);
    if (gone || slept) this.save();
    return gone;
  }

  // ----- sleep ---------------------------------------------------------------------------------------

  /** Until when it sleeps; null while it is awake. */
  sleepsUntil(threadId: string, now = Date.now()): number | null {
    const until = this.sleeping.get(threadId);
    return until !== undefined && until > now ? until : null;
  }

  sleep(threadId: string, until: number | null): void {
    const now = Date.now();
    for (const [id, at] of this.sleeping) if (at <= now) this.sleeping.delete(id);
    if (until === null) this.sleeping.delete(threadId);
    else if (until > now) this.sleeping.set(threadId, until);
    else throw new Error('A snooze ends after now');
    this.save();
  }

  /** When the next one wakes; null while none sleeps. */
  nextWake(now = Date.now()): number | null {
    const times = [...this.sleeping.values()].filter((at) => at > now);
    return times.length > 0 ? Math.min(...times) : null;
  }

  // ----- Orca's bots ---------------------------------------------------------------------------------

  hasBot(key: BotKey): boolean {
    return this.bots.has(key);
  }

  addBot(key: BotKey): void {
    if (this.bots.has(key) || this.bots.size >= BOTS_MAX) return;
    this.bots.add(key);
    this.save();
  }

  dropBot(key: BotKey): void {
    if (this.bots.delete(key)) this.save();
  }

  /** Written once for all the changes of one step. */
  private save(): void {
    if (this.saving) return;
    this.saving = true;
    queueMicrotask(() => {
      this.saving = false;
      void writeJsonFileAtomic(this.file, {
        version: VERSION,
        begun: [...this.parts],
        projects: [...this.projects.values()],
        archived: this.archived(),
        bots: [...this.bots],
        sleeping: Object.fromEntries(this.sleeping),
      }).catch((error: unknown) => console.warn('[kept list] could not be saved:', error instanceof Error ? error.message : error));
      this.changed();
    });
  }
}
