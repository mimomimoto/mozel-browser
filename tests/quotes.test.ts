// Stock prices on the dashboard (shared/quotes.ts): symbols as a person types them; the AI's answer read strictly; the
// prices made a series with a trail kept between reads; the spec's checks (symbols, the floor of fifteen minutes, a
// board saved with the removed direct source read as the AI's); and the reader, with its fetch and its ask given:
// prices come only through the user's AI, and Mozel fetches no quote service.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { changeOf, cleanSymbol, covers, DAILY_MAX, datedCloses, keptHistory, MONTHLY_MAX, needOf, parseAiQuotes, periodOf, QUOTE_PERIODS, quoteSeries, seriesCovers, startOf, symbolsFrom, tickerRow, withRead, type Quote, type QuoteHistory, type QuotePeriod } from '../src/shared/quotes.ts';
import { stocksSpec } from '../src/shared/dash-gallery.ts';
import { approvalAsks, approvalOf, checkWidget, costOf, intervalOf, permissionsOf } from '../src/shared/widgets.ts';
import { widgetReader, type SourceDeps } from '../src/main/widget-sources.ts';
import { Dashboard } from '../src/main/dashboard.ts';

const NOW = Date.UTC(2026, 10, 27, 15, 0);

test('symbols as typed: commas, spaces, lines or 、 between; upper case; each once; eight at most; the rest said', () => {
  assert.deepEqual(symbolsFrom(' aapl, MSFT\n7203.jp  ^spx、eurusd=x aapl '), { symbols: ['AAPL', 'MSFT', '7203.JP', '^SPX', 'EURUSD=X'], skipped: [] });
  assert.deepEqual(symbolsFrom('A B C D E F G H I'), { symbols: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], skipped: ['I'] });
  assert.deepEqual(symbolsFrom('<b> $AAPL a..b ^ ../x'), { symbols: [], skipped: ['<b>', '$AAPL', 'a..b', '^', '../x'] });
  assert.equal(cleanSymbol('toolongsymbolname1'), null);
});

test('the AI’s answer, read strictly: asked symbols only, numbers above 0 or null, a currency of three letters; closes kept only as dated pairs', () => {
  const answer = { quotes: [{ symbol: 'nvda', price: 181.2, previousClose: 178, currency: 'USD', time: '2026-11-26T21:00:00Z', recent: [1, 2, 3], daily: [['2026-11-25', 170], ['2026-11-24', 168]], note: 'ignored' }, { symbol: 'AAPL', price: null }] };
  const quotes = parseAiQuotes(answer, ['AAPL', 'NVDA'], NOW);
  assert.deepEqual(quotes.map((one) => [one.symbol, one.price, one.base, one.currency, one.daily ?? null]), [
    ['AAPL', null, null, undefined, null],
    // Sorted oldest first; the old build's `recent` (no dates) is not read.
    ['NVDA', 181.2, 178, 'USD', [['2026-11-24', 168], ['2026-11-25', 170]]],
  ]);
  assert.throws(() => parseAiQuotes({}, ['AAPL']), /no quotes/);
  assert.throws(() => parseAiQuotes({ quotes: [{ symbol: 'TSLA', price: 1 }] }, ['AAPL']), /not asked for \(TSLA\)/);
  assert.throws(() => parseAiQuotes({ quotes: [{ symbol: 'AAPL', price: '232' }] }, ['AAPL']), /not a number/);
  assert.throws(() => parseAiQuotes({ quotes: [{ symbol: 'AAPL', price: Infinity }] }, ['AAPL']), /not a number/);
  assert.throws(() => parseAiQuotes({ quotes: Array.from({ length: 3 }, () => ({ symbol: 'AAPL', price: 1 })) }, ['AAPL']), /more quotes/);
});

