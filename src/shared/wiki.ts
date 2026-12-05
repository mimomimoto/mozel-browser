// A project's wiki (as Devin's DeepWiki: pages of a codebase with architecture diagrams and links to
// the source, its steering file naming pages and their parents): written on a press by an agent that reads the project
// and changes nothing (main/agent/once.ts), kept in the profile, shown on the project's page as one document with its
// sections (components/project.ts). Not the review's guide through a task's changes (shared/guide.ts). Pure: the
// question, the answer's shape, what is kept of it.

/** At most this many sections; each at most this long, with at most this many files. */
export const WIKI_PAGES_MAX = 12;
export const WIKI_BODY_MAX = 12_000;
export const WIKI_FILES_MAX = 12;
export const WIKI_TITLE_MAX = 80;
/** How long writing it may take. */
export const WIKI_WRITE_MS = 15 * 60_000;

export interface WikiPage {
  title: string;
  /** Markdown; a ```mermaid block is drawn as a diagram. */
  body: string;
  /** The files it is about, relative to the project's folder. */
  files: string[];
}

export interface Wiki {
  /** When it was written, by which agent, and at which commit (null where the folder is no repository). */
  at: number;
  by: string;
  head: string | null;
  pages: WikiPage[];
}

/** The shape the agent answers in (Claude Code's --json-schema, Codex's --output-schema). */
export const WIKI_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['pages'],
  properties: {
    pages: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'body', 'files'],
        properties: { title: { type: 'string' }, body: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
} as const;

/**
 * What the agent is asked: to read the project (read and search only) and write a wiki for someone new to it: an
 * overview with a diagram of its parts first, then a section per part, each naming the files it is about. A steering
 * file of the project's own, when there is one, says which sections it wants (Devin's `.devin/wiki.json`).
 */
export function wikiPrompt(project: string, steering: string | null): string {
  return [
    `Write a wiki of the project “${project}”, whose folder you are in, for someone who is new to it.`,
    'Read what you need (its README and notes, how it is laid out, its main modules and how they call each other); read and search only, change nothing and run nothing.',
    `Write at most ${WIKI_PAGES_MAX} sections, the overview first. The overview says what the project is for and how it is put together, with one Mermaid diagram of its parts (a \`\`\`mermaid block). Then one section per part that matters: what it does, the ideas a reader needs, where to start reading, and what to be careful about.`,
    `For each section: a "title" of at most six words; a "body" in Markdown of at most ${Math.round(WIKI_BODY_MAX / 1000)} thousand characters, with code names in backticks; and "files", the paths (relative to the project's folder) it is about, at most ${WIKI_FILES_MAX}.`,
    'Say only what the files show; where you are not sure, say so. Write in the language the project’s own notes are written in.',
    ...(steering ? ['', 'The project asks for these sections (its own .mozel/wiki.json; follow it where the files allow):', steering.slice(0, 4000)] : []),
    '',
    'Answer with {"pages": [{"title": "…", "body": "…", "files": ["…"]}]}.',
  ].join('\n');
}

/** A path of the project as a section may name it: relative, inside the folder, of plain parts. */
export function wikiPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const file = raw.trim().replace(/^\.\//, '').replace(/[#:]L?\d+(?:-L?\d+)?$/, '');
  if (file === '' || file.length > 500 || file.startsWith('/') || /^[A-Za-z]:/.test(file) || file.includes('\\') || file.includes('\0')) return null;
  if (file.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  return file;
}

/** What the agent answered, as sections that may be kept and shown; a string says what was wrong with it. */
export function wikiPagesFrom(value: unknown): WikiPage[] | string {
  const list = (value as { pages?: unknown } | null)?.pages;
  if (!Array.isArray(list)) return 'The agent did not answer with sections.';
  const pages: WikiPage[] = [];
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const page = raw as Record<string, unknown>;
    const title = typeof page['title'] === 'string' ? page['title'].replace(/\s+/g, ' ').trim().slice(0, WIKI_TITLE_MAX) : '';
    const body = typeof page['body'] === 'string' ? page['body'].replace(/\r\n?/g, '\n').trim().slice(0, WIKI_BODY_MAX) : '';
    if (title === '' || body === '') continue;
    const files = [...new Set((Array.isArray(page['files']) ? page['files'] : []).map(wikiPath).filter((file): file is string => file !== null))].slice(0, WIKI_FILES_MAX);
    pages.push({ title, body, files });
    if (pages.length === WIKI_PAGES_MAX) break;
  }
  return pages.length > 0 ? pages : 'The agent wrote no section.';
}

