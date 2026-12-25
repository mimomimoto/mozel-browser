// A code host's own program (gh, glab, az, tea), installed and signed in by the user, run to its end in a task's
// folder: arguments as a list (no shell), in the environment the caller gives. What it prints is data for the caller.

import { execFile, spawn } from 'node:child_process';

export interface ProgramRun {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd: string;
  env: Record<string, string>;
}

const OUTPUT_MAX = 4_000_000;
const ERRORS_MAX = 200_000;

/** A run without input. One that takes longer, or prints more than OUTPUT_MAX, is ended and counts as failed. */
export function runProgram(program: string, args: string[], { cwd, env }: RunOptions, timeoutMs: number): Promise<ProgramRun> {
  return new Promise((resolve) => {
    execFile(program, args, { cwd, env, encoding: 'utf8', maxBuffer: OUTPUT_MAX, timeout: timeoutMs }, (error, stdout, stderr) => {
      const exit = error ? (error as { code?: unknown }).code : 0;
      resolve({ code: typeof exit === 'number' ? exit : error ? 1 : 0, stdout, stderr });
    });
  });
}

export type RunWithInput = (program: string, args: string[], options: RunOptions & { input: string | null }) => Promise<ProgramRun>;

/**
 * Runs that are given their input at once. One that takes longer is ended; what is printed past the limits is dropped;
 * why one could not start is in its `stderr`.
 */
export const runWithInput =
  (timeoutMs: number): RunWithInput =>
  (program, args, { cwd, env, input }) =>
    new Promise((resolve) => {
      const child = spawn(program, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < OUTPUT_MAX) stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < ERRORS_MAX) stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ code: 1, stdout, stderr: error.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, stdout, stderr });
      });
      child.stdin.end(input ?? '');
    });

/** The last line a program said, on its error output if it said anything there. */
export function lastLine(run: ProgramRun, otherwise: string): string {
  const line = (run.stderr.trim() || run.stdout.trim()).split('\n').filter(Boolean).at(-1) ?? '';
  return line.slice(0, 400) || otherwise;
}
