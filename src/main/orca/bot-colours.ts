// Which Orca bots the user gave their own colour in Mozel. Orca stores the colour (`avatarColor`, any '#rrggbb', so Orca
// shows the same face); this profile file only tells such a bot apart from one made in Orca with an Orca colour, which
// keeps the team hue Mozel gives it. `orca-bot-colours.json` holds bot ids and colours, nothing else.

import { hexColour } from '../../shared/colour.ts';
import { readJsonFile, writeJsonFileAtomic } from '../store.ts';

export class BotColours {
  private readonly file: string | null;
  private readonly chosen = new Map<string, string>();
  private loading: Promise<void> | null = null;

  /** `file` null keeps the record in memory only (unit tests). */
  constructor(file: string | null) {
    this.file = file;
  }

  /** Reads the file once; every later call waits for that read. */
  ready(): Promise<void> {
    this.loading ??= (async () => {
      if (!this.file) return;
      const raw = await readJsonFile(this.file);
      const ids = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['bots'] : null;
      if (!ids || typeof ids !== 'object' || Array.isArray(ids)) return;
      for (const [id, colour] of Object.entries(ids as Record<string, unknown>).slice(0, 500)) {
        const hex = hexColour(colour);
        if (hex && id.length > 0 && id.length <= 200) this.chosen.set(id, hex);
      }
    })();
    return this.loading;
  }

  /** The colour the user chose for this bot in Mozel, if any. */
  of(botId: string): string | null {
    return this.chosen.get(botId) ?? null;
  }

  /** Records the user's own colour for the bot (a hex), or clears it (one of the four, or the bot is gone: null). */
  async set(botId: string, colour: string | null): Promise<void> {
    await this.ready();
    const hex = hexColour(colour);
    if (hex === this.of(botId)) return;
    if (hex) this.chosen.set(botId, hex);
    else this.chosen.delete(botId);
    if (this.file) await writeJsonFileAtomic(this.file, { version: 1, bots: Object.fromEntries(this.chosen) });
  }
}
