// The desk's agent and shelf, as data (components/tasks.ts draws them): which preset a start is kept
// under where a rule or a draft needs one, a preset of a prompt link as the chip's choice, and how a project's card says
// when it was last at work.

import { driverOf } from './agent.ts';
import type { AgentPreset } from './ipc.ts';
import type { AiChoice } from './mozel-ai.ts';
import { T3_PRESET } from './t3-wire.ts';
import type { AgentHostId } from './agent-hosts.ts';

/**
 * The preset a desk's start is kept under where one is needed (a task kept for later, a schedule, a rule, the door's
 * hook): the preset whose program is the chosen provider's, else the first; T3 Code's own where there is none. The
 * launch itself goes by the agent chosen on the chip, never by the preset.
 */
export function presetFor(presets: ReadonlyArray<Pick<AgentPreset, 'id' | 'command' | 'args' | 'driver'>>, choice: AiChoice | null): string {
  const want = choice?.instanceId === 'codex' ? 'codex' : choice?.instanceId === 'claudeAgent' ? 'claude' : null;
  return (want ? presets.find((preset) => driverOf(preset) === want) : undefined)?.id ?? presets[0]?.id ?? T3_PRESET;
}

/** A preset named by a prompt link or a task kept for later, as the desk's agent: its provider in T3 Code and the model named; null where the preset is no provider's. */
export function choiceOfPreset(presets: ReadonlyArray<Pick<AgentPreset, 'id' | 'command' | 'args' | 'driver' | 'model'>>, presetId: string | null, model: string | null): AiChoice | null {
  const preset = presets.find((one) => one.id === presetId);
  const driver = preset ? driverOf(preset) : null;
  if (driver !== 'claude' && driver !== 'codex') return null;
  return { hostId: 't3', instanceId: driver === 'codex' ? 'codex' : 'claudeAgent', model: model ?? preset?.model ?? null, effort: null };
}

/** When a project was last at work, as its card on the shelf says it: "Today", "Yesterday", "3 days ago", then the date. */
export function lastWords(ms: number, now = Date.now()): string {
  const day = (at: number): number => {
    const d = new Date(at);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = day(now) - day(ms);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * Where a task a conversation starts begins (start_task, a workflow's phase): a lead held by a host gives its child to
 * the same host, in the lead's own project, never to the first host that knows the folder (a child of an Orca chat in a
 * folder T3 Code knows too stays with Orca). A host that makes no worktree for a chat (Orca) begins it in
 * the project, as its lead works, and on top of nothing. A task for another project goes where that folder is known.
 */
export function childPlace(lead: { hostId: AgentHostId; worktree: boolean } | null, elsewhere: boolean): { host?: AgentHostId; isolation?: 'local'; onTop?: null } {
  if (lead === null || elsewhere) return {};
  return { host: lead.hostId, ...(lead.worktree ? {} : { isolation: 'local' as const, onTop: null }) };
}