test('dated closes: real days and months up to today, numbers above 0, one a date, oldest first, within the caps; past twice the cap refused', () => {
  const daily = datedCloses(
    [['2026-11-20', 10], ['2026-11-19', 9], ['2026-11-20', 11], ['2026-02-30', 5], ['2026-11-29', 5], ['2026-11-21', -1], ['2026-11-21', '12'], ['26-11-21', 5], ['2026-11-22'], { d: '2026-11-22', c: 5 }, ['1850-01-02', 5], ['2026-11-23', 1e12], ['2026-11-27', 12]],
    'daily',
    NOW,
    'X',
  );
  // 2026-11-29 is after tomorrow (a market a day ahead of UTC may say tomorrow's date; not two days).
  assert.deepEqual(daily, [['2026-11-19', 9], ['2026-11-20', 11], ['2026-11-27', 12]]);
  assert.deepEqual(datedCloses([['2026-11', 3], ['2026-12', 4], ['2026-13', 5], ['2026-1', 5], ['2026-10', 2]], 'monthly', NOW, 'X'), [['2026-10', 2], ['2026-11', 3]]);
  assert.deepEqual(datedCloses('no', 'daily', NOW, 'X'), []);
  const days = (n: number): Array<[string, number]> => Array.from({ length: n }, (_, i) => [new Date(NOW - (n - i) * 86_400_000).toISOString().slice(0, 10), 100 + i]);
  const capped = datedCloses(days(450), 'daily', NOW, 'X');
  assert.equal(capped.length, DAILY_MAX);
  assert.equal(capped.at(-1)![1], 549);
  assert.throws(() => datedCloses(days(DAILY_MAX * 2 + 1), 'daily', NOW, 'NVDA'), /more daily closes of NVDA than were asked for/);
  assert.throws(() => datedCloses(Array.from({ length: MONTHLY_MAX * 2 + 1 }, () => ['2020-01', 1]), 'monthly', NOW, 'X'), /more monthly closes/);
  // In an answer, the same rule: a list that long refuses the answer whole.
  assert.throws(() => parseAiQuotes({ quotes: [{ symbol: 'NVDA', price: 1, daily: days(DAILY_MAX * 2 + 1) }] }, ['NVDA'], NOW), /more daily closes/);
});

/** A history of daily closes, one a day for `n` days up to yesterday (100, 101, …), asked from `from`. */
const dailyHistory = (n: number, from: string | null): QuoteHistory => ({ daily: Array.from({ length: n }, (_, i) => [new Date(NOW - (n - i) * 86_400_000).toISOString().slice(0, 10), 100 + i] as [string, number]), monthly: [], dailyFrom: from, monthlyFrom: null });

test('a period of a history: from the last close at or before its start to the last price; daily to a year, monthly for five years and all', () => {
  assert.deepEqual(QUOTE_PERIODS, ['1W', '1M', '3M', '1Y', '5Y', 'MAX']);
  assert.deepEqual(QUOTE_PERIODS.map((one) => startOf(one, NOW)), ['2026-11-20', '2026-10-27', '2026-08-27', '2025-11-27', '2021-11', null]);
  const year = dailyHistory(380, '2025-11-01');
  const one = (period: QuotePeriod) => periodOf(year, period, NOW)!;
  assert.deepEqual([one('1W').points.length, one('1W').points[0], one('1W').change], [7, ['2026-11-20', 473], 1.27]);
  assert.deepEqual([one('1M').points.length, one('1M').points[0]![0]], [31, '2026-10-27']);
  assert.equal(one('3M').points.length, 92);
  assert.deepEqual([one('1Y').points.length, one('1Y').points[0]![0], one('1Y').change], [365, '2025-11-27', 316.52]);
  // Monthly closes: 5Y from the month it begins in; Max all of them.
  const months: QuoteHistory = { daily: [], monthly: Array.from({ length: 100 }, (_, i) => [`${2018 + Math.floor((i + 7) / 12)}-${String(((i + 7) % 12) + 1).padStart(2, '0')}`, 50 + i] as [string, number]), dailyFrom: null, monthlyFrom: 'max' };
  assert.equal(months.monthly.at(-1)![0], '2026-11');
  assert.deepEqual([periodOf(months, '5Y', NOW)!.points.length, periodOf(months, '5Y', NOW)!.points[0]![0]], [61, '2021-11']);
  assert.deepEqual([periodOf(months, 'MAX', NOW)!.points.length, periodOf(months, 'MAX', NOW)!.change], [100, 198]);
  // Nothing for the daily periods: those closes were never asked for.
  assert.equal(periodOf(months, '1M', NOW), null);
});

