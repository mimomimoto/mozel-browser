// Stock prices on the dashboard. A `quotes` source names up to eight symbols; their prices come only from the AI the
// user chose for dashboard widgets, through its host (main/mozel-ai.ts): it looks them up with its own tools. Mozel
// itself asks no quote service. Each read is one run, so its floor is fifteen minutes.
//
// What the AI answers is read strictly here (numbers as numbers, symbols that were asked, at most the rows asked for,
// dated closes within their caps), and becomes a `series`: a row per symbol with its history (daily closes for up to a
// year, monthly closes for five years and more, kept between reads), drawn for the period the widget shows (1W 1M 3M 1Y
// 5Y Max): the change from the period's first close to the last price, and the line of the period. Pure: no I/O.

import type { SeriesData } from './widgets.ts';

/** The most symbols one widget shows. */
export const QUOTES_MAX = 8;
/** How many daily closes a symbol keeps (a year and some weeks; a currency or a coin trades every day). */
export const DAILY_MAX = 400;
/** How many monthly closes a symbol keeps (forty years). */
export const MONTHLY_MAX = 480;
/** How often prices may be asked for: a run of the AI every fifteen minutes at most, a day at the slowest. */
export const QUOTES_FLOOR = 900_000;
export const QUOTES_FLOOR_SAYS = '15 minutes';

/** A symbol as a person writes it: letters and digits, a market after a dot (7203.JP), an index's caret (^SPX), a pair's "=" (EURUSD=X). */
const SYMBOL = /^\^?[A-Z0-9][A-Z0-9.=-]{0,14}$/;

/** A symbol made plain (upper case, no spaces), or null when it is not one. */
export function cleanSymbol(raw: string): string | null {
  const one = raw.trim().toUpperCase();
  return SYMBOL.test(one) && !one.includes('..') ? one : null;
}

/** Symbols from what the user typed (commas, spaces or lines between): the good ones once each, in order, and the rest. */
export function symbolsFrom(text: string): { symbols: string[]; skipped: string[] } {
  const symbols: string[] = [];
  const skipped: string[] = [];
  for (const word of text.split(/[\s,;、]+/)) {
    if (word === '') continue;
    const one = cleanSymbol(word);
    if (one && !symbols.includes(one) && symbols.length < QUOTES_MAX) symbols.push(one);
    else if (!one || symbols.length >= QUOTES_MAX) skipped.push(word);
  }
  return { symbols, skipped };
}

// ----- periods ------------------------------------------------------------------------------------------------------------

/** The periods a ticker shows: a week to a year from daily closes, five years and all from monthly ones. */
export type QuotePeriod = '1W' | '1M' | '3M' | '1Y' | '5Y' | 'MAX';
export const QUOTE_PERIODS: readonly QuotePeriod[] = ['1W', '1M', '3M', '1Y', '5Y', 'MAX'];
export const DEFAULT_PERIOD: QuotePeriod = '3M';
/** A period as its chip says it. */
export const PERIOD_SAYS: Readonly<Record<QuotePeriod, string>> = { '1W': '1W', '1M': '1M', '3M': '3M', '1Y': '1Y', '5Y': '5Y', MAX: 'Max' };
/** A period in words, after a change: "+4.00% over three months". */
export const PERIOD_WORDS: Readonly<Record<QuotePeriod, string>> = { '1W': 'over a week', '1M': 'over a month', '3M': 'over three months', '1Y': 'over a year', '5Y': 'over five years', MAX: 'over all the years read' };

/** Whether a period is drawn from daily closes (else from monthly ones). */
export const isDaily = (period: QuotePeriod): boolean => period !== '5Y' && period !== 'MAX';

