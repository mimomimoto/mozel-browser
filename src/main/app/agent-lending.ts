// What Mozel lends a conversation's agent beyond its tabs: a terminal (shared/terminal-lend.ts), a lead's team and its
// children talking to each other (shared/team.ts), and the harness map with its desk (main/harness.ts).

import os from 'node:os';
import path from 'node:path';
import type { TerminalItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { TaskManager } from '../tasks.ts';
import type { McpTools } from '../../shared/door.ts';
import { parentOf, type Task } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { type AgentDriverId, type AgentThread, AGENT_ACCESS, programName, type ThreadSummary } from '../../shared/agent.ts';
import { outputTail } from '../../shared/ansi.ts';
import type { Approvals } from '../approvals.ts';
import { TeamLog } from '../team-log.ts';
import { writeRefusal, TERMINALS_LENT_MAX, TERMINAL_KEYS, TERMINAL_WAIT_MAX_S } from '../../shared/terminal-lend.ts';
import { noteLine, peerRefusal, teammateMessage } from '../../shared/team.ts';
import { scoreLine } from '../../shared/score.ts';
import { readHarness, HarnessDesk } from '../harness.ts';
import { useOf } from '../../shared/harness-use.ts';
import type { PtyManager } from '../pty.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { hostAgent, type MozelAi } from '../mozel-ai.ts';

/** What lending needs from bootstrap. */
export interface AgentLendingDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly pty: PtyManager;
  readonly approvals: Approvals;
  readonly projectOf: (threadId: string) => string | null;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly standsOf: (task: Task) => string;
  readonly openCompanion: (itemId: string) => string;
  readonly projectThreads: (threadId: string) => AgentThread[];
}

/**
 * Lent terminals, a lead's team and the harness desk.
 */
