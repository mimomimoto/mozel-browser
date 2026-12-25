// Conversations kept in the profile (`agents/<id>.json`): read, named, put to rest and removed. An agent speaks only
// through a host (main/agent-hosts.ts; docs/SECURITY.md, "AI only through a host"), so nothing is sent from here and no
// program is started: what a kept conversation is asked to do beyond this is refused in words (shared/ai-rule.ts).

import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { SNOOZE_MAX_MS, reduceThread, searchSaid, summaryOf, threadFromRecord, type AgentCapabilities, type AgentCatalog, type AgentEvent, type AgentThread, type ThreadSummary } from '../../shared/agent.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from '../store.ts';

interface KeptThreadsDeps {
  dir: string;
  presets: () => ReadonlyArray<{ id: string; name: string }>;
  event: (threadId: string, seq: number, event: AgentEvent) => void;
  /** Called with all summaries when what the sidebar shows of a thread changed. */
  changed: (summaries: ThreadSummary[]) => void;
  now?: () => number;
}

interface ThreadView {
  thread: AgentThread;
  /** The number of the last event already folded into `thread`. Later events are applied on top. */
  seq: number;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
  agent: string;
}

interface Kept {
  thread: AgentThread;
  seq: number;
  saver: DebouncedSaver;
  /** Wakes a snoozed conversation. */
  timer: NodeJS.Timeout | null;
}

const VERSION = 1;
const NO_CAPABILITIES: AgentCapabilities = { steer: false, images: false, plan: false, access: ['supervised'], refusalWords: false, fork: false };
const EMPTY_CATALOG: AgentCatalog = { models: [], commands: [], modes: [], version: null };
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const IMAGE_NAME = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;

export class KeptThreads {
  private readonly threads = new Map<string, Kept>();
  private readonly deps: KeptThreadsDeps;
  private readonly now: () => number;
  private summaryTimer: NodeJS.Timeout | null = null;
  private summaryKey = '';