const DAY = 86_400_000;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);
/** A daily history whose last close is older than this has a gap (Mozel was closed): it is asked again. */
const DAILY_GAP_DAYS = 6;
/** A monthly history whose last month is older than this has a gap. */
const MONTHLY_GAP_DAYS = 45;
const byDate = (a: [string, number], b: [string, number]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/** Where a period begins: a day (YYYY-MM-DD) for the daily periods, a month (YYYY-MM) for five years, null for all. */
export function startOf(period: QuotePeriod, now: number): string | null {
  const at = new Date(now);
  switch (period) {
    case '1W':
      return dayOf(now - 7 * DAY);
    case '1M':
      at.setUTCMonth(at.getUTCMonth() - 1);
      return dayOf(at.getTime());
    case '3M':
      at.setUTCMonth(at.getUTCMonth() - 3);
      return dayOf(at.getTime());
    case '1Y':
      at.setUTCFullYear(at.getUTCFullYear() - 1);
      return dayOf(at.getTime());
    case '5Y':
      at.setUTCFullYear(at.getUTCFullYear() - 5);
      return monthOf(at.getTime());
    case 'MAX':
      return null;
  }
}

/** What history is asked for, for a period: daily closes from a day, or monthly closes from a month or from the start. */
export type HistoryNeed = { kind: 'daily'; from: string } | { kind: 'monthly'; from: string };
export function needOf(period: QuotePeriod, now: number): HistoryNeed {
  return isDaily(period) ? { kind: 'daily', from: startOf(period, now)! } : { kind: 'monthly', from: period === 'MAX' ? 'max' : startOf(period, now)! };
}

/**
 * A symbol's history, kept between reads (in the read's memo) and carried in its row: dated closes, oldest first, and from
 * where each list was asked of the AI (null: never asked; a monthly `max`: as far back as its source goes). Each read's
 * price is the close of its day and of its month until a later one comes, so the history grows by itself.
 */
export interface QuoteHistory {
  daily: Array<[string, number]>;
  monthly: Array<[string, number]>;
  dailyFrom: string | null;
  monthlyFrom: string | null;
}
export type Histories = Record<string, QuoteHistory>;
const emptyHistory = (): QuoteHistory => ({ daily: [], monthly: [], dailyFrom: null, monthlyFrom: null });

// ----- the AI's answer ----------------------------------------------------------------------------------------------------

/** One symbol's last price, as the AI said it, with the closes it gave. */
export interface Quote {
  symbol: string;
  price: number | null;
  /** The previous close the AI said (not drawn: a ticker's change is its period's). */
  base: number | null;
  baseSays: 'previous close';
  /** When the price is from (ISO), as the source said it; null when it did not. */
  time: string | null;
  currency?: string;
  daily?: Array<[string, number]>;
  monthly?: Array<[string, number]>;
}

const plausible = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e9;
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** A real day (2026-02-30 is not one), from 1900 on. */
const realDay = (text: string): boolean => DAY_RE.test(text) && Number(text.slice(0, 4)) >= 1900 && dayOf(Date.parse(`${text}T00:00:00Z`)) === text;
const realMonth = (text: string): boolean => MONTH_RE.test(text) && Number(text.slice(0, 4)) >= 1900;

/**
 * Dated closes read strictly: `[date, close]` pairs whose date is a real day (or month) not after today and whose close is
 * a number above 0; anything else is left out. Sorted oldest first, one a date (the later one said wins), the most recent
 * up to the cap kept. More than twice the cap is refused whole: that is not an answer to what was asked.
 */
export function datedCloses(raw: unknown, kind: 'daily' | 'monthly', now: number, what: string): Array<[string, number]> {
  if (!Array.isArray(raw)) return [];
  const max = kind === 'daily' ? DAILY_MAX : MONTHLY_MAX;
  if (raw.length > max * 2) throw new Error(`The answer has more ${kind} closes of ${what} than were asked for`);
  const last = kind === 'daily' ? dayOf(now + DAY) : monthOf(now);
  const real = kind === 'daily' ? realDay : realMonth;
  const by = new Map<string, number>();
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [date, close] = pair as [unknown, unknown];
    if (typeof date !== 'string' || !real(date) || date > last || !plausible(close)) continue;
    by.set(date, close);
  }
  return [...by].sort(byDate).slice(-max);
}

