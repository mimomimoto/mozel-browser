// Saves a part of a conversation as a user file (docs/SECURITY.md "Saving from a conversation"). The page names what to
// save, never where: the system's save dialog in main chooses the path, and the bytes are found or checked here. A toast
// then offers Show in Finder by an id kept here. Mozel never opens a saved file.

import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SaveDialogOptions, SaveDialogReturnValue } from 'electron';
import type { AgentThread } from '../shared/agent.ts';
import { codeFile, decodeDataPicture, patchFileName, pictureFileName, PICTURE_EXT, safeFileName, SAVE_TEXT_MAX, sniffPicture, tableCsv, tableSize, WEB_PICTURE_MAX, type SavedPictureType } from '../shared/chat-save.ts';
import type { ChatSaveWhat } from '../shared/ipc.ts';

/** How many saved files a toast can still reveal in Finder; older ones are forgotten. */
const KEPT = 50;
/** A diagram's PNG is drawn at twice its size, for Retina screens. */
const PNG_SCALE = 2;

export interface ChatSaveDeps {
  /** The conversation by id (Mozel's own or a host's); undefined when unknown. */
  thread: (threadId: string) => AgentThread | undefined;
  /** A picture the user sent with a message (`agent:image`): its type and base64 bytes, or null. */
  attachment: (threadId: string, name: string) => Promise<{ mediaType: string; data: string } | null>;
  /** A local picture an answer names, read by the rules of `agent:picture`: a data address, or null. */
  picture: (threadId: string, file: string) => Promise<string | null>;
  /** A picture on the web, fetched again by main: https at every hop, no cookies, at most `max` bytes. */
  fetchWeb: (url: string, max: number) => Promise<Buffer>;
  /** Draws a diagram's source as SVG (main/diagrams.ts), and an SVG as a PNG data address. */
  drawSvg: (code: string, vars: Record<string, string>, dark: boolean) => Promise<{ svg: string | null; error: string | null }>;
  drawPng: (svg: string, scale: number, ground: string) => Promise<string | null>;
  saveDialog: (options: SaveDialogOptions) => Promise<SaveDialogReturnValue>;
  /** The folder the first dialog opens in (the user's Downloads). */
  defaultDir: () => string;
  /** Marks a file as coming from the web (`markFromWeb` in main/downloads.ts). */
  markFromWeb: (file: string) => void;
  reveal: (file: string) => void;
}

interface Prepared {
  name: string;
  filters: Array<{ name: string; extensions: string[] }>;
  bytes: Buffer | string;
  fromWeb?: boolean;
}

export class ChatSaver {
  private readonly deps: ChatSaveDeps;
  private readonly saved = new Map<string, string>();
  private lastDir: string | null = null;

  constructor(deps: ChatSaveDeps) {
    this.deps = deps;
  }