test('what a history holds: asked from the period’s start or before, no gap at its end; five years from a month, Max only from the start', () => {
  assert.equal(covers(dailyHistory(100, '2026-08-01'), '3M', NOW), true);
  assert.equal(covers(dailyHistory(100, '2026-08-01'), '1W', NOW), true);
  assert.equal(covers(dailyHistory(100, '2026-08-01'), '1Y', NOW), false);
  assert.equal(covers(dailyHistory(100, null), '1W', NOW), false);
  // Mozel was closed for a fortnight: the last close is too old, and the period is asked again.
  const gap = dailyHistory(100, '2026-08-01');
  gap.daily = gap.daily.slice(0, -14);
  assert.equal(covers(gap, '1M', NOW), false);
  const monthly = (from: string, last = '2026-11'): QuoteHistory => ({ daily: [], monthly: [['2019-01', 1], [last, 2]], dailyFrom: null, monthlyFrom: from });
  assert.deepEqual([covers(monthly('2021-06'), '5Y', NOW), covers(monthly('2022-01'), '5Y', NOW), covers(monthly('2021-06'), 'MAX', NOW), covers(monthly('max'), 'MAX', NOW), covers(monthly('max', '2026-08'), 'MAX', NOW)], [true, false, false, true, false]);
  assert.deepEqual([needOf('3M', NOW), needOf('5Y', NOW), needOf('MAX', NOW)], [{ kind: 'daily', from: '2026-08-27' }, { kind: 'monthly', from: '2021-11' }, { kind: 'monthly', from: 'max' }]);
});

test('a read added to a history: the closes asked for only, two at least; the price the close of its day and month; a gap lets the old ones go', () => {
  const empty = keptHistory(undefined, NOW);
  const quote = (over: Partial<Quote>): Quote => ({ symbol: 'NVDA', price: 181.2, base: null, baseSays: 'previous close', time: '2026-11-27T14:00:00Z', ...over });
  const asked = { kind: 'daily' as const, from: '2026-08-27' };
  const closes: Array<[string, number]> = [['2026-08-27', 150], ['2026-11-26', 178]];
  const got = withRead(empty, quote({ daily: closes }), asked, NOW);
  assert.deepEqual(got, { daily: [['2026-08-27', 150], ['2026-11-26', 178], ['2026-11-27', 181.2]], monthly: [['2026-11', 181.2]], dailyFrom: '2026-08-27', monthlyFrom: null });
  // Given without being asked: not kept, and nothing counts as asked.
  assert.deepEqual(withRead(empty, quote({ daily: closes }), null, NOW).daily, [['2026-11-27', 181.2]]);
  // One close is not an answer to "from August".
  assert.equal(withRead(empty, quote({ daily: [['2026-11-26', 178]] }), asked, NOW).dailyFrom, null);
  // A later read: the same day's close replaced by the newer price; a month asked as Max stays Max.
  assert.deepEqual(withRead(got, quote({ price: 182 }), null, NOW).daily.at(-1), ['2026-11-27', 182]);
  const max = withRead(empty, quote({ monthly: [['2000-01', 5], ['2026-10', 170]] }), { kind: 'monthly', from: 'max' }, NOW);
  assert.equal(withRead(max, quote({ monthly: [['2021-11', 90], ['2026-10', 170]] }), { kind: 'monthly', from: '2021-11' }, NOW).monthlyFrom, 'max');
  // After a gap the old closes are let go: nothing is joined across it.
  const old: QuoteHistory = { daily: [['2026-05-01', 90], ['2026-10-01', 120]], monthly: [], dailyFrom: '2026-05-01', monthlyFrom: null };
  assert.deepEqual(withRead(old, quote({ daily: closes }), asked, NOW).daily.map(([at]) => at), ['2026-08-27', '2026-11-26', '2026-11-27']);
  // What was kept is read like an answer: a broken memo is no history.
  assert.deepEqual(keptHistory({ daily: [['x', 1]], dailyFrom: 'soon', monthlyFrom: 'max' }, NOW), { daily: [], monthly: [], dailyFrom: null, monthlyFrom: 'max' });
});