/** The shape the AI is asked to answer in. */
export const QUOTES_SHAPE = {
  quotes: [
    {
      symbol: 'string, as asked',
      price: 'number, the last price, or null if you could not find it',
      previousClose: 'number or null',
      currency: 'string, three letters (USD)',
      time: 'string, ISO 8601, when the price is from',
      daily: [['YYYY-MM-DD', 'number: that day’s close'], '… oldest first; only when daily closes are asked for'],
      monthly: [['YYYY-MM', 'number: that month’s last close'], '… oldest first; only when monthly closes are asked for'],
    },
  ],
};

/** What the AI is asked: the symbols, to be looked up with its own tools, the history the period needs, and nothing else done. */
export function quotesPrompt(symbols: readonly string[], need: HistoryNeed | null = null): string {
  const history =
    need === null
      ? 'No history is needed this time: leave out "daily" and "monthly".'
      : need.kind === 'daily'
        ? `Also each symbol's daily closes from ${need.from} to today, oldest first, as ["YYYY-MM-DD", close] pairs in "daily" (at most ${DAILY_MAX}). Leave out "monthly".`
        : `Also each symbol's monthly closes (the last close of each month) ${need.from === 'max' ? `as far back as your source goes (at most ${MONTHLY_MAX / 12} years)` : `from ${need.from} to this month`}, oldest first, as ["YYYY-MM", close] pairs in "monthly". Leave out "daily".`;
  return [
    'Look up the latest stock (or index, or currency) prices for these symbols, with the web tools you have:',
    symbols.join(', '),
    '',
    'For each symbol: its last price, the previous close, its currency and when the price is from.',
    history,
    'Use only what a source you read says; never estimate or fill in a missing day. A symbol you cannot find has a null price.',
  ].join('\n');
}

/**
 * The AI's answer read strictly: `quotes`, each for a symbol that was asked (once), a price and a previous close that are
 * numbers above 0 or null, a currency of three letters, a time that parses, dated closes as `datedCloses` reads them.
 * Anything else in a row is not kept; a row for a symbol not asked is refused; a symbol it left out has no price.
 */
export function parseAiQuotes(answer: unknown, asked: readonly string[], now: number = Date.now()): Quote[] {
  const record = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : null;
  const rows = record?.['quotes'];
  if (!Array.isArray(rows)) throw new Error('The answer has no quotes');
  if (rows.length > asked.length * 2) throw new Error('The answer has more quotes than were asked for');
  const quotes = new Map<string, Quote>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('A quote in the answer is not a record');
    const r = row as Record<string, unknown>;
    const symbol = typeof r['symbol'] === 'string' ? cleanSymbol(r['symbol']) : null;
    if (!symbol || !asked.includes(symbol)) throw new Error(`The answer has a symbol that was not asked for${typeof r['symbol'] === 'string' ? ` (${r['symbol'].slice(0, 16)})` : ''}`);
    if (quotes.has(symbol)) continue;
    const given = r['price'];
    if (given !== null && given !== undefined && !plausible(given)) throw new Error(`The price of ${symbol} in the answer is not a number`);
    const last = plausible(given) ? given : null;
    const base = plausible(r['previousClose']) ? r['previousClose'] : null;
    const currency = typeof r['currency'] === 'string' && /^[A-Z]{3}$/.test(r['currency']) ? r['currency'] : undefined;
    const at = typeof r['time'] === 'string' && r['time'].length <= 40 && Number.isFinite(Date.parse(r['time'])) ? new Date(Date.parse(r['time'])).toISOString() : null;
    const daily = datedCloses(r['daily'], 'daily', now, symbol);
    const monthly = datedCloses(r['monthly'], 'monthly', now, symbol);
    quotes.set(symbol, { symbol, price: last, base, baseSays: 'previous close', time: at, ...(currency ? { currency } : {}), ...(daily.length > 0 ? { daily } : {}), ...(monthly.length > 0 ? { monthly } : {}) });
  }
  return asked.map((symbol) => quotes.get(symbol) ?? { symbol, price: null, base: null, baseSays: 'previous close', time: null });
}

