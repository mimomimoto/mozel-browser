// Local store of payment cards, beside the password store and kept the same way: userData/cards.json,
// 0600 in the profile folder (0700), nothing synced or sent. The number and the name on the card are
// sealed together with Electron's safeStorage (its key lives in the macOS Keychain); what the list
// shows (the network, the last four digits, the expiry, the user's own nickname) stays readable so
// that it can be drawn without unlocking anything. The security code (CVC) is never kept: no field
// for it exists here, and the page script never reads one. docs/SECURITY.md "### Autofill".

import { randomUUID } from 'node:crypto';
import { cardBrand, cardDigits, type CardBrand } from '../shared/autofill.ts';
import type { CardEntry } from '../shared/ipc.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

/** What seals and opens the secret part. In the app: safeStorage; in a unit test: a stand-in. */
export interface Sealer {
  /** Opens the Keychain if needed: true when strings can be sealed. */
  available: () => boolean;
  seal: (plain: string) => string;
  open: (sealed: string) => string;
}

interface StoredCard {
  id: string;
  brand: CardBrand;
  last4: string;
  expMonth: number;
  expYear: number;
  nickname: string;
  updatedAt: number;
  /** `Sealer.seal` of `{"number": …, "name": …}`. */
  secret: string;
}

export interface CardInput {
  number: string;
  name: string;
  expMonth: number;
  expYear: number;
  nickname?: string;
}

const BRANDS: readonly CardBrand[] = ['Visa', 'Mastercard', 'American Express', 'Discover', 'JCB', 'Diners Club', 'UnionPay', 'Card'];
const NICKNAME_MAX = 40;

export class CardStore {
  private cards: StoredCard[] = [];
  private readonly file: string;
  private readonly sealer: Sealer;
  private readonly onChanged: () => void;
  private probed: boolean | null = null;

  constructor(options: { file: string; sealer: Sealer; onChanged: () => void }) {
    this.file = options.file;
    this.sealer = options.sealer;
    this.onChanged = options.onChanged;
  }

  async load(): Promise<void> {
    const raw = (await readJsonFile(this.file)) as { cards?: unknown } | null;
    if (!Array.isArray(raw?.cards)) return;
    this.cards = raw.cards.flatMap((item): StoredCard[] => {
      const c = item as Partial<StoredCard> | null;
      if (typeof c !== 'object' || c === null || typeof c.id !== 'string' || typeof c.secret !== 'string' || typeof c.last4 !== 'string' || !/^\d{4}$/.test(c.last4)) return [];
      return [
        {
          id: c.id,
          brand: BRANDS.includes(c.brand as CardBrand) ? (c.brand as CardBrand) : 'Card',
          last4: c.last4,
          expMonth: Number.isInteger(c.expMonth) && (c.expMonth as number) >= 0 && (c.expMonth as number) <= 12 ? (c.expMonth as number) : 0,
          expYear: Number.isInteger(c.expYear) && (c.expYear as number) >= 0 && (c.expYear as number) <= 2099 ? (c.expYear as number) : 0,
          nickname: typeof c.nickname === 'string' ? c.nickname.slice(0, NICKNAME_MAX) : '',
          updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : 0,
          secret: c.secret,
        },
      ];
    });
  }

  /** Assumed true until the first real use: asking at startup would open the Keychain before the user did anything with cards. */
  available(): boolean {
    return this.probed ?? true;
  }

  private probe(): void {
    this.probed = this.sealer.available();
    if (!this.probed) throw new Error('Encryption is not available (Keychain access was denied)');
  }

  list(): CardEntry[] {
    return this.cards
      .map(({ id, brand, last4, expMonth, expYear, nickname, updatedAt }) => ({ id, brand, last4, expMonth, expYear, nickname, updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  count(): number {
    return this.cards.length;
  }

  /** The number and the name, opened. Only for a fill the user picked and proved, a "Show" they proved, or a comparison in main. */
  reveal(id: string): { number: string; name: string } | null {
    const card = this.cards.find((c) => c.id === id);
    if (!card) return null;
    this.probe();
    const opened = JSON.parse(this.sealer.open(card.secret)) as { number?: unknown; name?: unknown };
    return { number: typeof opened.number === 'string' ? opened.number : '', name: typeof opened.name === 'string' ? opened.name : '' };
  }

  /** Every card opened, for telling a card seen in a form from those kept. Stays in the main process. */
  opened(): Array<{ id: string; number: string; name: string; expMonth: number; expYear: number }> {
    if (this.cards.length === 0) return [];
    return this.cards.map((card) => ({ id: card.id, ...(this.reveal(card.id) ?? { number: '', name: '' }), expMonth: card.expMonth, expYear: card.expYear }));
  }

  /** Saves a card, or updates the one with `id`. The number must be one (Luhn); a security code has no place here. */
  async save(input: CardInput, id?: string): Promise<CardEntry> {
    const number = cardDigits(input.number);
    if (!number) throw new Error('That is not a card number');
    const month = Number.isInteger(input.expMonth) && input.expMonth >= 1 && input.expMonth <= 12 ? input.expMonth : 0;
    const year = month > 0 && Number.isInteger(input.expYear) && input.expYear >= 2000 && input.expYear <= 2099 ? input.expYear : 0;
    this.probe();
    const existing = id ? this.cards.find((c) => c.id === id) : undefined;
    const card: StoredCard = {
      id: existing?.id ?? randomUUID(),
      brand: cardBrand(number),
      last4: number.slice(-4),
      expMonth: month,
      expYear: year,
      nickname: (input.nickname ?? existing?.nickname ?? '').trim().slice(0, NICKNAME_MAX),
      updatedAt: Date.now(),
      secret: this.sealer.seal(JSON.stringify({ number, name: input.name.trim().slice(0, 80) })),
    };
    this.cards = existing ? this.cards.map((c) => (c.id === card.id ? card : c)) : [...this.cards, card];
    await this.persist();
    this.onChanged();
    return { id: card.id, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear, nickname: card.nickname, updatedAt: card.updatedAt };
  }

  async remove(id: string): Promise<void> {
    this.cards = this.cards.filter((c) => c.id !== id);
    await this.persist();
    this.onChanged();
  }

  private persist(): Promise<void> {
    return writeJsonFileAtomic(this.file, { version: 1, cards: this.cards });
  }
}
