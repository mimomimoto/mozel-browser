// Types of scripts/public-suffix.mjs, for its test.
export const LIST_URL: string;
export const MODULE: string;
export const FIXTURE: string;
export interface ParsedList {
  version: string | null;
  commit: string | null;
  icann: string[];
  private: string[];
}
export function parseList(text: string): ParsedList;
export function renderModule(text: string): string;
