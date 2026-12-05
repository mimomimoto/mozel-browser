// Linear (docs/decisions/0009-the-remaining-gaps.md; T3 Code's `issue-tracker-linear`): issues with a label start
// tasks, asked of Linear's GraphQL API with the user's personal API key (main/linear.ts). Linear is not where a
// repository lives: a rule of Linear's names its project as any rule does, and reads the whole workspace's issues with
// its label. Written from Linear's public GraphQL schema (issues, IssueFilter, PaginationOrderBy); not yet tried
// against a real workspace. Pure.

import type { Issue } from './issue-rules.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');

export const LINEAR_API = 'https://api.linear.app/graphql';

/** The open issues (not completed, not cancelled) with a label, newest change first. The label is a variable, never part of the query. */
/** The workspace's open issues, whatever their labels (the home's "From an issue or PR…"), the newest change first. */
export const LINEAR_OPEN_ISSUES = `query MozelOpenIssues($first: Int!) {
  issues(first: $first, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled"] } } }) {
    nodes { id identifier title description url }
  }
}`;

export const LINEAR_ISSUES = `query MozelIssues($label: String!, $first: Int!) {
  issues(first: $first, orderBy: updatedAt, filter: { labels: { some: { name: { eqIgnoreCase: $label } } }, state: { type: { nin: ["completed", "canceled"] } } }) {
    nodes { id identifier title description url }
  }
}`;

/**
 * A number for an issue that is the same every time: Linear's numbers are per team (ENG-12 and OPS-12), so the first
 * twelve hex digits of its id (a UUID) stand for it where a rule keeps what it has seen. Below 2^48: a safe integer.
 */
export function linearNumber(id: string): number | null {
  const hex = id.replace(/-/g, '').slice(0, 12);
  return /^[0-9a-f]{12}$/i.test(hex) ? parseInt(hex, 16) : null;
}

/** What `issues` answered, as the issues a rule reads: named as Linear names them (ENG-12). */
export function linearIssuesFrom(raw: unknown): Issue[] {
  const nodes = obj(obj(obj(raw)['data'])['issues'])['nodes'];
  if (!Array.isArray(nodes)) return [];
  const out: Issue[] = [];
  for (const node of nodes.map(obj)) {
    const number = linearNumber(text(node['id'], 64));
    const name = text(node['identifier'], 40);
    const url = text(node['url'], 2048);
    if (number === null || !/^[A-Z][A-Z0-9]{0,9}-\d{1,9}$/.test(name)) continue;
    out.push({ number, name, title: text(node['title'], 256), body: text(node['description'], 20_000), url: /^https:\/\/linear\.app\//.test(url) ? url : '', branch: null });
  }
  return out;
}

/** What went wrong, from the status and the answer's `errors` (Linear says a refused key with a 400 and an error of its own). */
export function linearProblem(status: number, body: string): string | null {
  let errors: Json[] = [];
  try {
    const list = obj(JSON.parse(body) as unknown)['errors'];
    errors = Array.isArray(list) ? list.map(obj) : [];
  } catch {
    // Not JSON: the status speaks.
  }
  const said = errors.map((error) => `${text(obj(error['extensions'])['type'], 80)} ${text(error['message'], 300)}`).join(' ');
  if (status === 401 || /authenticat/i.test(said)) return 'Linear refused the key: enter it again in Settings › Agents';
  if (status === 429 || /ratelimit/i.test(said.replace(/\s/g, ''))) return 'Linear asks to wait: too many requests for now';
  if (errors.length > 0) {
    const first = errors[0]!;
    const plain = text(obj(first['extensions'])['userPresentableMessage'], 300) || text(first['message'], 300);
    return `Linear: ${plain || 'the question was refused'}`;
  }
  if (status < 200 || status >= 300) return `Linear answered ${status}`;
  return null;
}
