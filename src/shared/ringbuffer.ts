// Scrollback for PTY sessions: whole output chunks are kept until the total length
// exceeds the limit, then the oldest chunks are dropped. Chunks are never split, so
// escape sequences stay intact when the buffer is replayed into a fresh terminal.

export class ChunkRing {
  private chunks: string[] = [];
  private total = 0;
  readonly limit: number;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit <= 0) throw new RangeError('limit must be a positive integer');
    this.limit = limit;
  }

  push(chunk: string): void {
    if (chunk.length === 0) return;
    if (chunk.length >= this.limit) {
      this.chunks = [chunk.slice(chunk.length - this.limit)];
      this.total = this.chunks[0]!.length;
      return;
    }
    this.chunks.push(chunk);
    this.total += chunk.length;
    while (this.total > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.total -= dropped.length;
    }
  }

  snapshot(): string {
    return this.chunks.join('');
  }
}

/**
 * What a terminal that holds a session's first `have` characters has not seen of a piece of output that ends at `end`.
 * A page asks for what was printed so far and hears what is printed next, and the two may overlap.
 */
export function unseen(data: string, end: number, have: number): string {
  return end <= have ? '' : data.slice(Math.max(0, data.length - (end - have)));
}
