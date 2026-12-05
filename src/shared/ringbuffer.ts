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

  get length(): number {
    return this.total;
  }

  clear(): void {
    this.chunks = [];
    this.total = 0;
  }
}
