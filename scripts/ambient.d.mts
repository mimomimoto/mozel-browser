// Types of scripts/ambient.mjs, for tests/ambient.test.ts.
interface AmbientPicture {
  width: number;
  height: number;
  delayMs: number;
  frames: number[][];
  still: number[];
}
export const AMBIENT: Record<string, AmbientPicture>;
export const AMBIENT_FILE: string;
export function twinkleLevel(cell: number, f: number): number;
export function png(width: number, height: number, frames: readonly number[][], delayMs?: number): Buffer;
export function ambientCss(): string;