test('the prices as a series: a row a symbol with its history, its points and change the period’s; a period not held draws none', () => {
  const read = parseAiQuotes({ quotes: [{ symbol: 'AAPL', price: 240, time: '2026-11-27T14:00:00Z', daily: [['2026-08-26', 200], ['2026-09-30', 220], ['2026-11-26', 236]] }, { symbol: 'X', price: null }] }, ['AAPL', 'X'], NOW);
  const { data, histories } = quoteSeries(read, {}, NOW, '3M', needOf('3M', NOW));
  const row = data.series[0]!;
  assert.deepEqual([row.label, row.last, row.points.map((point) => point.y)], ['AAPL', 240, [200, 220, 236, 240]]);
  assert.deepEqual(tickerRow(row, '3M', NOW), { values: [200, 220, 236, 240], change: 20, since: 'over three months', held: true });
  assert.deepEqual(tickerRow(row, '1M', NOW), { values: [220, 236, 240], change: 9.09, since: 'over a month', held: true });
  assert.deepEqual(tickerRow(row, '1Y', NOW), { values: [], change: null, since: 'over a year', held: false });
  // A row with no price does not keep a period from being held.
  assert.equal(seriesCovers(data, '3M', NOW), true);
  assert.equal(seriesCovers(data, '5Y', NOW), false);
  // Kept between reads: the next read, with no history asked, keeps the closes.
  const next = quoteSeries(parseAiQuotes({ quotes: [{ symbol: 'AAPL', price: 241, time: '2026-11-27T15:00:00Z' }] }, ['AAPL', 'X'], NOW), histories, NOW, '3M', null);
  assert.deepEqual(next.data.series[0]!.points.map((point) => point.y), [200, 220, 236, 241]);
  // A row of an earlier build (no history) keeps its words: the previous close.
  assert.deepEqual(tickerRow({ key: 'A', label: 'A', points: [{ x: '1', y: 1 }, { x: '2', y: 2 }], last: 2, base: 1.6, baseSays: 'previous close' }, '1Y', NOW), { values: [1, 2], change: 25, since: 'since the previous close', held: true });
  assert.equal(changeOf({ key: 'A', label: 'A', points: [], last: 232, base: 230 }), 0.87);
});

test('a ticker’s period is in its view: one of the six, a sparkline’s only; kept as saved', () => {
  const spec = stocksSpec('w-u-abcdefgh', 'Stocks', ['AAPL'], 'M');
  assert.equal(spec.view.period, undefined);
  const saved = checkWidget(JSON.parse(JSON.stringify({ ...spec, view: { ...spec.view, period: '5Y' } })));
  assert.ok(saved.ok);
  if (saved.ok) assert.equal(saved.value.view.period, '5Y');
  const codes = (view: unknown): string[] => {
    const checked = checkWidget({ ...spec, view });
    return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
  };
  assert.deepEqual(codes({ form: 'sparkline', period: '2Y' }), ['type $.view.period']);
  assert.deepEqual(codes({ form: 'sparkline', period: 'max' }), ['type $.view.period']);
  assert.deepEqual(codes({ form: 'columns', period: '1Y' }), ['form $.view.period']);
});