// ----- histories ----------------------------------------------------------------------------------------------------------

/** A history as it was kept (the memo is a file Mozel wrote, read as anything else is): what is not one is left out. */
export function keptHistory(raw: unknown, now: number): QuoteHistory {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!r) return emptyHistory();
  const dailyFrom = typeof r['dailyFrom'] === 'string' && realDay(r['dailyFrom']) ? r['dailyFrom'] : null;
  const monthlyFrom = r['monthlyFrom'] === 'max' || (typeof r['monthlyFrom'] === 'string' && realMonth(r['monthlyFrom'])) ? r['monthlyFrom'] : null;
  try {
    return { daily: datedCloses(r['daily'], 'daily', now, 'a kept symbol'), monthly: datedCloses(r['monthly'], 'monthly', now, 'a kept symbol'), dailyFrom, monthlyFrom };
  } catch {
    return emptyHistory();
  }
}

const dailyGap = (history: QuoteHistory, now: number): boolean => (history.daily.at(-1)?.[0] ?? '') < dayOf(now - DAILY_GAP_DAYS * DAY);
const monthlyGap = (history: QuoteHistory, now: number): boolean => (history.monthly.at(-1)?.[0] ?? '') < monthOf(now - MONTHLY_GAP_DAYS * DAY);

/** Whether a symbol's history holds a period: asked from its start or earlier, and with no gap at its end. */
export function covers(history: QuoteHistory | undefined, period: QuotePeriod, now: number): boolean {
  if (!history) return false;
  if (isDaily(period)) return history.dailyFrom !== null && history.dailyFrom <= startOf(period, now)! && !dailyGap(history, now);
  if (monthlyGap(history, now)) return false;
  if (period === 'MAX') return history.monthlyFrom === 'max';
  return history.monthlyFrom === 'max' || (history.monthlyFrom !== null && history.monthlyFrom <= startOf('5Y', now)!);
}

/** Merges dated closes into a kept list, in order (what is merged wins for its date). */
function merge(list: ReadonlyArray<[string, number]>, given: ReadonlyArray<[string, number]>): Array<[string, number]> {
  const by = new Map(list);
  for (const [date, value] of given) by.set(date, value);
  return [...by].sort(byDate);
}

/**
 * A read added to a symbol's history: the closes that were asked for (only those: a history the AI gave unasked is not
 * kept), which then count as asked from where they were asked (two closes at least: an empty list is not an answer; after
 * a gap the older closes are let go, so that nothing is joined across it), and the price as the close of its day and its
 * month. Kept within the caps, the daily ones within the last 400 days.
 */
export function withRead(kept: QuoteHistory, quote: Quote, need: HistoryNeed | null, now: number): QuoteHistory {
  let { daily, monthly, dailyFrom, monthlyFrom } = kept;
  if (need?.kind === 'daily' && quote.daily && quote.daily.length >= 2) {
    const gap = dailyGap(kept, now);
    daily = merge(gap ? [] : daily, quote.daily);
    dailyFrom = gap || dailyFrom === null || need.from < dailyFrom ? need.from : dailyFrom;
  }
  if (need?.kind === 'monthly' && quote.monthly && quote.monthly.length >= 2) {
    const gap = monthlyGap(kept, now);
    monthly = merge(gap ? [] : monthly, quote.monthly);
    if (need.from === 'max' || (!gap && monthlyFrom === 'max')) monthlyFrom = 'max';
    else monthlyFrom = gap || monthlyFrom === null || need.from < monthlyFrom ? need.from : monthlyFrom;
  }
  if (quote.price !== null) {
    const at = quote.time ? Math.min(Date.parse(quote.time), now) : now;
    daily = merge(daily, [[dayOf(at), quote.price]]);
    monthly = merge(monthly, [[monthOf(at), quote.price]]);
  }
  const oldest = dayOf(now - DAILY_MAX * DAY);
  return { daily: daily.filter(([at]) => at >= oldest).slice(-DAILY_MAX), monthly: monthly.slice(-MONTHLY_MAX), dailyFrom, monthlyFrom };
}

