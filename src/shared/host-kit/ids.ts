// Names for a host's ids in Mozel (docs/decisions/0016-host-kit.md, the host kit): every host's, whatever its wire.
// Moved here from shared/t3-wire.ts (step 0); T3's file re-exports them until T3's own turn (step T7).

const HOST_OWN_ID = /^[A-Za-z0-9-]{1,60}$/;

/** A host's own ids may be used as they are only where they fit Mozel's (letters, digits, `-`, at most 60). */
export const fitsMozelId = (id: string): boolean => HOST_OWN_ID.test(id);

/**
 * A short, fixed name for one of a host's long ids (a run's, a request's, an item's: they hold colons and run to hundreds
 * of characters), for the places where Mozel's ids are checked (`[A-Za-z0-9_-]`, 64 at most). The same id always gives
 * the same name, so a thread read again after a reconnect keeps its entries' names. Two 32-bit FNV-1a hashes in
 * different seeds, 16 hex characters: within one thread a clash is not to be expected.
 */
export function shortId(prefix: string, id: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < id.length; i += 1) {
    const c = id.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2) >>> 0;
  }
  return `${prefix}${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}