test('a ticker’s spec: symbols in capitals, eight at most, each once; fifteen minutes at the most often; asked of the AI only', () => {
  const spec = stocksSpec('w-u-abcdefgh', 'Stocks', ['AAPL', '^SPX'], 'L', '1h');
  const ok = checkWidget(spec);
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(intervalOf(spec), 3_600_000);
  assert.deepEqual(permissionsOf(spec).keys, ['ai:dashboard']);
  assert.equal(costOf(spec).fetches, 0);
  assert.equal(costOf(spec).reads['your AI'], 24);
  assert.match(approvalAsks('ai:dashboard', '1h'), /^Ask your AI for dashboard widgets to look the prices up \(one run each time\), at most every 1 h/);
  const codes = (raw: unknown): string[] => {
    const checked = checkWidget(raw);
    return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
  };
  const with_ = (source: Record<string, unknown>): unknown => ({ ...spec, sources: [{ id: 'q', kind: 'quotes', ...source }] });
  assert.deepEqual(codes(with_({ symbols: ['aapl'] })), ['type $.sources[0].symbols[0]']);
  assert.deepEqual(codes(with_({ symbols: ['AAPL', 'AAPL'] })), ['duplicate $.sources[0].symbols']);
  assert.deepEqual(codes(with_({ symbols: Array.from({ length: 9 }, (_, i) => `S${i}`) })), ['range $.sources[0].symbols']);
  assert.deepEqual(codes(with_({ symbols: ['AAPL'], via: 'yahoo' })), ['type $.sources[0].via']);
  assert.deepEqual(codes(with_({ symbols: ['AAPL'], url: 'https://example.org' })), ['unknown-field $.sources[0].url']);
  // Faster than the AI may be asked: raised to fifteen minutes, and said.
  const live = checkWidget({ ...spec, refresh: { every: 'live' } });
  assert.ok(live.ok);
  if (live.ok) assert.deepEqual([live.value.refresh.every, live.notes], ['15m', ['$.refresh.every: raised to 15 min, the most often its sources may be read']]);
});

test('a ticker saved with the removed direct source is read as the AI’s: no host to allow, no fetch, its pace raised', () => {
  // As an earlier build wrote it into dashboard.json: `via: 'direct'`, a five-minute pace, Stooq's host as its approval.
  const saved = { ...stocksSpec('w-t-stocks', 'Stocks', ['AAPL', 'MSFT'], 'L', '5m'), sources: [{ id: 'q', kind: 'quotes', symbols: ['AAPL', 'MSFT'], via: 'direct' }] };
  const read = checkWidget(saved);
  assert.ok(read.ok, JSON.stringify(read));
  if (!read.ok) return;
  assert.deepEqual(read.value.sources, [{ id: 'q', kind: 'quotes', symbols: ['AAPL', 'MSFT'] }]);
  assert.equal(read.value.refresh.every, '15m');
  assert.deepEqual(permissionsOf(read.value).keys, ['ai:dashboard']);
  assert.equal(costOf(read.value).fetches, 0);
  const ai = checkWidget({ ...saved, sources: [{ id: 'q', kind: 'quotes', symbols: ['AAPL'], via: 'ai' }] });
  assert.ok(ai.ok);
  if (ai.ok) assert.deepEqual(ai.value.sources, [{ id: 'q', kind: 'quotes', symbols: ['AAPL'] }]);
});

const deps = (over: Partial<SourceDeps>): SourceDeps => ({
  mainPid: 1,
  electron: () => [],
  tabs: () => [],
  agents: () => [],
  terminals: () => [],
  turns: () => Promise.resolve({ records: [] }),
  agentCount: () => 0,
  usage: () => [],
  hostOf: () => Promise.resolve('other' as const),
  program: () => Promise.resolve(null),
  environment: () => Promise.resolve({}),
  fetch: () => Promise.resolve({ status: 404, text: '', etag: null, bytes: 0 }),
  now: () => NOW,
  ...over,
});

