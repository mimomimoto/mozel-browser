// Types of scripts/test-tmp.mjs, for tests/test-tmp.test.ts.
export const RUN_NAME: RegExp;
export const OWNER: string;
export const RUN_VAR: string;
export function processesIn(dir: string): number[];
export function removeRunTmp(dir: string): void;
export function sweepRunTmps(base?: string): string[];
export function openRunTmp(options?: { base?: string; env?: Record<string, string | undefined>; pid?: number }): string | null;
