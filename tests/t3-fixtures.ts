// The recorded traffic of T3 Code's server (tests/fixtures/t3/, from real runs of T3 Code 0.1.11 on Claude Haiku), read
// back as the frames each side sent, for the tests of the link and of the thread's translation.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface RecordedFrame {
  dir: 'in' | 'out';
  at: number;
  frame: Record<string, unknown>;
}

const here = path.join(import.meta.dirname, 'fixtures', 't3');

export function recorded(name: string): RecordedFrame[] {
  return readFileSync(path.join(here, `frames-${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line) as { dir: 'in' | 'out'; at?: number; ms?: number; data: string };
      return { dir: row.dir, at: row.at ?? row.ms ?? 0, frame: JSON.parse(row.data) as Record<string, unknown> };
    });
}

/** The values a stream of one method carried, in their order (its request's id found among the client's frames). */
export function streamOf(name: string, method: string): unknown[] {
  const frames = recorded(name);
  const request = frames.find((one) => one.dir === 'out' && one.frame['_tag'] === 'Request' && one.frame['tag'] === method);
  if (!request) return [];
  const id = request.frame['id'];
  return frames.filter((one) => one.dir === 'in' && one.frame['_tag'] === 'Chunk' && one.frame['requestId'] === id).flatMap((one) => one.frame['values'] as unknown[]);
}

