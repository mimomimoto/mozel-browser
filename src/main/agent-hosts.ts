// The hosts of conversations Mozel is linked to (shared/agent-hosts.ts), in one place: which host
// a conversation's id names, every host's rows and summaries together, the host a new conversation goes to, and each
// host's card for Settings with the mark its own app ships (assets/hosts/). Knows nothing of windows or T3's protocol.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HOST_INFO, hostOfConversation, type AgentHost, type AgentHostCard, type AgentHostId, type HostModelCatalog, type HostProject } from '../shared/agent-hosts.ts';
import type { ThreadSummary } from '../shared/agent.ts';
import type { Task } from '../shared/tasks.ts';

export interface AgentHostRegistryDeps {
  /** Whether the user turned a host on (Settings › Agents; T3's is `settings.t3`). */
  enabled: (hostId: AgentHostId) => boolean;
  /** The folder of the bundled marks (assets/hosts). */
  marksDir: string;
}

/** The words of a start that has no host to go to (every host off, or none registered): every host is named. */
export const NO_HOST_WORDS = 'Conversations need a host: turn on T3 Code or Orca in Settings › Agents';

export class AgentHostRegistry {
  private readonly hosts = new Map<AgentHostId, AgentHost>();
  private readonly marks = new Map<AgentHostId, string | null>();
  private readonly deps: AgentHostRegistryDeps;

  constructor(deps: AgentHostRegistryDeps) {
    this.deps = deps;
  }

  add(host: AgentHost): void {
    if (this.hosts.has(host.id)) throw new Error(`A host ${host.id} is registered already`);
    this.hosts.set(host.id, host);
  }

  get(hostId: AgentHostId): AgentHost | null {
    return this.hosts.get(hostId) ?? null;
  }

  all(): AgentHost[] {
    return [...this.hosts.values()];
  }

  /** The host a conversation's id names, when it is registered (an id of a host Mozel knows of but has no adapter for: null). */
  of(conversationId: string): AgentHost | null {
    const named = hostOfConversation(conversationId);
    return named ? (this.hosts.get(named.hostId) ?? null) : null;
  }

  /** Whether a conversation is a host's (by its id alone: the host may be off or away, its rows still stand). */
  isHosted(conversationId: string): boolean {
    return this.of(conversationId) !== null;
  }

  /** The host whose thread this is, where one lists it or follows it. */
  owner(conversationId: string): AgentHost | null {
    const host = this.of(conversationId);
    return host?.owns(conversationId) ? host : null;
  }

  /** The host a new conversation goes to: the first that is on and connected, else the first that is on (its `whyNot` says why not). */
  launcher(): AgentHost | null {
    const on = this.all().filter((host) => host.on);
    return on.find((host) => host.whyNot() === null) ?? on[0] ?? null;
  }

  /** The host that knows this folder as a project (the first that is connected and lists it). */
  projectOfRoot(root: string): { host: AgentHost; project: HostProject } | null {
    for (const host of this.all()) {
      if (!host.on) continue;
      const project = host.projectOfRoot(root);
      if (project) return { host, project };
    }
    return null;
  }

  summaries(): ThreadSummary[] {
    return this.all().flatMap((host) => host.summaries());
  }

  tasks(tabOf: (threadId: string) => string | null): Task[] {
    return this.all().flatMap((host) => host.tasks(tabOf));
  }

  working(): boolean {
    return this.all().some((host) => host.working());
  }

  shutdown(): void {
    for (const host of this.all()) host.shutdown();
  }

  wake(): void {
    for (const host of this.all()) host.wake();
  }

  /** The bundled marks read once (32 × 32 PNG each, assets/hosts/NOTICE.md says whose); a file that cannot be read is null. */
  async readMarks(): Promise<void> {
    for (const hostId of Object.keys(HOST_INFO) as AgentHostId[]) {
      const file = path.join(this.deps.marksDir, HOST_INFO[hostId].mark);
      const bytes = await readFile(file).catch(() => null);
      this.marks.set(hostId, bytes ? `data:image/png;base64,${bytes.toString('base64')}` : null);
    }
  }

  mark(hostId: AgentHostId): string | null {
    return this.marks.get(hostId) ?? null;
  }

  card(host: AgentHost): AgentHostCard {
    const words = host.pairingWords();
    return {
      ...host.state(),
      hostId: host.id,
      name: host.name,
      mark: this.mark(host.id),
      enabled: this.deps.enabled(host.id),
      capabilities: host.capabilities(),
      scopesAsked: host.scopesAsked(),
      pairingHint: words.hint,
      pairingPlaceholder: words.placeholder,
      pairingSteps: words.steps ?? [],
      pairQuick: words.quick && host.pairQuickly ? words.quick : null,
      roots: this.rootsOf(host),
      titles: this.titlesOf(host),
    };
  }

  /** The names of a host's projects as it has them, by root; none while the host is off or away. */
  titlesOf(host: AgentHost): Record<string, string> {
    if (!host.on || host.state().kind !== 'connected') return {};
    const scratch = host.scratchProject();
    const out: Record<string, string> = {};
    for (const project of host.projectList()) if (!project.archived && project.id !== scratch?.id && project.title.trim() !== '' && !(project.root in out)) out[project.root] = project.title.trim().slice(0, 80);
    return out;
  }

  /** The root folders of a host's projects, its "no project" and the archived left out; none while the host is off or away (its list is stale then). */
  rootsOf(host: AgentHost): string[] {
    if (!host.on || host.state().kind !== 'connected') return [];
    const scratch = host.scratchProject();
    return [...new Set(host.projectList().filter((project) => !project.archived && project.id !== scratch?.id).map((project) => project.root))];
  }

  /** One card per registered host, for Settings › Agents. */
  cards(): AgentHostCard[] {
    return this.all().map((host) => this.card(host));
  }

  /**
   * What each host offers Mozel's own AI (shared/mozel-ai.ts): its providers that are ready, from its own catalog; a host
   * that is off, away or without a catalog has an empty list and says why in words.
   */
  catalogs(): HostModelCatalog[] {
    return this.all().map((host): HostModelCatalog => {
      if (!host.on) return { hostId: host.id, name: host.name, why: `${host.name} is off: turn it on above`, off: true, providers: [] };
      const why = host.whyNot();
      if (why) return { hostId: host.id, name: host.name, why, providers: [] };
      if (!host.modelCatalog) return { hostId: host.id, name: host.name, why: `${host.name} lists no providers to Mozel`, providers: [] };
      return host.modelCatalog();
    });
  }
}
