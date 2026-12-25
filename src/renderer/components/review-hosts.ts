// Which host a reviewed task's conversation is in. A T3 Code thread or an Orca chat is reviewed as a task of its own
// checkout (components/task-review.ts and its parts), and its commit, push and pull request go through that host.

import type { Task } from '../../shared/tasks.ts';
import { T3_PRESET } from '../../shared/t3-wire.ts';

/**
 * A T3 Code conversation shown as a task of its own checkout (main/t3/branch.ts): commit, push, pull request and review
 * go through T3 Code's commands so its thread shows them, and T3's git status tells the review what its other clients did.
 */
export const hosted = (task: Pick<Task, 'presetId'>): boolean => task.presetId === T3_PRESET;
/** Copy of shared/orca-wire.ts's `ORCA_PRESET` (that module needs Node's crypto and stays out of the chrome page). */
const ORCA_PRESET = 'orca';
/**
 * An Orca chat, shown the same way (main/orca/branch.ts): read with Mozel's git, committed and pushed through Orca's
 * commands; its pull requests and worktrees are Orca's, and named as such.
 */
export const ofOrca = (task: Pick<Task, 'presetId'>): boolean => task.presetId === ORCA_PRESET;
