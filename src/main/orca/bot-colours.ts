// Which of Orca's bots the user gave a colour of their own in Mozel. The colour itself is Orca's to keep (its
// `avatarColor`, any '#rrggbb', so Orca shows the same face); this note in the profile only tells such a bot from one
// made in Orca with one of Orca's own colours, which keeps the team hue Mozel gives it. One small file,
// `orca-bot-colours.json`: bot ids and colours, nothing else of the bot's.

import { hexColour } from '../../shared/colour.ts';
import { readJsonFile, writeJsonFileAtomic } from '../store.ts';

export class BotColours {
  private readonly file: string | null;
  private readonly chosen = new Map<string, string>();
  private loading: Promise<void> | null = null;

  /** `file` null keeps the note in memory only (the unit tests). */
  constructor(file: string | null) {
    this.file = file;
  }

  /** The note read once from the profile; every later call waits for that read. */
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

  /** The user chose a colour of their own for the bot (a hex), or one of the four, or the bot is gone (null). */
  async set(botId: string, colour: string | null): Promise<void> {
    await this.ready();
    const hex = hexColour(colour);
    if (hex === this.of(botId)) return;
    if (hex) this.chosen.set(botId, hex);
    else this.chosen.delete(botId);
    if (this.file) await writeJsonFileAtomic(this.file, { version: 1, bots: Object.fromEntries(this.chosen) });
  }
}