/**
 * A period of a history: its closes from the last one at or before the period's start (or its first, where it begins
 * later) to the last price, and the change between the first and the last in percent (two decimals). Null where the
 * history does not hold the period.
 */
export function periodOf(history: QuoteHistory | undefined, period: QuotePeriod, now: number): { points: Array<[string, number]>; change: number | null } | null {
  if (!history || !covers(history, period, now)) return null;
  const list = isDaily(period) ? history.daily : history.monthly;
  const start = startOf(period, now);
  let points: Array<[string, number]> = list;
  if (start !== null) {
    const before = list.filter(([at]) => at <= start).at(-1);
    const within = list.filter(([at]) => at > start);
    points = before ? [before, ...within] : within;
  }
  if (points.length === 0) return null;
  const first = points[0]![1];
  const last = points.at(-1)![1];
  return { points, change: points.length > 1 ? Math.round(((last - first) / first) * 10_000) / 100 : null };
}

/**
 * The quotes as the widget's series, and the histories with this read added: a row per symbol (in the order asked), its
 * history, its points the period's (none where the history does not hold the period yet), its last price and currency.
 */
export function quoteSeries(quotes: readonly Quote[], kept: Histories, now: number, period: QuotePeriod = DEFAULT_PERIOD, need: HistoryNeed | null = null): { data: SeriesData; histories: Histories } {
  const histories: Histories = {};
  const series: SeriesData['series'] = [];
  for (const quote of quotes) {
    const history = withRead(keptHistory(kept[quote.symbol], now), quote, need, now);
    histories[quote.symbol] = history;
    const shown = periodOf(history, period, now);
    series.push({
      key: quote.symbol,
      label: quote.symbol,
      points: (shown?.points ?? []).map(([at, value]) => ({ x: at, y: value })),
      ...(quote.price !== null ? { last: quote.price } : {}),
      ...(quote.currency ? { currency: quote.currency } : {}),
      history,
    });
  }
  return { data: { shape: 'series', unit: 'count', x: 'time', series, at: new Date(now).toISOString() }, histories };
}

/** Whether every symbol with a price holds the period (a row with no price has nothing to draw anyway). */
export function seriesCovers(data: SeriesData, period: QuotePeriod, now: number): boolean {
  return data.series.every((row) => row.last === undefined || covers(row.history, period, now));
}

/**
 * A ticker's row for a period (the face and Morning Paper's sentence read it the same way): the values of its line, its
 * change and in what words. A row kept by an older version (no history: its points the prices read, its base the
 * previous close) keeps what it said then. `held`: false where the history does not hold the period yet.
 */
export function tickerRow(row: SeriesData['series'][number], period: QuotePeriod, now: number): { values: number[]; change: number | null; since: string; held: boolean } {
  if (row.history) {
    const shown = periodOf(row.history, period, now);
    return { values: shown ? shown.points.map(([, value]) => value) : [], change: shown?.change ?? null, since: PERIOD_WORDS[period], held: shown !== null };
  }
  return { values: row.points.map((point) => point.y).filter((y): y is number => typeof y === 'number'), change: changeOf(row), since: row.baseSays === 'previous close' ? 'since the previous close' : 'since the open', held: true };
}

/** A row's change from its base, in percent (two decimals), or null when it has no price or no base. */
export function changeOf(row: SeriesData['series'][number]): number | null {
  if (row.last === undefined || row.base === undefined || row.base <= 0) return null;
  return Math.round(((row.last - row.base) / row.base) * 10_000) / 100;
}