test('the reader: one ask with the symbols and the shape, said in the Activity as the AI’s; never a fetch; no ask, no read', async () => {
  const asks: Array<{ title: string; prompt: string; what: string; web?: boolean }> = [];
  const fetched: string[] = [];
  const reader = widgetReader(
    deps({
      fetch: (url) => {
        fetched.push(url);
        return Promise.resolve({ status: 200, text: '', etag: null, bytes: 0 });
      },
      ask: (ask) => {
        asks.push(ask);
        return Promise.resolve({ answer: { quotes: [{ symbol: 'NVDA', price: 181.2, previousClose: 178 }] }, by: 'Claude · Claude Haiku 5.5' });
      },
    }),
  );
  const spec = stocksSpec('w-u-abcdefgh', 'Stocks', ['NVDA'], 'M');
  const outcome = await reader(spec.sources[0]!, spec, { projects: [], memo: {} });
  assert.equal(asks.length, 1);
  assert.match(asks[0]!.prompt, /NVDA/);
  assert.equal(asks[0]!.what, 'prices');
  // The prices are on the web: this ask, and only this one, lets the agent search and fetch it.
  assert.equal(asks[0]!.web, true);
  assert.deepEqual(outcome.activity!.map((one) => [one.kind, one.what, one.ok]), [['model', 'Claude · Claude Haiku 5.5 · prices of 1 symbol and their 3M closes', true]]);
  if (outcome.data?.shape !== 'series') throw new Error('not a series');
  assert.equal(outcome.data.series[0]!.last, 181.2);
  // A ticker of an earlier build (`via: 'direct'`), read through the checks as the board is: the AI is asked, nothing fetched.
  const old = checkWidget({ ...spec, sources: [{ id: 'q', kind: 'quotes', symbols: ['NVDA'], via: 'direct' }] });
  assert.ok(old.ok);
  if (old.ok) await reader(old.value.sources[0]!, old.value, { projects: [], memo: {} });
  assert.equal(asks.length, 2);
  assert.deepEqual(fetched, []);
  const bad = widgetReader(deps({ ask: () => Promise.resolve({ answer: { quotes: [{ symbol: 'EVIL', price: 1 }] }, by: 'x' }) }));
  await assert.rejects(bad(spec.sources[0]!, spec, { projects: [], memo: {} }), /not asked for/);
  // An answer with no price at all is a failure in words, said in the Activity too.
  const empty = widgetReader(deps({ ask: () => Promise.resolve({ answer: { quotes: [{ symbol: 'NVDA', price: null }] }, by: 'Claude · Claude Haiku 5.5' }) }));
  await assert.rejects(empty(spec.sources[0]!, spec, { projects: [], memo: {} }), /Claude · Claude Haiku 5\.5 found no price for NVDA/);
  // Without an AI to ask, nothing is read, and nothing is fetched in its place.
  const none: string[] = [];
  await assert.rejects(widgetReader(deps({ fetch: (url) => (none.push(url), Promise.resolve({ status: 200, text: '', etag: null, bytes: 0 })) }))(spec.sources[0]!, spec, { projects: [], memo: {} }), /cannot ask an AI/);
  assert.deepEqual(none, []);
});

test('no quote service anywhere in Mozel’s code: a ticker’s only approval is the AI’s, and no source names a quote host', () => {
  assert.equal(approvalOf({ id: 'q', kind: 'quotes', symbols: ['AAPL'] }), 'ai:dashboard');
  const hosts = /stooq\.|finance\.yahoo\.|query[12]\.finance|alphavantage\.co|finnhub\.io|polygon\.io|twelvedata\.com|marketstack\.com|iexcloud\.io|financialmodelingprep\.com/i;
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : /\.(ts|css|html)$/.test(name) ? [join(dir, name)] : []));
  const named = files('src').filter((file) => hosts.test(readFileSync(file, 'utf8')));
  assert.deepEqual(named, []);
});

/** An answer with a price and, where it was asked, the closes from `from` (one every `step` days, or a month at a time). */
const answerFor = (prompt: string, symbols: readonly string[]): unknown => {
  const daily = /daily closes from (\d{4}-\d{2}-\d{2})/.exec(prompt)?.[1];
  const monthly = /monthly closes[^\n]*?(?:from (\d{4}-\d{2})|as far back)/.exec(prompt);
  return {
    quotes: symbols.map((symbol) => ({
      symbol,
      price: symbol === 'NONE' ? null : 200,
      time: '2026-11-27T14:00:00Z',
      ...(daily && symbol !== 'NONE' ? { daily: [[daily, 100], ['2026-11-26', 190]] } : {}),
      ...(monthly && symbol !== 'NONE' ? { monthly: [[monthly[1] ?? '1990-01', 10], ['2026-10', 180]] } : {}),
    })),
  };
};