/** A kept wiki, read back: each part of its kind, or none. */
export function wikiFromRecord(raw: unknown): Wiki | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pages = wikiPagesFrom({ pages: r['pages'] });
  if (typeof pages === 'string' || typeof r['at'] !== 'number' || typeof r['by'] !== 'string') return null;
  const head = typeof r['head'] === 'string' && /^[0-9a-f]{7,64}$/.test(r['head']) ? r['head'] : null;
  return { at: r['at'], by: r['by'].slice(0, 100), head, pages };
}

/** An id for a section, for its place in the document (an anchor of the page's own). */
export function wikiAnchor(index: number): string {
  return `wiki-${index + 1}`;
}

// ----- asking it (as Devin's "Ask Devin" beside its wiki) ---------------------------------------------------------

/** How long a question may be, how long its answer may take, and how much of the wiki goes with it. */
export const WIKI_ASK_MAX = 2_000;
export const WIKI_ASK_MS = 5 * 60_000;
const WIKI_ASK_CONTEXT = 30_000;

export const WIKI_ANSWER_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'files'],
  properties: { answer: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } },
} as const;

/**
 * A question about the project, for its agent to answer by reading (read and search only): its wiki, where there is
 * one, as a map to check against the files, which may have moved on since it was written.
 */
export function wikiAskPrompt(project: string, question: string, wiki: Wiki | null): string {
  let room = WIKI_ASK_CONTEXT;
  const pages: string[] = [];
  for (const page of wiki?.pages ?? []) {
    const text = `## ${page.title}\n${page.body}`;
    if (text.length > room) break;
    pages.push(text);
    room -= text.length;
  }
  return [
    `Answer a question about the project “${project}”, whose folder you are in.`,
    'Read and search what you need; change nothing and run nothing.',
    wiki ? `Its wiki, written ${wiki.head ? `at commit ${wiki.head.slice(0, 7)}` : 'earlier'}, is below: use it as a map, and check what you say against the files (the code may have moved on).` : 'It has no wiki yet: read the files.',
    'Answer in Markdown, briefly (about 300 words at most), with code names in backticks; where you are not sure, say so. "files" are the paths, relative to the folder, that your answer rests on: eight at most.',
    'Write in the language the question is asked in.',
    '',
    'The question:',
    question.slice(0, WIKI_ASK_MAX),
    ...(pages.length > 0 ? ['', 'The wiki:', ...pages] : []),
    '',
    'Answer with {"answer": "…", "files": ["…"]}.',
  ].join('\n');
}

/** What the agent answered a question with, to be shown; a string says what was wrong with it. */
export function wikiAnswerFrom(value: unknown): { answer: string; files: string[] } | string {
  if (!value || typeof value !== 'object') return 'The agent did not answer with an answer';
  const raw = value as Record<string, unknown>;
  const answer = typeof raw['answer'] === 'string' ? raw['answer'].trim().slice(0, WIKI_BODY_MAX) : '';
  if (answer === '') return 'The agent answered with nothing';
  const files = [...new Set((Array.isArray(raw['files']) ? raw['files'] : []).map(wikiPath).filter((file): file is string => file !== null))].slice(0, 8);
  return { answer, files };
}

/**
 * The wiki's index of files: every file a section names, in the order of their paths, each with the
 * sections that name it (by their place), so that "where is this file explained?" is one look.
 */
export function wikiIndex(pages: readonly WikiPage[]): Array<{ file: string; sections: number[] }> {
  const of = new Map<string, number[]>();
  pages.forEach((page, index) => {
    for (const file of page.files) {
      const at = of.get(file) ?? [];
      if (!at.includes(index)) at.push(index);
      of.set(file, at);
    }
  });
  return [...of.entries()].map(([file, sections]) => ({ file, sections })).sort((a, b) => a.file.localeCompare(b.file));
}
