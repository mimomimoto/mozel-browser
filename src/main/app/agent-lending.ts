// A lead's team (shared/team.ts): its record and its children; and the harness map with its desk (main/harness.ts).

import os from 'node:os';
import path from 'node:path';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { TaskManager } from '../tasks.ts';
import { parentOf, type Task } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { type AgentDriverId, type AgentThread, AGENT_ACCESS, programName, type ThreadSummary } from '../../shared/agent.ts';
import { TeamLog } from '../team-log.ts';
import { readHarness, HarnessDesk } from '../harness.ts';
import { useOf } from '../../shared/harness-use.ts';
import type { SettingsStore } from '../settings.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { hostAgent, type MozelAi } from '../mozel-ai.ts';

/** What lending needs from bootstrap. */
interface AgentLendingDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly projectOf: (threadId: string) => string | null;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly projectThreads: (threadId: string) => AgentThread[];
}

/**
 * A lead's team and the harness desk.
 */
export function createAgentLending(deps: AgentLendingDeps) {
  const {
    userData, settings, send, hosts, mozelAi, hostThread, hostFacts, hostSummary, projectOf, agents, tasks,
  } = deps;
  // ----- a lead's team (shared/team.ts): its record and its children -----
  const teamLog = new TeamLog({ file: path.join(userData, 'team-log.json'), changed: (lead) => send('team:update', { lead }) });
  /** A lead's children that have a conversation, the oldest first. */
  const childrenOf = (lead: string): Task[] =>
    tasks
      .list()
      .filter((task) => task.threadId !== null && parentOf(task) === lead)
      .sort((a, b) => a.createdAt - b.createdAt);
  const teamTalkOn = (lead: string): boolean => tasks.ofThread(lead)?.teamTalk === true;
  // The harness as layers: what a conversation's agent is given, read from the disk when asked. A
  // host's conversation (T3 Code's thread, Orca's chat) is read too: its agent (Claude Code, Codex) reads the same
  // files in its folder whichever app runs it. Its leave is the host's, said as the host's.
  const harnessThread = (threadId: string): { title: string; driver: AgentDriverId; cwd: string; access: string; context: AgentThread['context']; presetId: string } | null => {
    const own = agents.thread(threadId);
    if (own) return { title: own.title, driver: own.driver, cwd: own.cwd, access: AGENT_ACCESS.find((entry) => entry.id === own.access)?.name ?? own.access, context: own.context, presetId: own.presetId };
    const host = hosts.of(threadId);
    if (!host) return null;
    const held = hostThread(threadId) ?? hostFacts(threadId);
    const line = hostSummary(threadId);
    const facts = held ?? line;
    if (!facts || facts.cwd === '') return null;
    const access = held ? (AGENT_ACCESS.find((entry) => entry.id === held.access)?.name ?? held.access) : '';
    return { title: facts.title, driver: facts.driver, cwd: facts.cwd, access: access ? `${access}, as set in ${host.name}` : `As set in ${host.name}`, context: held?.context ?? null, presetId: facts.presetId };
  };
  const harnessOf = async (threadId: string) => {
    const thread = harnessThread(threadId);
    if (!thread) throw new Error('That conversation is gone.');
    return readHarness({
      threadId,
      driver: thread.driver,
      cwd: thread.cwd,
      home: os.homedir(),
      access: thread.access,
      door: false,
      context: thread.context,
      program: programName(settings.presets().find((preset) => preset.id === thread.presetId)?.command ?? ''),
    });
  };
  const harnessDesk = new HarnessDesk({
    home: os.homedir(),
    map: harnessOf,
    // The model for small jobs, through its host (never the conversation's program).
    program: (threadId) => {
      const thread = harnessThread(threadId);
      return Promise.resolve(thread ? hostAgent(mozelAi, 'once', `Mozel asks: the harness of ${thread.title || 'a conversation'}`, projectOf(threadId) ?? thread.cwd) : null);
    },
    programName: (threadId) => programName(settings.presets().find((preset) => preset.id === harnessThread(threadId)?.presetId)?.command ?? ''),
    // What Mozel recorded of the project's conversations with this agent, for a recommended setup.
    use: (threadId) => (agents.thread(threadId) ? useOf(deps.projectThreads(threadId), Date.now()) : null),
  });

  return { teamLog, childrenOf, teamTalkOn, harnessThread, harnessOf, harnessDesk };
}
