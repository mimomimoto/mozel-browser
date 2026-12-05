// The words a task's changes are landed with, written by the task's own agent (T3 Code's and Zed's generated commit
// messages and pull requests; Factory's and Conductor's that follow the repository's template): a commit message, a
// pull request's title and its body. Asked once, beside the conversation, from the changes as they stand; the user
// reads and changes them in the review before anything is committed or opened.

import { valueFaults, type ResultShape } from './result-shape.ts';

export interface TaskWords {
  /** The commit message: a subject line, then (when it helps) a blank line and a short body. */
  commit: string;
  /** The pull request's title. */
  title: string;
  /** The pull request's body, in Markdown, after the repository's template when it has one. */
  body: string;
}

/** How much of the diff goes into the question (the rest is named in the list of files). */
export const WORDS_DIFF_MAX = 60_000;
/** How much of a pull request template goes into the question. */
export const WORDS_TEMPLATE_MAX = 4_000;
/** Where a repository keeps its pull request template, the first found counting. */
export const PR_TEMPLATE_PATHS = ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md'];

const text = (max: number, min = 0): ResultShape => ({ type: 'string', ...(min > 0 ? { minLength: min } : {}), maxLength: max });

export const WORDS_SHAPE: ResultShape = {
  type: 'object',
  properties: { commit: text(4_000, 1), title: text(200, 1), body: text(20_000) },
  required: ['commit', 'title', 'body'],
  additionalProperties: false,
};

export function wordsPrompt(input: { title: string; base: string; stat: string; log: string; diff: string; template: string }): string {
  const diff = input.diff.length > WORDS_DIFF_MAX ? `${input.diff.slice(0, WORDS_DIFF_MAX)}\n… (the rest of the diff is left out; the files are in the current directory)` : input.diff;
  return [
    `Write the words these changes are landed with. The task they were made for: "${input.title}". They are against \`${input.base}\`; the files are in the current directory as they stand now.`,
    '',
    'commit: a commit message. A subject line of at most 72 characters in the imperative mood ("Fix…", "Add…"), saying what the change does; then, only when it helps, a blank line and a few lines on why.',
    'title: the pull request\'s title, at most 72 characters, as a person would write it.',
    input.template.trim() !== ''
      ? "body: the pull request's body in Markdown, filled in after the repository's template below (keep its headings; leave out what does not apply). Say what changed and why, and how it was tested if the changes or the commits say so."
      : "body: the pull request's body in Markdown: what changed and why, in a few short lines or a short list, and how it was tested if the changes or the commits say so.",
    'Write in the language the task was asked in. Say only what the changes show; do not invent tests, issues or numbers.',
    ...(input.template.trim() !== '' ? ['', "The repository's pull request template:", '```', input.template.slice(0, WORDS_TEMPLATE_MAX), '```'] : []),
    '',
    'The files changed (status, path):',
    input.stat || '(none)',
    '',
    'The commits on the task so far:',
    input.log || '(none yet: the changes are not committed)',
    '',
    'The diff:',
    '```diff',
    diff,
    '```',
  ].join('\n');
}

/** The words as the agent gave them, checked; or why they cannot be used. */
export function wordsFrom(value: unknown): TaskWords | string {
  const faults = valueFaults(WORDS_SHAPE, value);
  if (faults.length > 0) return `The agent's words were not of the right shape: ${faults[0]}`;
  const words = value as TaskWords;
  const commit = words.commit.trim().replace(/\r\n/g, '\n');
  const title = words.title.trim().replace(/\s+/g, ' ');
  if (commit === '' || title === '') return 'The agent wrote no commit message or no title';
  return { commit, title, body: words.body.trim().replace(/\r\n/g, '\n') };
}
