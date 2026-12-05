// Types of scripts/release.mjs, for tests/release.test.ts (the script with every door replaced).
import type { Feed, UploadStep } from './release-lib.mjs';

export class ReleaseError extends Error {}

export interface ReleaseOptions {
  /** 'alpha', 'stable' or 'rollback'; anything else is refused with a message. */
  command: string;
  /** For a rollback: 'alpha' or 'stable'. */
  channel?: string | undefined;
  dryRun?: boolean;
  notarize?: boolean;
  yes?: boolean;
  version?: string | undefined;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ReleaseDeps {
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  run: (cmd: string, args: string[], options?: { input?: string; env?: Record<string, string | undefined>; cwd?: string; inherit?: boolean }) => Promise<RunResult>;
  fileSize: (file: string) => Promise<number>;
  readFile: (file: string, encoding?: string | null) => Promise<string | Buffer>;
  writeFile: (file: string, text: string) => Promise<void>;
  tmpDir: () => Promise<string>;
  now: () => Date;
  ask: (question: string) => Promise<boolean>;
}

export interface ReleaseResult {
  version?: string;
  steps?: UploadStep[];
  remove?: string[];
  feed?: Feed;
  from?: string | null;
  to?: string;
  dryRun: boolean;
}

export function release(opts: ReleaseOptions, deps: ReleaseDeps): Promise<ReleaseResult>;
export function parseIdentities(text: string): string[];
export function realDeps(env: Record<string, string | undefined>): ReleaseDeps;
export function loadDotEnv(file: string, env: Record<string, string | undefined>): Promise<Record<string, string | undefined>>;
export function parseArgs(argv: string[]): { command: string; channel: string | undefined; dryRun: boolean; notarize: boolean; yes: boolean; version: string | undefined };
