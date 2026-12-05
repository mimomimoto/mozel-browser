// The three cards T3 Code draws for what only the user can answer, read from its contracts and its own client
// (T3 Code's packages/contracts/src/orchestrationV2.ts, secretRequest.ts, peerLink.ts, agentFeedback.ts;
// packages/client-runtime/src/secretRequest.ts, linkRequest.ts, feedbackRequest.ts):
//
// - `secret_request`: a value the agent asks for (an API token). Answered with `secrets.answerRequest`
//   ({threadId, turnItemId, answer: {type: 'save', secret} | {type: 'save', values} | {type: 'decline'}}); T3 keeps
//   the value behind a one-use reference and the thread learns only `secretStatus`.
// - `link_request`: the agent asks to link another of the user's machines. Answered with `peerLinks.answerRequest`,
//   which needs the `access:write` scope Mozel does not ask for: Mozel offers its Decline only where T3 granted it.
// - `feedback_request`: a report for the T3 team, shown for approval. Answered with `agentFeedback.answerRequest`
//   ({threadId, turnItemId, answer: 'send' | 'decline', includeConversation?}).
//
// Pure: no I/O, so that the unit tests read every rule here.

import type { AgentRequest, FeedbackOutline, SecretField } from './agent.ts';

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');


/** Where a card stands: waiting here, waiting in the thread it was forked from, or answered (with T3's words for how). */
export type CardState = { kind: 'pending' } | { kind: 'elsewhere'; words: string } | { kind: 'answered'; words: string };

/** T3's words for each ending (secretRequestDisplay, linkRequestDisplay, feedbackRequestDisplay). */
export function cardState(item: Rec, inherited: boolean): CardState {
  const type = str(item['type']);
  const status = str(item[type === 'secret_request' ? 'secretStatus' : type === 'link_request' ? 'linkStatus' : 'feedbackStatus']);
  if (status === 'pending' || status === '') return inherited ? { kind: 'elsewhere', words: type === 'feedback_request' ? 'Waiting in the original thread' : 'Waiting for an answer in the original thread' } : { kind: 'pending' };
  if (type === 'secret_request') return { kind: 'answered', words: status === 'saved' ? 'Saved securely and kept private' : status === 'declined' ? 'Declined' : 'Request ended' };
  if (type === 'feedback_request') return { kind: 'answered', words: status === 'sent' ? 'Sent' : status === 'declined' ? 'Not sent' : 'Closed without sending' };
  if (status === 'linked') {
    const target = str(item['linkedLabel']) || (str(item['url']) ? linkDestination(str(item['url'])) : '');
    const access = str(item['linkedAccess']) ? (ACCESS_WORDS[str(item['linkedAccess'])] ?? str(item['linkedAccess'])) : '';
    return { kind: 'answered', words: `${target ? `Linked ${target}` : 'Linked a machine'}${access ? ` · ${access}` : ''}` };
  }
  if (status === 'failed') return { kind: 'answered', words: str(item['failure']) ? `Could not link: ${str(item['failure'])}` : 'Could not link: the other environment refused' };
  return { kind: 'answered', words: status === 'declined' ? 'Declined' : 'Request ended' };
}

/** The line a card leaves in the turn once it is answered, or while it waits elsewhere: what it was, and how it ended. */
export function cardLine(item: Rec, state: Exclude<CardState, { kind: 'pending' }>): string {
  const type = str(item['type']);
  if (type === 'secret_request') return `${str(item['label']) || 'A secret'} · ${state.words}`;
  if (type === 'feedback_request') return `Feedback for the T3 team · ${state.words}`;
  return state.words;
}

// ----- a secret ----------------------------------------------------------------------------------

/** The http(s) page a secret card may open, or null for anything else (contracts' secretRequestPageUrl). */
export function pageUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.host !== '' ? url : null;
  } catch {
    return null;
  }
}

// T3's rule for a link the agent put in its reason instead of `url` (client-runtime secretRequest.ts, REASON_LINK): the
// one distinct http(s) link there, trailing sentence punctuation dropped.
const REASON_LINK = /`(https?:\/\/[^`\s]+)`|<(https?:\/\/[^>\s]+)>|\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/[^\s<>"'`[\]]+)/giu;
function trimPunctuation(link: string): string {
  let end = link.length;
  while (end > 0 && '.,;:!?)'.includes(link[end - 1]!)) {
    const kept = link.slice(0, end);
    if (link[end - 1] === ')' && kept.split('(').length > kept.split(')').length - 1) break;
    end -= 1;
  }
  return link.slice(0, end);
}
function reasonLink(reason: string): string | undefined {
  const raw = Array.from(reason.matchAll(REASON_LINK), (match) => {
    const [, ticked, angled, target, bare] = match;
    return bare === undefined ? (ticked ?? angled ?? target ?? '') : trimPunctuation(bare).replace(/[*_]+$/u, '');
  });
  const links = new Set(raw.map((link) => pageUrl(link)?.href ?? link));
  return links.size === 1 ? [...links][0] : undefined;
}