  constructor(deps: KeptThreadsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  async load(): Promise<void> {
    for (const name of await readdir(this.deps.dir).catch(() => [] as string[])) {
      if (!/^[A-Za-z0-9-]+\.json$/.test(name)) continue;
      const raw = await readJsonFile(path.join(this.deps.dir, name));
      const thread = threadFromRecord(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['thread'] : null, this.now());
      if (!thread || `${thread.id}.json` !== name) continue;
      const kept: Kept = { thread, seq: 0, saver: new DebouncedSaver(300), timer: null };
      this.threads.set(thread.id, kept);
      this.arm(kept);
    }
  }

  list(): ThreadSummary[] {
    return [...this.threads.values()].map((kept) => summaryOf(kept.thread));
  }

  has(threadId: string): boolean {
    return this.threads.has(threadId);
  }

  thread(threadId: string): AgentThread | undefined {
    return this.threads.get(threadId)?.thread;
  }

  view(threadId: string): ThreadView | null {
    const kept = this.threads.get(threadId);
    if (!kept) return null;
    const preset = this.deps.presets().find((one) => one.id === kept.thread.presetId);
    return { thread: kept.thread, seq: kept.seq, capabilities: NO_CAPABILITIES, catalog: EMPTY_CATALOG, agent: preset?.name ?? kept.thread.presetId };
  }

  /** Search hits across every conversation, most recently used first. */
  search(query: string, limit = 4): Array<{ threadId: string; title: string; entry: string; line: string }> {
    const threads = [...this.threads.values()].map((kept) => kept.thread).sort((a, b) => b.updatedAt - a.updatedAt);
    return threads.flatMap((thread) => searchSaid(thread, query).map((hit) => ({ threadId: thread.id, title: thread.title, ...hit }))).slice(0, limit);
  }

  private apply(kept: Kept, event: AgentEvent): void {
    const next = reduceThread(kept.thread, event, this.now());
    if (next === kept.thread) return;
    kept.thread = next;
    kept.seq += 1;
    this.deps.event(next.id, kept.seq, event);
    this.save(kept);
    this.summaries();
  }

  private save(kept: Kept): void {
    const file = path.join(this.deps.dir, `${kept.thread.id}.json`);
    kept.saver.schedule(() => (this.threads.get(kept.thread.id) === kept ? writeJsonFileAtomic(file, { version: VERSION, thread: kept.thread }) : Promise.resolve()));
  }

  private summaries(): void {
    if (this.summaryTimer) return;
    this.summaryTimer = setTimeout(() => {
      this.summaryTimer = null;
      const list = this.list();
      // Notify only when what a row shows changed: the sidebar redraws its rows on notice, and a row redrawn under a
      // press loses the click.
      const key = JSON.stringify(list.map((line) => ({ ...line, updatedAt: 0 })));
      if (key === this.summaryKey) return;
      this.summaryKey = key;
      this.deps.changed(list);
    }, 40);
  }

  // ----- what the user does with one -----

  rename(threadId: string, title: string): void {
    const kept = this.threads.get(threadId);
    const next = title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (kept && next !== '') this.apply(kept, { type: 'settings', title: next });
  }

  /** The composer's unsent text. Stored, not broadcast. */
  draft(threadId: string, text: string): void {
    const kept = this.threads.get(threadId);
    if (!kept || kept.thread.draft === text) return;
    kept.thread = { ...kept.thread, draft: text.slice(0, 400_000) };
    this.save(kept);
  }

  /** Marked unread by the user: its row stays highlighted until it is opened. */
  unsee(threadId: string): void {
    const kept = this.threads.get(threadId);
    if (kept) this.apply(kept, { type: 'unseen' });
  }

  seen(threadId: string): void {
    const kept = this.threads.get(threadId);
    if (kept) this.apply(kept, { type: 'seen' });
  }

  /** Snoozes a conversation until a time, or wakes it (null). */
  snooze(threadId: string, until: number | null): void {
    const kept = this.need(threadId);
    const now = this.now();
    this.apply(kept, { type: 'snooze', until: until !== null && until > now ? Math.min(until, now + SNOOZE_MAX_MS) : null });
    this.arm(kept);
  }

  /** Sets the timer that wakes a snoozed conversation. */
  private arm(kept: Kept): void {
    if (kept.timer) clearTimeout(kept.timer);
    kept.timer = null;
    const until = kept.thread.snooze;
    if (until === null) return;
    // setTimeout cannot wait more than about 24 days: the timer fires early and is set again.
    kept.timer = setTimeout(() => {
      if (this.threads.get(kept.thread.id) !== kept) return;
      if ((kept.thread.snooze ?? 0) <= this.now()) this.apply(kept, { type: 'snooze', until: null });
      this.arm(kept);
    }, Math.min(Math.max(0, until - this.now()), 2 ** 31 - 1));
    kept.timer.unref();
  }

  settle(threadId: string): void {
    const kept = this.need(threadId);
    this.apply(kept, { type: 'settled', at: this.now() });
    void kept.saver.flush();
  }

  unsettle(threadId: string): void {
    this.apply(this.need(threadId), { type: 'settled', at: null });
  }

  /** The conversation's folder moved (a quick chat became a project). */
  moveTo(threadId: string, cwd: string): void {
    const kept = this.need(threadId);
    if (!path.isAbsolute(cwd)) throw new Error('That folder is not there');
    this.apply(kept, { type: 'moved', cwd });
    void kept.saver.flush();
  }

  /** The conversation's files folder (pictures that went with its messages). */
  filesDir(threadId: string): string {
    return path.join(this.deps.dir, 'files', threadId);
  }

  async image(threadId: string, name: string): Promise<{ mediaType: string; data: string } | null> {
    if (!this.threads.has(threadId) || !IMAGE_NAME.test(name)) return null;
    const mediaType = IMAGE_TYPES[name.split('.').pop() ?? ''];
    const bytes = await readFile(path.join(this.filesDir(threadId), name)).catch(() => null);
    return mediaType && bytes ? { mediaType, data: bytes.toString('base64') } : null;
  }

  /** Removes a conversation for good: its file and its pictures. */
  async remove(threadId: string): Promise<void> {
    const kept = this.threads.get(threadId);
    if (!kept) return;
    if (kept.timer) clearTimeout(kept.timer);
    this.threads.delete(threadId);
    await kept.saver.flush();
    await rm(path.join(this.deps.dir, `${threadId}.json`), { force: true }).catch(() => undefined);
    await rm(this.filesDir(threadId), { recursive: true, force: true }).catch(() => undefined);
    this.summaries();
  }

  /** Writes what is unsaved (before the app exits). */
  async flush(): Promise<void> {
    await Promise.all([...this.threads.values()].map((kept) => kept.saver.flush()));
  }

  private need(threadId: string): Kept {
    const kept = this.threads.get(threadId);
    if (!kept) throw new Error('Unknown conversation');
    return kept;
  }
}
