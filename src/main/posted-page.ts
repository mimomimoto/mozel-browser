// Whether the page a tab shows was requested by a posted form, so that loading it again would send the form again.
// Electron's events do not say how a page was asked for (`did-navigate` and `did-fail-load` name an address, no method).
// Chromium's own record of the page does (`NavigationEntry.pageState`): a posted form's body is kept there with its type.
//
// The record is a mojo struct (third_party/blink/public/mojom/page_state/page_state.mojom) behind three numbers: the
// size of the rest, the format's version, the size of the struct. Read here is one thing of it, the body of the page
// itself; the frames in it have records of their own further in, and a form sent into a frame is none of the page's.
// Measured with Electron 45.8.2 (version 33; tests/fixtures/page-states.json are records it wrote). A record that does not
// read like that, from a later Chromium, is only searched for the type of a form: that may take a frame's form for the
// page's, and then a question is asked too many.

const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'].map((type) => Buffer.from(type, 'utf16le'));

/** Where the parts lie, counted from the start of their struct: a struct begins with its size and version, 8 bytes. */
const PAGE = 12;
const TOP_FRAME = 16;
const FRAME_ADDRESS = 8;
const FRAME_BODY = 80;
const BODY_TYPE = 8;
const BODY_DATA = 16;

/** Follows the pointer at `at`: it says how far on from itself its thing lies; 0 is nothing. Null where it leads out of the record. */
function follow(record: Buffer, at: number): number | null {
  if (at < 0 || at + 8 > record.length || record.readUInt32LE(at + 4) !== 0) return null;
  const on = record.readUInt32LE(at);
  return on === 0 ? 0 : at + on + 8 <= record.length ? at + on : null;
}

/** The text a pointer leads to (UTF-16, behind a struct and an array of their own). */
function textAt(record: Buffer, at: number): string | null {
  const text = follow(record, at);
  const letters = text ? follow(record, text + 8) : null;
  if (!letters) return null;
  const length = record.readUInt32LE(letters + 4) * 2;
  return letters + 8 + length <= record.length ? record.toString('utf16le', letters + 8, letters + 8 + length) : null;
}

/** Whether the page itself has a body; null when the record does not read as expected. */
function bodyOfPage(record: Buffer): boolean | null {
  if (record.length < PAGE + 24 || record.readUInt32LE(0) !== record.length - 4) return null;
  const frame = follow(record, PAGE + TOP_FRAME);
  if (!frame || record.readUInt32LE(frame) < FRAME_BODY + 8 || !/^[a-z][a-z0-9+.-]*:/i.test(textAt(record, frame + FRAME_ADDRESS) ?? '')) return null;
  const body = follow(record, frame + FRAME_BODY);
  if (!body || record.readUInt32LE(body) < BODY_DATA + 8) return null;
  const [type, data] = [follow(record, body + BODY_TYPE), follow(record, body + BODY_DATA)];
  return type === null || data === null ? null : type !== 0 || data !== 0;
}

/** `pageState` as Electron gives it: Base64 of the record. */
export function requestedByForm(pageState: string | undefined): boolean {
  if (!pageState) return false;
  const record = Buffer.from(pageState, 'base64');
  return bodyOfPage(record) ?? FORM_TYPES.some((type) => record.includes(type));
}
