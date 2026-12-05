// Readers of a host's JSON values (docs/decisions/0016-host-kit.md, the host kit): what is not of the shape asked reads as
// nothing, never throws. Every host's wire reader uses the same ones. Pure.

export type Rec = Record<string, unknown>;
export const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
export const list = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);
export const str = (value: unknown): string => (typeof value === 'string' ? value : '');
export const strOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
export const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
/** An ISO time as epoch ms; null where it is none. */
export const ms = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

/** A value in words for a tool's detail or output: a string as it is, else JSON (20,000 characters at most). */
export function jsonWords(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2).slice(0, 20_000);
  } catch {
    return '';
  }
}

/** The tools that ask the user a question (Claude's, Codex's), in every host's wire. */
export const QUESTION_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'ask_user_question', 'request_user_input']);
