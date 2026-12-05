// A task's name and its branch's, written by its agent (T3 Code and Conductor name a thread and its
// branch from the first message). After the first turn the conversation's own agent is asked once, with the lightest
// model it lists, for a title in the language the user wrote in and a few English words for the branch. Pure: what is
// asked, what an answer may hold, and whether a branch may still take a new name. main/task-names.ts asks.

import { slugOf, type Task } from './tasks.ts';

/** What is given of the user's first words and of the first answer. */
const SAID_MAX = 3000;
const ANSWER_MAX = 2000;
export const NAME_TITLE_MAX = 80;
/** Words of a branch's name, at most (before the task's own six letters). */
const BRANCH_WORDS = 5;

/** The answer's shape, for the agent's structured output. */
export const NAME_SHAPE = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'At most six words, in the language the user wrote in' },
    branch: { type: 'string', description: 'Two to five lower-case English words joined by hyphens' },
  },
  required: ['title', 'branch'],
  additionalProperties: false,
} as const;

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/** What the agent is asked: the user's first words and the start of its first answer. */
export function namePrompt(said: string, answered: string): string {
  return [
    'Name this conversation for a list of conversations, and its git branch. Reply with the JSON asked for, nothing else.',
    '- "title": at most six words, in the language the user wrote in, saying what the work is (not "Conversation about …"), without quotes or a full stop.',
    '- "branch": two to five lower-case English words joined by hyphens, for a git branch (as in "fix-login-timeout").',
    '',
    'The user’s first message:',
    '<<<',
    cut(said.trim(), SAID_MAX),
    '>>>',
    '',
    'The start of the first answer:',
    '<<<',
    cut(answered.trim(), ANSWER_MAX),
    '>>>',
  ].join('\n');
}

/** The name in an answer: a title of one line, and the branch's words (null when there are none); or why there is none. */
export function nameFrom(value: unknown): { title: string; branch: string | null } | string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'The answer was no name';
  const raw = value as Record<string, unknown>;
  const title = typeof raw['title'] === 'string'
    ? raw['title']
        .replace(/\s+/g, ' ')
        .trim()
        // Quotes around it and a full stop at its end are not the name.
        .replace(/^["'“”‘’「『]+|["'“”‘’」』]+$/g, '')
        .replace(/[.。]+$/u, '')
        .trim()
    : '';
  if (title === '') return 'The answer held no title';
  // Words of letters and digits only (slugOf says "task" of none, which is no name).
  const branch = typeof raw['branch'] === 'string' ? raw['branch'] : '';
  const words = /[a-z0-9]/i.test(branch.normalize('NFKD')) ? slugOf(branch).split('-').filter(Boolean).slice(0, BRANCH_WORDS) : [];
  return { title: title.length > NAME_TITLE_MAX ? `${title.slice(0, NAME_TITLE_MAX - 1).trimEnd()}…` : title, branch: words.length > 0 ? words.join('-') : null };
}

/** The six letters of a task's id that end its branch's name. */
export const branchTail = (taskId: string): string => taskId.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase();

/** The branch's new name: its first word kept, the new words, the task's own six letters. */
export function renamedBranch(branch: string, words: string, taskId: string): string {
  const head = branch.includes('/') ? branch.slice(0, branch.indexOf('/')) : 'mozel';
  return `${head}/${words}-${branchTail(taskId)}`;
}

/**
 * Why a task's branch keeps its name (null: it may take a new one). Only a branch Mozel made for this task (its first
 * word, then words, then the task's own six letters), in a worktree of its own, never pushed, with no pull request, not
 * landed, and that no other task stands on or started from: a name others know is not changed under them.
 */
export function branchKept(task: Pick<Task, 'id' | 'isolation' | 'branch' | 'pull' | 'outcome' | 'archivedAt'>, others: ReadonlyArray<Pick<Task, 'id' | 'stackedOn' | 'base' | 'archivedAt'>>, pushed: boolean): string | null {
  if (task.isolation !== 'worktree' || !task.branch) return 'It works in the project’s own checkout';
  if (!new RegExp(`^[a-z0-9][a-z0-9-]{0,29}/[a-z0-9]+(?:-[a-z0-9]+)*-${branchTail(task.id)}$`).test(task.branch)) return 'Its branch is not one Mozel made for it';
  if (task.archivedAt !== null || task.outcome) return 'It has landed or been put away';
  if (task.pull) return 'It has a pull request';
  if (pushed) return 'Its branch was pushed';
  if (others.some((one) => one.id !== task.id && one.archivedAt === null && (one.stackedOn === task.id || one.base === task.branch))) return 'Another task stands on its branch';
  return null;
}