/** The page the card offers to open: the request's `url`, else the one link in its reason; only http(s). */
export function secretPage(item: Rec): string | null {
  const raw = str(item['url']) || reasonLink(str(item['reason']));
  const url = raw ? pageUrl(raw) : null;
  return url ? url.href : null;
}

/** The card's inputs: one for a request without fields (masked), else one per field (`secret: false` shows the text). */
export function secretFields(item: Rec): SecretField[] {
  const fields = Array.isArray(item['fields']) ? (item['fields'] as unknown[]).map(rec) : null;
  if (!fields) return [{ key: '', label: str(item['label']) || 'The secret', placeholder: str(item['placeholder']) || 'Paste the secret', secret: true }];
  return fields.map((field) => ({ key: str(field['name']), label: str(field['label']) || str(field['name']), placeholder: str(field['placeholder']), secret: field['secret'] !== false }));
}

/** What the card promises of where the value goes (secretRequestPrivacyNote): a `file` request may not promise more. */
export function secretPrivacyNote(request: { file: boolean; fields: SecretField[] }): string {
  if (!request.file) return 'Stored securely by T3 Code, never shown to the agent';
  return request.fields.length > 1 || request.fields[0]?.key !== '' ? 'Kept out of chat by T3 Code, in private files this agent’s commands can read for 24 hours' : 'Kept out of chat by T3 Code, in a private file this agent’s commands can read for 24 hours';
}

/** A secret card from T3's item. */
export function secretCard(id: string, item: Rec, at: number): Extract<AgentRequest, { kind: 'secret' }> {
  const page = secretPage(item);
  const fields = secretFields(item);
  return {
    id,
    kind: 'secret',
    entry: null,
    label: str(item['label']) || 'A secret',
    reason: str(item['reason']).trim(),
    page,
    // The address in full under the press only where the agent named it (a link found in the reason is shown there).
    pageShown: page && str(item['url']) ? str(item['url']) : null,
    fields,
    file: item['delivery'] === 'file',
    at,
  };
}

/** The most a value may be (the IPC channel's limit too). */
export const SECRET_VALUE_MAX = 10_000;

/**
 * T3's answer for what was typed (secretRequestAnswerInput), or null until every field has a value. `values` by field
 * key; a request without fields answers `{type: 'save', secret}`, one with fields `{type: 'save', values}` with exactly
 * its field names. Values are trimmed, as T3's client trims them.
 */
export function secretAnswer(fields: SecretField[], values: ReadonlyArray<{ key: string; value: string }> | null): Rec | null {
  if (values === null) return { type: 'decline' };
  const given = new Map<string, string>();
  for (const one of values) {
    if (given.has(one.key) || !fields.some((field) => field.key === one.key)) return null;
    given.set(one.key, one.value.trim());
  }
  const entries = fields.map((field) => [field.key, given.get(field.key) ?? ''] as const);
  if (entries.some(([, value]) => value === '' || value.length > SECRET_VALUE_MAX)) return null;
  if (fields.length === 1 && fields[0]!.key === '') return { type: 'save', secret: entries[0]![1] };
  return { type: 'save', values: Object.fromEntries(entries) };
}

// T3's words for a failed answer (contracts' SECRET_REQUEST_FAILURE_MESSAGES, PEER_LINK_REQUEST_FAILURE_MESSAGES,
// AGENT_FEEDBACK_REQUEST_FAILURE_MESSAGES), by its error's tag and reason.
const FAILURES: Record<string, Record<string, string>> = {
  SecretRequestError: {
    load_failed: 'Could not load the secret request.',
    not_found: 'This secret request no longer exists.',
    already_answered: 'This secret request was already answered.',
    fields_mismatch: 'This request asks for different values. Update the app and try again.',
    agent_stopped: 'The agent that asked has stopped, so this secret can’t be used.',
    store_failed: 'Could not store the secret.',
    reference_unreadable: 'Could not read the secret from the secret provider.',
    record_failed: 'Saved the secret, but could not update the request.',
  },
  PeerLinkRequestError: {
    load_failed: 'Could not load the link request.',
    not_found: 'This link request no longer exists.',
    already_answered: 'This link request was already answered.',
    record_failed: 'Could not update the link request.',
  },
  AgentFeedbackRequestError: {
    load_failed: 'Could not load the feedback report.',
    not_found: 'This feedback report no longer exists.',
    already_answered: 'This feedback report was already answered.',
    feedback_off: 'Agent feedback is off, so this report was not sent.',
    record_failed: 'Could not record your answer.',
  },
};

/**
 * Words for a failed answer, from T3's failure (Effect's Cause as JSON): only a known error's known reason passes, as
 * T3's own client lets only known errors through (secretRequestFailureMessage), so that nothing of the request (the
 * value) can ever reach the screen or a log. An authorization error says so in Mozel's words.
 */
