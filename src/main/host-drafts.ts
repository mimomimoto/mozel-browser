// The words typed into hosts' conversations and not sent yet (shared/agent-hosts.ts): a host keeps what was said, not
// what stands in a field, and it must be there when Mozel is opened again. In the profile's `host-drafts.json`, written
// shortly after a change.

import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 1;
/** The most conversations whose words are kept; those written longest ago go first. */
const DRAFTS_MAX = 300;
/** The longest text a field sends (`agent:draft`). */
const TEXT_MAX = 400_000;

interface HostDraftsDeps {
  file: string;
  /** Whether a conversation's words are kept in memory alone (a private space's page); asked as they are typed. */
  unwritten: (threadId: string) => boolean;
  /** A conversation's words changed (for its other window, where it has one). */
  changed?: (threadId: string, text: string) => void;
}

export class HostDrafts {
  /** By conversation, the last written last. */
  private readonly texts = new Map<string, string>();
  /** Conversations whose words are never written, also once their tab has closed. */
  private readonly memoryOnly = new Set<string>();
  private readonly saver = new DebouncedSaver(200);
  private readonly deps: HostDraftsDeps | null;

  /** Without a file: in memory alone. */
  constructor(deps: HostDraftsDeps | null = null) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = this.deps ? await readJsonFile(this.deps.file) : null;
    const kept = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['drafts'] : null;
    if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return;
    for (const [threadId, text] of Object.entries(kept)) if (typeof text === 'string' && text.length <= TEXT_MAX && !this.texts.has(threadId)) this.texts.set(threadId, text);
  }

  get(threadId: string): string {
    return this.texts.get(threadId) ?? '';
  }

  set(threadId: string, text: string): void {
    if (text === this.get(threadId)) return;
    this.texts.delete(threadId);
    if (text !== '') this.texts.set(threadId, text);
    for (const oldest of this.texts.keys()) {
      if (this.texts.size <= DRAFTS_MAX) break;
      this.texts.delete(oldest);
    }
    const { deps } = this;
    if (!deps) return;
    deps.changed?.(threadId, text);
    if (deps.unwritten(threadId)) this.memoryOnly.add(threadId);
    this.saver.schedule(() => writeJsonFileAtomic(deps.file, { version: VERSION, drafts: Object.fromEntries([...this.texts].filter(([one]) => !this.memoryOnly.has(one))) }));
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }
}
