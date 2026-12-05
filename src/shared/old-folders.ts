// The tidy of what Mozel's own retired engine left. Every conversation goes through a linked host (T3 Code, Orca); a
// conversation of the engine is an agent tab, or a task record of Mozel's, whose thread is no host's
// (`hostOfConversation` is null). A project folder is archived once, in Mozel's own mark (reversible from Archived),
// when, in every space it stands in, it holds such tabs and nothing else, or it holds nothing (the app closes an engine
// tab whose conversation is gone, which leaves its folder empty) while Mozel's task records for its folder are the
// engine's alone (at least one). A folder with anything else in it (a page, a terminal, a board, a host's conversation,
// a quick chat), or with a task of Mozel's that is not the engine's (a terminal task), is not touched, nor a project's
// tray. Nothing is closed or deleted.

import { hostOfConversation } from './agent-hosts.ts';

export interface OldFolderSpace {
  groups: ReadonlyArray<{ id: string; name: string; root: string | null; tray?: string }>;
  groupOf: Readonly<Record<string, string>>;
  splits: ReadonlyArray<{ id: string; itemIds: readonly string[] }>;
  itemIds: readonly string[];
}

export interface OldFolderItem {
  kind: string;
  threadId?: string | null | undefined;
  quick?: boolean | undefined;
}

/** Whether a tab is a conversation of Mozel's retired engine: an agent tab (not a quick chat) whose thread is no host's. */
export function isEngineLeftover(item: OldFolderItem): boolean {
  return item.kind === 'agent' && item.quick !== true && typeof item.threadId === 'string' && hostOfConversation(item.threadId) === null;
}

/** Whether a task record of Mozel's is the engine's: its conversation's thread is no host's. */
export function isEngineTask(task: { threadId: string | null }): boolean {
  return task.threadId !== null && hostOfConversation(task.threadId) === null;
}

/** The project folders (by root) left by the engine alone, as said above; with their names. */
export function oldEngineFolders(spaces: readonly OldFolderSpace[], itemOf: (id: string) => OldFolderItem | undefined, tasks: ReadonlyArray<{ root: string; threadId: string | null }> = []): Array<{ root: string; name: string }> {
  const seen = new Map<string, { name: string; held: number; other: boolean }>();
  for (const space of spaces) {
    for (const group of space.groups) {
      if (group.root === null || group.tray !== undefined) continue;
      const one = seen.get(group.root) ?? { name: group.name, held: 0, other: false };
      seen.set(group.root, one);
      for (const id of space.itemIds) {
        const split = space.splits.find((each) => each.itemIds.includes(id));
        if (space.groupOf[split ? split.id : id] !== group.id) continue;
        const item = itemOf(id);
        if (item && isEngineLeftover(item)) one.held += 1;
        else one.other = true;
      }
    }
  }
  const engineTasks = (root: string): number => tasks.filter((task) => task.root === root && isEngineTask(task)).length;
  const otherTasks = (root: string): number => tasks.filter((task) => task.root === root && !isEngineTask(task)).length;
  return [...seen]
    .filter(([root, one]) => !one.other && otherTasks(root) === 0 && (one.held > 0 || engineTasks(root) > 0))
    .map(([root, one]) => ({ root, name: one.name }));
}