export function cardFailureWords(cause: unknown): string {
  const seen = new Set<unknown>();
  let found: string | null = null;
  const walk = (node: unknown, depth: number): void => {
    if (found !== null || depth > 8 || node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const record = node as Rec;
    const tag = str(record['_tag']);
    const known = FAILURES[tag]?.[str(record['reason'])];
    if (known) {
      found = known;
      return;
    }
    if (tag === 'EnvironmentAuthorizationError') {
      found = 'T3 Code did not let Mozel answer this: answer it in T3 Code';
      return;
    }
    for (const value of Array.isArray(node) ? node : Object.values(record)) walk(value, depth + 1);
  };
  walk(cause, 0);
  return found ?? 'Could not answer the request. Try again.';
}

// ----- a link ------------------------------------------------------------------------------------

/** T3's names for the access levels (ConnectAgentSurface's accessConfig, runtimeModeConfig). */
const ACCESS_WORDS: Record<string, string> = { 'read-only': 'Read only', 'approval-required': 'Supervised', 'auto-accept-edits': 'Auto-accept edits', auto: 'Auto', 'full-access': 'Full access' };

/** Where a link to `address` sends its pairing code: its http(s) origin, which a username or path in it can hide. */
export function linkDestination(address: string): string {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : address.trim();
  } catch {
    return address.trim();
  }
}

export function linkCard(id: string, item: Rec, answerable: boolean, at: number): Extract<AgentRequest, { kind: 'link' }> {
  const access = str(item['requestedAccess']);
  return { id, kind: 'link', entry: null, target: str(item['url']) ? linkDestination(str(item['url'])) : 'a machine', reason: str(item['reason']).trim(), access: access ? (ACCESS_WORDS[access] ?? access) : null, answerable, at };
}

// ----- a feedback report -------------------------------------------------------------------------

const KIND_WORDS: Record<string, string> = { bug: 'Bug', confusing: 'Confusing', missing_capability: 'Missing capability', wrong_docs: 'Wrong docs', other: 'Other' };

/** The report's fields in reading order, the empty ones left out (feedbackPreviewFields). */
export function feedbackFields(preview: Rec): Array<{ label: string; value: string }> {
  return [
    { label: 'Kind', value: KIND_WORDS[str(preview['kind'])] ?? str(preview['kind']) },
    { label: 'About', value: str(preview['subject']) },
    { label: 'Expected', value: str(preview['expected']) },
    { label: 'Happened', value: str(preview['actual']) },
    { label: 'Did instead', value: str(preview['workaround']) },
  ].filter((field) => field.value !== '');
}

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** Counted back to the oldest turn with text (feedbackRequest.ts' textSpan). */
function textSpan(trace: Rec, entries: Rec[]): number {
  const withText = entries.filter((entry) => typeof entry['text'] === 'string');
  const turns = typeof trace['turns'] === 'number' ? trace['turns'] : 0;
  return withText.length === 0 ? 0 : turns - Math.min(...withText.map((entry) => (typeof entry['turn'] === 'number' ? entry['turn'] : 0))) + 1;
}

/** A trace in a line and a line per entry (feedbackTraceSummary, feedbackTraceLines). */
export function feedbackOutline(value: unknown): FeedbackOutline | null {
  if (!value || typeof value !== 'object') return null;
  const trace = rec(value);
  const entries = Array.isArray(trace['entries']) ? (trace['entries'] as unknown[]).map(rec) : [];
  const turns = typeof trace['turns'] === 'number' ? trace['turns'] : 0;
  const span = textSpan(trace, entries);
  const summary = `Outline of ${turns} recent ${plural(turns, 'turn', 'turns')}, ${span === 0 ? 'no message text' : span === 1 ? 'message text of the last turn' : `message text of the last ${span} turns`}${trace['truncated'] === true ? ', shortened to fit' : ''}`;
  const lines = entries.map((entry) => {
    const what =
      entry['type'] === 'tool'
        ? [str(entry['tool']) || 'tool', str(entry['outcome']) || undefined, typeof entry['durationMs'] === 'number' ? seconds(entry['durationMs']) : undefined].filter((part) => part !== undefined).join(' · ')
        : `${entry['type'] === 'user' ? 'You' : 'Agent'} · ${typeof entry['length'] === 'number' ? entry['length'] : 0} characters`;
    return { line: `Turn ${typeof entry['turn'] === 'number' ? entry['turn'] : 0} · ${what}`, ...(typeof entry['text'] === 'string' ? { text: entry['text'] } : {}) };
  });
  return { summary, lines };
}

export function feedbackCard(id: string, item: Rec, at: number): Extract<AgentRequest, { kind: 'feedback' }> {
  const preview = rec(item['preview']);
  const conversationTrace = item['conversationTrace'];
  const span = conversationTrace && typeof conversationTrace === 'object' ? textSpan(rec(conversationTrace), Array.isArray(rec(conversationTrace)['entries']) ? (rec(conversationTrace)['entries'] as unknown[]).map(rec) : []) : 0;
  return {
    id,
    kind: 'feedback',
    entry: null,
    fields: feedbackFields(preview),
    outline: feedbackOutline(preview['trace']),
    conversation: feedbackOutline(conversationTrace),
    hint: conversationTrace ? `Adds the text of your messages and the agent’s replies in the last ${span === 1 ? 'turn' : `${span} turns`}.` : '',
    at,
  };
}