test('the reader asks for a period’s closes only while the history does not hold it; switching within what was read asks for none', async () => {
  const prompts: string[] = [];
  const reader = widgetReader(
    deps({
      ask: (ask) => {
        prompts.push(ask.prompt);
        return Promise.resolve({ answer: answerFor(ask.prompt, ['NVDA', 'NONE']), by: 'Claude' });
      },
    }),
  );
  const spec = stocksSpec('w-u-abcdefgh', 'Stocks', ['NVDA', 'NONE'], 'M');
  const memo: Record<string, unknown> = { trails: { NVDA: [[1, 2]] } };
  const first = await reader(spec.sources[0]!, spec, { projects: [], memo });
  assert.match(prompts[0]!, /daily closes from 2026-08-27 to today/);
  assert.equal('trails' in memo, false);
  if (first.data?.shape !== 'series') throw new Error('not a series');
  assert.deepEqual([first.data.series[0]!.points.map((point) => point.y), tickerRow(first.data.series[0]!, '3M', NOW).change], [[100, 190, 200], 100]);
  // The next read holds 3M (and 1M, 1W): no closes asked, though NONE has none (it was not found).
  const oneMonth = { ...spec, view: { ...spec.view, period: '1M' as const } };
  const second = await reader(spec.sources[0]!, oneMonth, { projects: [], memo });
  assert.match(prompts[1]!, /No history is needed this time/);
  assert.deepEqual(second.activity!.map((one) => one.what), ['Claude · prices of 2 symbols']);
  // 1Y is not held: daily closes from a year back; 5Y and Max, monthly ones.
  await reader(spec.sources[0]!, { ...spec, view: { ...spec.view, period: '1Y' } }, { projects: [], memo });
  assert.match(prompts[2]!, /daily closes from 2025-11-27 to today/);
  await reader(spec.sources[0]!, { ...spec, view: { ...spec.view, period: '5Y' } }, { projects: [], memo });
  assert.match(prompts[3]!, /monthly closes \(the last close of each month\) from 2021-11 to this month/);
  const max = await reader(spec.sources[0]!, { ...spec, view: { ...spec.view, period: 'MAX' } }, { projects: [], memo });
  assert.match(prompts[4]!, /as far back as your source goes \(at most 40 years\)/);
  if (max.data?.shape !== 'series') throw new Error('not a series');
  // Max: from 1990, the five years' closes joined into it.
  assert.deepEqual(tickerRow(max.data.series[0]!, 'MAX', NOW).values, [10, 10, 180, 200]);
  // Every period read is kept: none of the six asks again.
  for (const period of QUOTE_PERIODS) await reader(spec.sources[0]!, { ...spec, view: { ...spec.view, period } }, { projects: [], memo });
  assert.equal(prompts.slice(5).filter((one) => !/No history is needed/.test(one)).length, 0);
});