  /** Finds or checks what `what` names, then shows the dialog, then writes the file. Null when the user cancelled. */
  async save(threadId: string, what: ChatSaveWhat): Promise<{ id: string; name: string } | null> {
    const thread = this.deps.thread(threadId);
    if (!thread) throw new Error('This conversation is not open');
    // Everything is checked before the dialog, so the user is never asked to save something that cannot be saved.
    const prepared = await this.prepare(threadId, thread, what);
    const chosen = await this.deps.saveDialog({
      title: 'Save',
      defaultPath: path.join(this.lastDir ?? this.deps.defaultDir(), prepared.name),
      filters: [...prepared.filters, { name: 'All Files', extensions: ['*'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (chosen.canceled || !chosen.filePath) return null;
    const file = chosen.filePath;
    if (!path.isAbsolute(file)) throw new Error('That is not a place a file can be saved');
    // Read and write for the user, executable by nobody: a saved shell block is a file to read, never a program.
    await writeFile(file, prepared.bytes, typeof prepared.bytes === 'string' ? { encoding: 'utf8', mode: 0o644 } : { mode: 0o644 });
    if (prepared.fromWeb) this.deps.markFromWeb(file);
    this.lastDir = path.dirname(file);
    const id = randomUUID();
    this.saved.set(id, file);
    if (this.saved.size > KEPT) this.saved.delete(this.saved.keys().next().value ?? '');
    return { id, name: path.basename(file) };
  }

  /** Reveals a saved file in its folder; an unknown id does nothing. */
  reveal(id: string): void {
    const file = this.saved.get(id);
    if (file) this.deps.reveal(file);
  }

  private async prepare(threadId: string, thread: AgentThread, what: ChatSaveWhat): Promise<Prepared> {
    const picture = (type: SavedPictureType, bytes: Buffer, hint: string, fromWeb = false): Prepared => ({
      name: pictureFileName(hint, type),
      filters: [{ name: `${PICTURE_EXT[type].toUpperCase()} Image`, extensions: [PICTURE_EXT[type], ...(type === 'image/jpeg' ? ['jpeg'] : [])] }],
      bytes,
      fromWeb,
    });
    switch (what.kind) {
      case 'attachment': {
        const image = await this.deps.attachment(threadId, what.name);
        const decoded = image ? decodeDataPicture(`data:${image.mediaType};base64,${image.data}`, WEB_PICTURE_MAX) : null;
        if (!decoded) throw new Error('That picture could not be read');
        return picture(decoded.type, decoded.bytes, what.name);
      }
      case 'picture': {
        const data = await this.deps.picture(threadId, what.path);
        const decoded = data ? decodeDataPicture(data, WEB_PICTURE_MAX) : null;
        if (!decoded) throw new Error('That picture could not be read');
        return picture(decoded.type, decoded.bytes, what.path);
      }
      case 'web-picture': {
        const bytes = await this.deps.fetchWeb(what.url, WEB_PICTURE_MAX);
        // Only a picture is saved from the web: anything else named like a picture is refused.
        const type = sniffPicture(bytes);
        if (!type) throw new Error('What that address sends is not a picture: it was not saved');
        return picture(type, bytes, what.url, true);
      }
      case 'code': {
        const file = codeFile(what.lang);
        return { name: file.name, filters: [file.filter], bytes: what.text.endsWith('\n') ? what.text : `${what.text}\n` };
      }
      case 'diagram': {
        const drawn = await this.deps.drawSvg(what.code, what.vars, what.dark);
        if (!drawn.svg) throw new Error(`The diagram could not be drawn${drawn.error ? `: ${drawn.error}` : ''}`);
        if (what.format === 'svg') return { name: 'Diagram.svg', filters: [{ name: 'SVG Image', extensions: ['svg'] }], bytes: drawn.svg };
        const png = await this.deps.drawPng(drawn.svg, PNG_SCALE, what.vars.background ?? '');
        const decoded = png ? decodeDataPicture(png, Number.MAX_SAFE_INTEGER) : null;
        if (!decoded || decoded.type !== 'image/png') throw new Error('The diagram could not be made a picture');
        return { name: 'Diagram.png', filters: [{ name: 'PNG Image', extensions: ['png'] }], bytes: decoded.bytes };
      }
      case 'entry': {
        // Read from the conversation itself: the page names the call, not its text.
        const entry = thread.entries.find((one) => one.kind === 'tool' && one.id === what.entryId);
        if (!entry || entry.kind !== 'tool') throw new Error('That call is no longer in the conversation');
        if (what.part === 'diff') {
          if (entry.diff.trim() === '') throw new Error('That call changed nothing');
          return { name: patchFileName(entry.path ?? ''), filters: [{ name: 'Patch', extensions: ['patch', 'diff'] }], bytes: entry.diff.endsWith('\n') ? entry.diff : `${entry.diff}\n` };
        }
        if (entry.tool !== 'plan' || entry.detail.trim() === '') throw new Error('That call holds no plan');
        return { name: 'Plan.md', filters: [{ name: 'Markdown', extensions: ['md'] }], bytes: `${entry.detail.trimEnd()}\n` };
      }
      case 'table': {
        if (what.rows.length === 0 || tableSize(what.rows) > SAVE_TEXT_MAX) throw new Error('That table is too large to save');
        return { name: safeFileName(`${thread.title} table.csv`, 'Table.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }], bytes: tableCsv(what.rows) };
      }
    }
  }
}
