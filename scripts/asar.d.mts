// Types of scripts/asar.mjs, for the test that packs an archive and reads it back.
export interface AsarIntegrity {
  algorithm: 'SHA256';
  hash: string;
  blockSize: number;
  blocks: string[];
}
export interface AsarFile {
  size: number;
  offset?: string;
  unpacked?: true;
  executable?: true;
  integrity: AsarIntegrity;
}
export interface AsarFolder {
  files: Record<string, AsarFile | AsarFolder>;
}
export function fileIntegrity(bytes: Uint8Array): AsarIntegrity;
export function headerBytes(headerString: string): Buffer;
export function packAsar(source: string, target: string, options?: { unpack?: (relativePath: string) => boolean }): Promise<{ headerHash: string; files: string[]; unpacked: string[] }>;
export function readAsarHeader(archive: string): Promise<{ header: AsarFolder; headerString: string; filesStart: number }>;