function board(ask: (prompt: string) => unknown) {
  let now = NOW;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let ids = 0;
  const files = new Map<string, string>();
  const prompts: string[] = [];
  const reader = widgetReader(
    deps({
      now: () => now,
      ask: (one) => {
        prompts.push(one.prompt);
        return Promise.resolve({ answer: ask(one.prompt), by: 'Claude' });
      },
    }),
  );
  const dashboard = new Dashboard({
    file: '/p/dashboard.json',
    cacheFile: '/p/dashboard-cache.json',
    read: reader,
    projects: () => [],
    allProjects: () => [],
    changed: () => undefined,
    now: () => now,
    timers: {
      set: (fn, ms) => {
        ids += 1;
        timers.push({ at: now + ms, fn, id: ids });
        return ids;
      },
      clear: (id) => {
        const at = timers.findIndex((timer) => timer.id === id);
        if (at !== -1) timers.splice(at, 1);
      },
    },
    io: {
      read: (file) => Promise.resolve(files.get(file) ?? null),
      write: (file, text) => {
        files.set(file, text);
        return Promise.resolve();
      },
      writeSync: (file, text) => void files.set(file, text),
      moveAside: () => Promise.resolve(),
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  return { dashboard, prompts, files, settle, later: (ms: number) => void (now += ms) };
}

test('the switch: a period held is drawn with no ask; one not held asks once, and not again within fifteen minutes; saved with the widget', async () => {
  const b = board((prompt) => answerFor(prompt, ['NVDA']));
  await b.dashboard.load();
  b.dashboard.start();
  b.dashboard.setVisible('w1', true);
  const id = b.dashboard.addEntry('t-stocks', { symbols: ['NVDA'] });
  b.dashboard.approve('ai:dashboard');
  await b.settle();
  assert.equal(b.prompts.length, 1);
  assert.match(b.prompts[0]!, /daily closes from 2026-08-27/);
  // 1M and 1W are inside the three months read: no ask.
  b.dashboard.setPeriod(id, '1M');
  b.dashboard.setPeriod(id, '1W');
  await b.settle();
  assert.equal(b.prompts.length, 1);
  // 1Y is not: one ask, with the year's closes.
  b.dashboard.setPeriod(id, '1Y');
  await b.settle();
  assert.equal(b.prompts.length, 2);
  assert.match(b.prompts[1]!, /daily closes from 2025-11-27/);
  // 5Y, its answer without closes: not held, and the switch back to it within fifteen minutes asks nothing more.
  const c = board((prompt) => ({ quotes: [{ symbol: 'NVDA', price: 200, ...(/daily closes from (\S+)/.test(prompt) ? { daily: [[/daily closes from (\S+)/.exec(prompt)![1]!, 100], ['2026-11-26', 190]] } : {}) }] }));
  await c.dashboard.load();
  c.dashboard.start();
  c.dashboard.setVisible('w1', true);
  const other = c.dashboard.addEntry('t-stocks', { symbols: ['NVDA'] });
  c.dashboard.approve('ai:dashboard');
  await c.settle();
  c.dashboard.setPeriod(other, '5Y');
  await c.settle();
  assert.equal(c.prompts.length, 2);
  c.dashboard.setPeriod(other, '3M');
  c.dashboard.setPeriod(other, '5Y');
  await c.settle();
  assert.equal(c.prompts.length, 2);
  c.later(15 * 60_000 + 1);
  c.dashboard.setPeriod(other, '3M');
  c.dashboard.setPeriod(other, '5Y');
  await c.settle();
  assert.equal(c.prompts.length, 3);
  // Saved: the period is in the board's file.
  const saved = JSON.parse(b.files.get('/p/dashboard.json')!) as { board: { widgets: Array<{ id: string; view: { period?: string } }> } };
  assert.equal(saved.board.widgets.find((one) => one.id === id)!.view.period, '1Y');
  assert.throws(() => b.dashboard.setPeriod('w-memory', '1Y'), /shows no prices|not on the board/);
  // A symbol added: its closes are asked for; the ones kept bring what was read with them (NVDA's year).
  b.dashboard.setQuotes(id, { symbols: ['NVDA', 'AAPL'] });
  await b.settle();
  assert.equal(b.prompts.length, 3);
  assert.match(b.prompts[2]!, /NVDA, AAPL\n[\s\S]*daily closes from 2025-11-27/);
  const data = b.dashboard.view().states[id]!.data;
  if (data?.shape !== 'series') throw new Error('not a series');
  assert.deepEqual(data.series[0]!.history!.dailyFrom, '2025-11-27');
  // The close of 2026-08-27 came with the first read only: kept over the change of symbols.
  assert.deepEqual(data.series[0]!.points.map((point) => point.y), [100, 100, 190, 200]);
  b.dashboard.stop();
  c.dashboard.stop();
});