export function createAgentLending(deps: AgentLendingDeps) {
  const {
    userData, settings, state, send, hosts, mozelAi, hostThread, hostFacts, hostSummary, pty, approvals, projectOf, agents, tasks, standsOf,
  } = deps;
  /** Lent terminals by session: to which conversation, whether the user allowed its typing, whether the user took it back by typing. */
  const lentTerminals = new Map<string, { threadId: string; allowed: boolean; paused: boolean; writes: number[] }>();
  const lendTerminal = (sessionId: string, threadId: string | null): void => {
    if (threadId === null) lentTerminals.delete(sessionId);
    else lentTerminals.set(sessionId, { threadId, allowed: false, paused: false, writes: [] });
    if (pty.get(sessionId)) pty.setLent(sessionId, threadId, false);
  };
  pty.on('exited', (sessionId: string) => lentTerminals.delete(sessionId));
  const terminalTools = (threadId: string): NonNullable<McpTools['terminal']> => {
    const mine = (): string[] => [...lentTerminals.entries()].filter(([id, lend]) => lend.threadId === threadId && pty.get(id) !== undefined).map(([id]) => id);
    const which = (terminal: string): string => {
      const own = mine();
      if (terminal === '') {
        if (own.length === 1) return own[0]!;
        throw new Error(own.length === 0 ? 'No terminal is lent to you: open one of your own with terminal_open, or the user lends one from the conversation’s lend menu.' : 'Several terminals are lent to you: name one (terminal_list).');
      }
      if (!own.includes(terminal)) throw new Error('That terminal is not lent to you: terminal_list names those that are.');
      return terminal;
    };
    /** Types into a lent terminal: the first time with the user's leave, never while the user has it back. */
    const write = async (terminal: string, bytes: string, shown: string, enter: boolean): Promise<string> => {
      const id = which(terminal);
      const lend = lentTerminals.get(id)!;
      if (lend.paused) throw new Error('The user typed in this terminal: it is theirs until they hand it back to you.');
      const why = writeRefusal(lend.writes, Date.now(), bytes.length);
      if (why) throw new Error(why);
      if (!lend.allowed) {
        const title = pty.get(id)?.title ?? 'a terminal';
        const allowed = await agents.askUser(threadId, { kind: 'permission', entry: null, tool: 'other', name: `the terminal “${title}”`, title: `Type into the terminal “${title}”`, detail: shown, diff: '' });
        if (!allowed) return 'The user did not allow it: nothing was typed.';
        const now = lentTerminals.get(id);
        if (!now || now.threadId !== threadId) throw new Error('The terminal was taken back meanwhile: nothing was typed.');
        if (now.paused) throw new Error('The user typed in this terminal meanwhile: nothing was typed.');
        now.allowed = true;
      }
      lend.writes = [...lend.writes.filter((at) => Date.now() - at < 10_000), Date.now()];
      pty.write(id, bytes);
      if (enter) {
        // Enter as a key of its own a moment later: a program that reads keys takes text and Enter at once for a paste.
        await new Promise((resolve) => setTimeout(resolve, 150));
        pty.write(id, '\r');
      }
      return enter ? 'Typed, and pressed Enter.' : 'Typed.';
    };
    return {
      list: () => {
        const own = mine();
        if (own.length === 0) return Promise.resolve('No terminal is lent to you: open one of your own with terminal_open, or the user lends one from the conversation’s lend menu.');
        return Promise.resolve(
          own
            .map((id) => {
              const info = pty.get(id)!;
              const lend = lentTerminals.get(id)!;
              return `- ${id} · “${info.title}” · ${info.cwd} · ${info.ai ? `${info.ai} runs in it` : info.status === 'running' ? 'a program is at work' : 'quiet'}${lend.paused ? ' · the user is typing there: not yours until handed back' : lend.allowed ? '' : ' · typing asks the user first'}`;
            })
            .join('\n'),
        );
      },
      open: (title) => {
        if (mine().length >= TERMINALS_LENT_MAX) return Promise.reject(new Error(`${TERMINALS_LENT_MAX} terminals are lent to you already: use one of them (terminal_list).`));
        const tab = state.findAgentItem(threadId);
        if (!tab) return Promise.reject(new Error('The conversation has no tab to open a terminal beside.'));
        // Beside the conversation, in its folder (the user's own button opens the same), then lent to it at once.
        const item = state.getItem(deps.openCompanion(tab.id));
        if (item?.kind !== 'terminal') return Promise.reject(new Error('No terminal could be opened.'));
        if (title !== '') {
          pty.rename(item.sessionId, title);
          state.updateItem<TerminalItem>(item.id, { title });
        }
        lendTerminal(item.sessionId, threadId);
        const info = pty.get(item.sessionId);
        return Promise.resolve(`Opened the terminal ${item.sessionId} (“${info?.title ?? title}”) in ${info?.cwd ?? tab.cwd}, lent to you. Type into it with terminal_type; the user is asked the first time, and takes it over by typing in it.`);
      },
      read: (terminal, lines) => {
        const id = which(terminal);
        const tail = outputTail(pty.scrollback(id).slice(-400_000), lines, 1000);
        return Promise.resolve(`(The terminal “${pty.get(id)?.title ?? ''}”${tail.cut ? `, its last ${lines} lines` : ''}.)\n${tail.text}`.slice(-16_000));
      },
      type: (terminal, text, enter) => {
        const id = which(terminal);
        // Several lines go as one paste where the program takes pastes; elsewhere a line break would run each line.
        const paste = pty.takesPastes(id);
        const words = paste ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]+/g, ' ');
        const bytes = paste && /\n/.test(words) ? `\u001b[200~${words}\u001b[201~` : words;
        return write(id, bytes, text, enter);
      },
      key: (terminal, key) => {
        const bytes = TERMINAL_KEYS[key];
        if (bytes === undefined) return Promise.reject(new Error(`That key is not one an agent may press: ${Object.keys(TERMINAL_KEYS).join(', ')}.`));
        return write(terminal, bytes, `The key ${key}`, false);
      },
      wait: async (terminal, text, seconds) => {
        const id = which(terminal);
        const start = pty.scrollback(id).length;
        const began = Date.now();
        const deadline = began + Math.min(seconds, TERMINAL_WAIT_MAX_S) * 1000;
        let said: string;
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          const now = pty.scrollback(id);
          said = now.length >= start ? now.slice(start) : now.slice(-8000);
          const seen = outputTail(said, 2000, 1000).text;
          const quiet = Date.now() - (pty.get(id)?.lastOutputAt ?? 0) > 1500 && Date.now() - began > 1500;
          if ((text !== '' && seen.includes(text)) || (text === '' && quiet) || Date.now() >= deadline || !pty.get(id)) break;
        }
        const tail = outputTail(said, 40, 1000).text;
        const found = text !== '' && outputTail(said, 2000, 1000).text.includes(text);
        return `${text === '' ? 'It printed' : found ? `“${text}” came` : `“${text}” did not come within ${seconds} s; it printed`}${tail === '' ? ' nothing.' : `:\n${tail}`}`;
      },
    };
  };
  // ----- a lead's team (shared/team.ts): its record, and its children talking to each other -----
  const teamLog = new TeamLog({ file: path.join(userData, 'team-log.json'), changed: (lead) => send('team:update', { lead }) });
  /** The conversation at the top of a conversation's line of parents: its team's lead (itself for a lead). */
  const leadOf = (threadId: string): string => {
    let at = threadId;
    for (let step = 0; step < 8; step += 1) {
      const task = tasks.ofThread(at);
      const parent = task ? parentOf(task) : null;
      if (parent === null) return at;
      at = parent;
    }
    return at;
  };
  /** A lead's children that have a conversation, the oldest first. */
  const childrenOf = (lead: string): Task[] =>
    tasks
      .list()
      .filter((task) => task.threadId !== null && parentOf(task) === lead)
      .sort((a, b) => a.createdAt - b.createdAt);
  /** The files a conversation has changed (a line of them at least), from its own folder. */
  const filesOf = (threadId: string): string[] => {
    const thread = agents.thread(threadId);
    if (!thread) return [];
    const line = scoreLine(thread);
    const root = line.cwd.endsWith('/') ? line.cwd : `${line.cwd}/`;
    return [...new Set(line.turns.flatMap((turn) => turn.files.filter((file) => file.added + file.removed > 0).map((file) => (file.path.startsWith(root) ? file.path.slice(root.length) : file.path))))];
  };
  const teamTalkOn = (lead: string): boolean => tasks.ofThread(lead)?.teamTalk === true;
  /** A child's two tools (list_teammates, message_teammate); null for a conversation that is no child. */
  const teamTools = (threadId: string): { list: () => Promise<string>; tell: (to: string, text: string) => Promise<string> } | null => {
    const own = tasks.ofThread(threadId);
    if (!own || parentOf(own) === null) return null;
    const lead = leadOf(threadId);
    const mates = (): Task[] => childrenOf(lead).filter((task) => task.threadId !== threadId);
    return {
      list: () => {
        const mine = new Set(filesOf(threadId));
        const lines = mates().map((task) => {
          const files = filesOf(task.threadId!);
          const shared = files.filter((file) => mine.has(file));
          return `- ${task.id} · “${task.title}” · ${standsOf(task)} · asked: ${noteLine(task.prompt, 120)}${files.length > 0 ? ` · changed: ${files.slice(0, 12).join(', ')}` : ''}${shared.length > 0 ? ` · you changed these too: ${shared.join(', ')}` : ''}`;
        });
        const said = teamTalkOn(lead)
          ? 'Your lead lets its agents talk to each other: message_teammate reaches one of them, or all.'
          : 'Your lead has not let its agents talk to each other: message_teammate is refused, and what you found goes to your lead when you end your turn.';
        return Promise.resolve([`Your lead: “${tasks.ofThread(lead)?.title ?? agents.thread(lead)?.title ?? 'the conversation that started you'}”.`, said, lines.length > 0 ? `Your teammates:\n${lines.join('\n')}` : 'You have no teammates: your lead started no other agent.'].join('\n'));
      },
      tell: async (to, text) => {
        if (!teamTalkOn(lead)) throw new Error('Your lead has not let its agents talk to each other: what you found goes to your lead when you end your turn.');
        const all = mates();
        const targets = to === 'all' ? all : all.filter((task) => task.id === to || task.threadId === to);
        if (targets.length === 0) throw new Error(to === 'all' ? 'You have no teammates: your lead started no other agent.' : 'No teammate has that id: list_teammates names them.');
        const sender = agents.thread(threadId);
        const turnStart = sender?.turns.at(-1)?.startedAt ?? 0;
        let sent = teamLog
          .of(lead)
          .filter((note) => note.kind === 'peer' && note.from === threadId && note.at >= turnStart)
          .reduce((count, note) => count + note.to.length, 0);
        const reached: Task[] = [];
        const refused: string[] = [];
        for (const task of targets) {
          const thread = task.threadId ? agents.thread(task.threadId) : undefined;
          if (!thread) {
            refused.push(`“${task.title}” runs in a terminal`);
            continue;
          }
          if (thread.settled !== null) {
            refused.push(`“${task.title}” is settled`);
            continue;
          }
          const why = peerRefusal(teamLog.of(lead), Date.now(), threadId, thread.id, text, sent);
          if (why !== null) {
            refused.push(targets.length === 1 ? why : `“${task.title}”: ${why}`);
            continue;
          }
          await agents.send(thread.id, { text: teammateMessage(own.title, text), origin: 'teammate', from: threadId });
          teamLog.add({ lead, from: threadId, to: [thread.id], kind: 'peer', text });
          sent += 1;
          reached.push(task);
        }
        if (reached.length === 0) throw new Error(refused.join('; '));
        return `Told ${reached.map((task) => `“${task.title}”`).join(', ')}. One that is at work reads it when its turn ends.${refused.length > 0 ? ` Not told: ${refused.join('; ')}.` : ''}`;
      },
    };
  };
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
      // What was allowed beyond once from this project's conversations (Mozel's own rules for Codex among them).
      given: approvals.rows(projectOf(threadId) ?? thread.cwd).filter((row) => row.driver === thread.driver),
    });
  };
  const harnessDesk = new HarnessDesk({
    home: os.homedir(),
    map: harnessOf,
    // Mozel's own AI for one-shot asks, through its host (never the conversation's program).
    program: (threadId) => {
      const thread = harnessThread(threadId);
      return Promise.resolve(thread ? hostAgent(mozelAi, 'once', `Mozel asks: the harness of ${thread.title || 'a conversation'}`, projectOf(threadId) ?? thread.cwd) : null);
    },
    programName: (threadId) => programName(settings.presets().find((preset) => preset.id === harnessThread(threadId)?.presetId)?.command ?? ''),
    // What Mozel recorded of the project's conversations with this agent, for a recommended setup.
    use: (threadId) => (agents.thread(threadId) ? useOf(deps.projectThreads(threadId), Date.now()) : null),
  });

  return { lentTerminals, lendTerminal, terminalTools, teamLog, leadOf, childrenOf, teamTalkOn, teamTools, harnessThread, harnessOf, harnessDesk };
}
