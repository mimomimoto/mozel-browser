// The desk's agent and shelf as data (components/tasks.ts draws them): which preset a start is saved
// under when a rule or a draft needs one, a prompt link's preset as the chip's choice, and how a
// project's card says when it was last active.

import { driverOf } from './agent.ts';
import type { AgentPreset } from './ipc.ts';
import type { AiChoice } from './mozel-ai.ts';
import { T3_PRESET } from './t3-wire.ts';

/** The preset a desk start is saved under when one is needed (a saved task, a schedule, a rule, the door's hook): the preset whose program matches the chosen provider, else the first; T3 Code's own when there is none. The launch itself uses the agent chosen on the chip, never the preset. */
export function presetFor(presets: ReadonlyArray<Pick<AgentPreset, 'id' | 'command' | 'args' | 'driver'>>, choice: AiChoice | null): string {
  const want = choice?.instanceId === 'codex' ? 'codex' : choice?.instanceId === 'claudeAgent' ? 'claude' : null;
  return (want ? presets.find((preset) => driverOf(preset) === want) : undefined)?.id ?? presets[0]?.id ?? T3_PRESET;
}

/** A preset named by a prompt link or a saved task, as the desk's agent: its provider in T3 Code and its model; null when the preset maps to no provider. */
export function choiceOfPreset(presets: ReadonlyArray<Pick<AgentPreset, 'id' | 'command' | 'args' | 'driver' | 'model'>>, presetId: string | null, model: string | null): AiChoice | null {
  const preset = presets.find((one) => one.id === presetId);
  const driver = preset ? driverOf(preset) : null;
  if (driver !== 'claude' && driver !== 'codex') return null;
  return { hostId: 't3', instanceId: driver === 'codex' ? 'codex' : 'claudeAgent', model: model ?? preset?.model ?? null, effort: null };
}

/** When a project was last active, as its shelf card says: "Today", "Yesterday", "3 days ago", then the date. */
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
