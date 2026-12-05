// Jira Cloud: issues with a label start tasks, and the home's "From
// an issue or PR…" lists the open ones, asked of Jira's REST API v3 with the user's Atlassian email and API token
// (main/jira.ts). Written from Atlassian's documents: Basic authentication with email:token, the description in the
// Atlassian Document Format, and the issue search `POST /rest/api/3/search/jql` (the old `/rest/api/3/search` was
// removed from Jira Cloud in 2025, Atlassian's knowledge base says). Not yet tried against a real site. Pure.

import type { Issue } from './issue-rules.ts';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** A Jira Cloud site: its name under atlassian.net, nothing else (the key goes to that host only). */
export const JIRA_SITE = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/i;
/** An issue's key as Jira writes it (ENG-12). */
export const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,9}-\d{1,9}$/;
/** Issues asked for at once. */
export const JIRA_MAX = 30;

/** The search's address on a site. */
export const jiraSearchUrl = (site: string): string => `https://${site.toLowerCase()}/rest/api/3/search/jql`;

/** A label as a JQL string: in double quotes, with the quote and the backslash escaped (the label is the user's word). */
export function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** What is asked: the open issues (not in the Done category), with the label where there is one, the newest change first. */
export function jiraSearch(label: string): { jql: string; maxResults: number; fields: string[] } {
  const open = 'statusCategory != Done';
  return { jql: `${label.trim() ? `labels = ${jqlString(label.trim())} AND ` : ''}${open} ORDER BY updated DESC`, maxResults: JIRA_MAX, fields: ['summary', 'description'] };
}

/**
 * A description in the Atlassian Document Format as plain text: its text nodes in order, a line between blocks, a hard
 * break as a line; mentions and emoji by their text where they carry one. Bounded in depth and length.
 */
export function adfText(node: unknown, max = 20_000): string {
  const blocks = new Set(['paragraph', 'heading', 'blockquote', 'codeBlock', 'listItem', 'rule', 'panel', 'tableRow']);
  let out = '';
  const walk = (value: unknown, depth: number): void => {
    if (out.length >= max || depth > 40) return;
    const one = obj(value);
    const type = text(one['type'], 40);
    if (type === 'text') out += text(one['text'], max);
    else if (type === 'hardBreak') out += '\n';
    else if (type === 'mention' || type === 'emoji') out += text(obj(one['attrs'])['text'], 200);
    const content = one['content'];
    if (Array.isArray(content)) for (const child of content) walk(child, depth + 1);
    if (blocks.has(type) && !out.endsWith('\n')) out += '\n';
  };
  walk(node, 0);
  return out.replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

/** What the search answered, as the issues a rule reads: named as Jira names them (ENG-12), linked to the site's page of each. */
export function jiraIssuesFrom(raw: unknown, site: string): Issue[] {
  const issues = obj(raw)['issues'];
  if (!Array.isArray(issues) || !JIRA_SITE.test(site)) return [];
  const out: Issue[] = [];
  for (const issue of issues.map(obj)) {
    const id = Number(text(issue['id'], 20));
    const key = text(issue['key'], 20);
    if (!Number.isSafeInteger(id) || id <= 0 || !JIRA_KEY.test(key)) continue;
    const fields = obj(issue['fields']);
    out.push({ number: id, name: key, title: text(fields['summary'], 256), body: adfText(fields['description']), url: `https://${site.toLowerCase()}/browse/${key}`, branch: null });
  }
  return out;
}

/** What went wrong, from the status and Jira's `errorMessages` and `errors`. */
export function jiraProblem(status: number, body: string): string | null {
  let said = '';
  try {
    const answer = obj(JSON.parse(body) as unknown);
    const messages = Array.isArray(answer['errorMessages']) ? answer['errorMessages'].map((one) => text(one, 300)) : [];
    said = [...messages, ...Object.values(obj(answer['errors'])).map((one) => text(one, 300))].filter(Boolean).join(' ');
  } catch {
    // Not JSON: the status speaks.
  }
  if (status === 401 || status === 403) return 'Jira refused the email and token: enter them again in Settings › Agents';
  if (status === 429) return 'Jira asks to wait: too many requests for now';
  if (status === 400 && said) return `Jira: ${said}`;
  if (status < 200 || status >= 300) return `Jira answered ${status}${said ? `: ${said}` : ''}`;
  return null;
}
