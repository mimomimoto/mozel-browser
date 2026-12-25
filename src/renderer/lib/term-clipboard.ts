// Clipboard requests from a terminal program through OSC 52 (`ESC ] 52 ; Pc ; Pd BEL`), sent by tmux at the end of a
// mouse selection, and by editors and agents' copy commands. Only writes are taken: a read (`?`) is never answered,
// so no program learns what the user copied elsewhere.

/** The most base64 characters one write may carry (about 1.5 MB of text). */
export const CLIPBOARD_WRITE_MAX = 2_000_000;

/**
 * The text an OSC 52 payload (what follows `52;`) asks to put on the clipboard, or null for a read, an empty or
 * malformed payload, or one over the limit.
 */
export function clipboardWrite(data: string): string | null {
  const split = data.indexOf(';');
  if (split === -1) return null;
  const targets = data.slice(0, split);
  const payload = data.slice(split + 1);
  if (!/^[cpqs0-7]*$/.test(targets)) return null;
  if (payload === '' || payload === '?' || payload.length > CLIPBOARD_WRITE_MAX) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return null;
  let binary: string;
  try {
    binary = atob(payload);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const text = new TextDecoder('utf-8').decode(bytes);
  return text === '' ? null : text;
}
