import Papa from "papaparse";
import { parse } from "node-html-parser";

export type BacktestSourceFormat = "mt5_html" | "csv_trades" | "csv_deals";

export interface ParsedBacktestTrade {
  ticket: number | null;
  symbol: string | null;
  side: string | null;
  volume: number | null;
  openTime: string | null;
  closeTime: string | null;
  openPrice: number | null;
  closePrice: number | null;
  profit: number;
  commission: number;
  swap: number;
  netProfit: number;
  raw: Record<string, unknown>;
}

export interface ParsedBacktestMetrics {
  netProfit: number | null;
  grossProfit: number | null;
  grossLoss: number | null;
  profitFactor: number | null;
  expectedPayoff: number | null;
  winRate: number | null;
  maxDrawdownAbs: number | null;
  maxDrawdownPct: number | null;
  recoveryFactor: number | null;
  sharpeRatio: number | null;
  totalTrades: number | null;
  initialDeposit: number | null;
  currency: string | null;
  symbol: string | null;
  timeframe: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** Additional summary values preserved from the report, when present. */
  extras: Record<string, number | string | null>;
}

export interface ParsedBacktest {
  sourceFormat: BacktestSourceFormat;
  sourceFilename: string;
  metrics: ParsedBacktestMetrics;
  trades: ParsedBacktestTrade[];
  equityCurve: Array<{ time: string; value: number }>;
  warnings: string[];
  /** Fields that were computed from parsed trade rows because the summary lacked them. */
  derivedFields: string[];
}

export class BacktestParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BacktestParseError";
  }
}

/** Parse numbers that use spaces/NBSP as thousands separators, dots or commas. */
export function parseLooseNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value === null || value === undefined) return null;
  let s = String(value).replace(/\u00a0/g, " ").trim();
  if (!s || /^(n\/?a|nan|null|none|unavailable|-|—)$/i.test(s)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[^0-9.,+\-]/g, "");
  if (!s || /^[+\-.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) s = s.replace(/\./g, "").replace(/,/g, ".");
    else s = s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const parts = s.split(",");
    if (parts.length === 2 && parts[1]!.length !== 3) s = s.replace(",", ".");
    else s = s.replace(/,/g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

export function extractPercent(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  const m = s.match(/([0-9][0-9\s.,]*)\s*%/);
  return m ? parseLooseNumber(m[1]) : null;
}

/** Parse "1 234.50 (5.67%)" style drawdown cells. */
export function parseDrawdownCell(value: unknown): { value: number | null; percent: number | null } {
  if (value === null || value === undefined) return { value: null, percent: null };
  const s = String(value).replace(/\u00a0/g, " ").trim();
  const m = s.match(/(\(?\s*-?[0-9][0-9\s.,]*\)?)\s*\(\s*([0-9][0-9\s.,]*)\s*%\s*\)/);
  if (m) {
    const abs = parseLooseNumber(m[1]);
    return { value: abs === null ? null : Math.abs(abs), percent: parseLooseNumber(m[2]) };
  }
  return { value: (() => { const n = parseLooseNumber(s); return n === null ? null : Math.abs(n); })(), percent: null };
}

/** Parse MT5 dates like 2024.01.02 03:04:05 as UTC. */
export function parseMt5Date(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}T${(m[4] ?? "00").padStart(2, "0")}:${m[5] ?? "00"}:${m[6] ?? "00"}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeLabel(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u00a0]/g, " ")
    .replace(/[:]+/g, " ")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function cleanCell(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeDirection(value: unknown): "in" | "out" | "inout" | "out_by" | "unknown" {
  const s = String(value ?? "").toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (s === "in" || s === "entry_in") return "in";
  if (s === "out" || s === "entry_out") return "out";
  if (s === "inout" || s === "in_out") return "inout";
  if (s === "out_by" || s === "outby") return "out_by";
  return "unknown";
}

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function makeClosingTrade(record: {
  ticket: unknown;
  symbol: unknown;
  side: unknown;
  volume: unknown;
  closeTime: unknown;
  price: unknown;
  profit: unknown;
  commission: unknown;
  swap: unknown;
  fee?: unknown;
  raw: Record<string, unknown>;
}): ParsedBacktestTrade {
  const profit = parseLooseNumber(record.profit) ?? 0;
  const commission = parseLooseNumber(record.commission) ?? 0;
  const swap = parseLooseNumber(record.swap) ?? 0;
  const fee = parseLooseNumber(record.fee) ?? 0;
  const ticket = parseLooseNumber(record.ticket);
  return {
    ticket: ticket === null ? null : Math.trunc(ticket),
    symbol: asString(record.symbol),
    side: asString(record.side)?.toLowerCase() ?? null,
    volume: parseLooseNumber(record.volume),
    openTime: null,
    closeTime: parseMt5Date(record.closeTime),
    openPrice: null,
    closePrice: parseLooseNumber(record.price),
    profit,
    commission,
    swap,
    netProfit: profit + commission + swap + fee,
    raw: record.raw,
  };
}

function buildDerivedSummary(trades: ParsedBacktestTrade[]) {
  let grossProfit = 0;
  let grossLoss = 0;
  let netProfit = 0;
  let wins = 0;
  const closed = trades.length;
  for (const t of trades) {
    netProfit += t.netProfit;
    if (t.netProfit > 0) {
      grossProfit += t.netProfit;
      wins += 1;
    } else if (t.netProfit < 0) {
      grossLoss += Math.abs(t.netProfit);
    }
  }
  return {
    netProfit: closed > 0 ? netProfit : null,
    grossProfit: closed > 0 ? grossProfit : null,
    grossLoss: closed > 0 ? grossLoss : null,
    profitFactor: closed > 0 && grossLoss > 0 ? grossProfit / grossLoss : null,
    expectedPayoff: closed > 0 ? netProfit / closed : null,
    winRate: closed > 0 ? (wins / closed) * 100 : null,
    totalTrades: closed > 0 ? closed : null,
  };
}

export function buildEquityCurve(
  trades: ParsedBacktestTrade[],
  initialDeposit: number | null,
  periodStart: string | null,
): Array<{ time: string; value: number }> {
  const ordered = trades
    .map((t, index) => ({ t, index, ms: t.closeTime ? Date.parse(t.closeTime) : Number.NaN }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => a.ms - b.ms || a.index - b.index);
  if (ordered.length === 0) return [];
  const byTime = new Map<number, number>();
  let cumulative = initialDeposit ?? 0;
  const firstMs = ordered[0]!.ms;
  if (initialDeposit !== null) {
    const parsedStart = periodStart ? Date.parse(periodStart) : Number.NaN;
    // Anchor the initial deposit strictly before the first trade close so the
    // curve keeps both the starting capital and the first trade result at
    // distinct timestamps (charts require ascending times).
    const startMs = Number.isFinite(parsedStart) && parsedStart < firstMs ? parsedStart : firstMs - 1;
    byTime.set(startMs, cumulative);
  }
  for (const item of ordered) {
    cumulative += item.t.netProfit;
    byTime.set(item.ms, cumulative);
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([ms, value]) => ({ time: new Date(ms).toISOString(), value }));
}

function metricsFromSummary(summary: Map<string, string>): { metrics: Omit<ParsedBacktestMetrics, "extras">; foundAny: boolean } {
  const get = (...keys: string[]) => keys.map((k) => summary.get(k)).find((v) => v !== undefined && v !== "") ?? null;
  const text = (key: string) => get(key);
  const numOrNull = (key: string) => parseLooseNumber(get(key));

  const netProfit = numOrNull("total net profit");
  const grossProfitRaw = numOrNull("gross profit");
  const grossLossRaw = numOrNull("gross loss");
  const profitFactor = numOrNull("profit factor");
  const expectedPayoff = numOrNull("expected payoff");
  const recoveryFactor = numOrNull("recovery factor");
  const sharpeRatio = numOrNull("sharpe ratio");

  const winRateRaw = text("profit trades % of total") ?? text("profit trades");
  const winRate = winRateRaw ? extractPercent(winRateRaw) : null;
  const totalTradesRaw = parseLooseNumber(get("total trades"));
  const totalTrades = totalTradesRaw === null ? null : Math.trunc(totalTradesRaw);

  const equityDd = parseDrawdownCell(get("equity drawdown maximal", "equity drawdown max"));
  const balanceDd = parseDrawdownCell(get("balance drawdown maximal", "balance drawdown max"));
  const dd = equityDd.value !== null ? equityDd : balanceDd;

  const initialDepositText = text("initial deposit");
  const initialDeposit = parseLooseNumber(initialDepositText);
  const currencyFromDeposit = initialDepositText?.match(/\b([A-Z]{3})\b/)?.[1] ?? null;
  const currency = (text("currency")?.match(/\b([A-Z]{3})\b/)?.[1] ?? currencyFromDeposit ?? null) || null;

  const symbol = text("symbol");
  const periodText = text("period");
  let timeframe: string | null = null;
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  if (periodText) {
    const tf = periodText.match(/\b(M1|M2|M3|M4|M5|M6|M10|M12|M15|M20|M30|H1|H2|H3|H4|H6|H8|H12|D1|W1|MN1)\b/i);
    timeframe = tf ? tf[1]!.toUpperCase() : null;
    const dates = [...periodText.matchAll(/(\d{4})\.(\d{2})\.(\d{2})/g)].map((m) => `${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
    if (dates[0]) periodStart = dates[0];
    if (dates[1]) periodEnd = dates[1];
    if (!periodStart) {
      const alt = [...periodText.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)].map((m) => `${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
      if (alt[0]) periodStart = alt[0];
      if (alt[1]) periodEnd = alt[1];
    }
  }

  const hasAny =
    netProfit !== null ||
    grossProfitRaw !== null ||
    totalTrades !== null ||
    winRate !== null ||
    profitFactor !== null ||
    dd.value !== null;

  return {
    foundAny: hasAny,
    metrics: {
      netProfit,
      grossProfit: grossProfitRaw,
      grossLoss: grossLossRaw === null ? null : Math.abs(grossLossRaw),
      profitFactor,
      expectedPayoff,
      winRate,
      maxDrawdownAbs: dd.value,
      maxDrawdownPct: dd.percent ?? (balanceDd.percent !== null && equityDd.value === null ? balanceDd.percent : dd.percent),
      recoveryFactor,
      sharpeRatio,
      totalTrades,
      initialDeposit,
      currency,
      symbol,
      timeframe,
      periodStart,
      periodEnd,
    },
  };
}

function extraSummaryValues(summary: Map<string, string>): Record<string, number | string | null> {
  const extras: Record<string, number | string | null> = {};
  const interesting = [
    "bars",
    "ticks",
    "modelling quality",
    "balance drawdown maximal",
    "equity drawdown maximal",
    "balance drawdown relative",
    "equity drawdown relative",
    "short trades won %",
    "long trades won %",
    "largest profit trade",
    "largest loss trade",
    "average profit trade",
    "average loss trade",
    "maximum consecutive wins $",
    "maximum consecutive losses $",
  ];
  for (const key of interesting) {
    const value = summary.get(key);
    if (value !== undefined) {
      const n = parseLooseNumber(value);
      extras[key] = n !== null && /^[\s\d.,()%+\-]+$/.test(value) ? n : value;
    }
  }
  return extras;
}

export function parseMt5HtmlReport(html: string, filename = "report.html"): ParsedBacktest {
  if (!html || !/<table|<tr/i.test(html)) {
    throw new BacktestParseError("This HTML file does not contain any report tables.");
  }
  const root = parse(html);
  const tables = root.querySelectorAll("table");
  const summary = new Map<string, string>();
  let dealsTable: any = null;
  let dealHeaders: string[] = [];

  for (const table of tables) {
    const rows = table.querySelectorAll("tr");
    if (rows.length === 0) continue;
    const firstCells = rows[0]!.querySelectorAll("th, td").map((c) => cleanCell(c.text));
    const normHeaders = firstCells.map(normalizeHeader);
    if (normHeaders.includes("deal") && normHeaders.includes("direction") && normHeaders.includes("profit")) {
      if (!dealsTable) {
        dealsTable = table;
        dealHeaders = firstCells;
      }
      continue;
    }
    for (const row of rows) {
      const cells = row.querySelectorAll("th, td").map((c) => cleanCell(c.text));
      if (cells.length < 2) continue;
      const key = normalizeLabel(cells[0]!);
      const value = cells[1]!;
      if (!key || !value || key === "total net profit" && summary.has(key)) continue;
      if (!summary.has(key)) summary.set(key, value);
    }
  }

  // Some MT5 reports place the symbol/period in plain text lines before tables.
  const pageText = cleanCell(root.text);
  if (!summary.has("symbol")) {
    const m = pageText.match(/Symbol\s*[:]\s*([A-Za-z0-9._#\-/]+)/);
    if (m) summary.set("symbol", m[1]!);
  }
  if (!summary.has("period")) {
    const m = pageText.match(/Period\s*[:]\s*([A-Za-z0-9]+)/);
    if (m) summary.set("period", m[1]!);
  }

  const warnings: string[] = [];
  const trades: ParsedBacktestTrade[] = [];

  if (dealsTable) {
    const headerNorm = dealHeaders.map(normalizeHeader);
    const idx = (name: string) => headerNorm.indexOf(name);
    const timeIdx = idx("time");
    const dealIdx = idx("deal");
    const symbolIdx = idx("symbol");
    const typeIdx = idx("type");
    const directionIdx = idx("direction");
    const volumeIdx = idx("volume");
    const priceIdx = idx("price");
    const commissionIdx = idx("commission");
    const swapIdx = idx("swap");
    const profitIdx = idx("profit");
    const commentIdx = idx("comment");

    const rows = dealsTable.querySelectorAll("tr");
    for (let r = 1; r < rows.length; r += 1) {
      const cells = rows[r]!.querySelectorAll("th, td").map((c: any) => cleanCell(c.text));
      if (cells.length < 3) continue;
      if (normalizeHeader(cells[0] ?? "") === "time") continue;
      const dir = normalizeDirection(directionIdx >= 0 ? cells[directionIdx] : "");
      if (!["out", "out_by", "inout"].includes(dir)) continue;
      const raw: Record<string, unknown> = {};
      dealHeaders.forEach((h, i) => { if (h) raw[h] = cells[i] ?? null; });
      trades.push(
        makeClosingTrade({
          ticket: dealIdx >= 0 ? cells[dealIdx] : null,
          symbol: symbolIdx >= 0 ? cells[symbolIdx] : null,
          side: typeIdx >= 0 ? cells[typeIdx] : null,
          volume: volumeIdx >= 0 ? cells[volumeIdx] : null,
          closeTime: timeIdx >= 0 ? cells[timeIdx] : null,
          price: priceIdx >= 0 ? cells[priceIdx] : null,
          profit: profitIdx >= 0 ? cells[profitIdx] : null,
          commission: commissionIdx >= 0 ? cells[commissionIdx] : null,
          swap: swapIdx >= 0 ? cells[swapIdx] : null,
          raw,
        }),
      );
    }
  } else {
    warnings.push("No MT5 Deals table was found in this HTML report. Trade distribution is unavailable.");
  }

  const fromSummary = metricsFromSummary(summary);
  const metrics = fromSummary.metrics;
  const derivedFields: string[] = [];
  const derived = buildDerivedSummary(trades);
  const derivedBackup: Record<string, number | null> = { ...derived };

  const fill = (key: keyof typeof metrics, value: number | null) => {
    if ((metrics[key] === null || metrics[key] === undefined) && value !== null) {
      (metrics as unknown as Record<string, unknown>)[key] = value;
      derivedFields.push(key);
    }
  };
  if (trades.length > 0) {
    fill("totalTrades", derivedBackup.totalTrades ?? null);
    fill("netProfit", derivedBackup.netProfit ?? null);
    fill("grossProfit", derivedBackup.grossProfit ?? null);
    fill("grossLoss", derivedBackup.grossLoss ?? null);
    fill("profitFactor", derivedBackup.profitFactor ?? null);
    fill("expectedPayoff", derivedBackup.expectedPayoff ?? null);
    fill("winRate", derivedBackup.winRate ?? null);
  }
  if (!fromSummary.foundAny && trades.length === 0) {
    throw new BacktestParseError("No MT5 summary metrics or Deals table could be found in this HTML report.");
  }
  if (fromSummary.foundAny && metrics.totalTrades !== null && trades.length > 0 && trades.length !== metrics.totalTrades) {
    warnings.push(
      `The report summary states ${metrics.totalTrades} trades, while ${trades.length} closing deals were parsed. Summary values are shown; trade rows are preserved as parsed.`,
    );
  }
  // Derived or partial summaries cannot supply Sharpe reliably.
  if (metrics.sharpeRatio === null && !fromSummary.foundAny) {
    warnings.push("Sharpe ratio is not available because the report summary was not found.");
  }

  const equityCurve = buildEquityCurve(trades, metrics.initialDeposit, metrics.periodStart);
  if (trades.length > 0 && equityCurve.length === 0) {
    warnings.push("Trade rows have no usable close timestamps, so no equity curve could be built.");
  }

  return {
    sourceFormat: "mt5_html",
    sourceFilename: filename,
    metrics: { ...metrics, extras: extraSummaryValues(summary) },
    trades,
    equityCurve,
    warnings,
    derivedFields,
  };
}

function rowValue(row: Record<string, unknown>, ...aliases: string[]): unknown {
  for (const alias of aliases) {
    if (row[alias] !== undefined && row[alias] !== null && row[alias] !== "") return row[alias];
  }
  return null;
}

function parseCsvRows(csv: string): { rows: Array<Record<string, unknown>>; headers: string[] } {
  const parsed = Papa.parse<Record<string, unknown>>(csv.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => normalizeHeader(h),
  });
  const headers = (parsed.meta.fields ?? []).filter(Boolean);
  if (parsed.data.length === 0 && parsed.errors.length > 0) {
    throw new BacktestParseError(`CSV could not be parsed: ${parsed.errors[0]?.message ?? "invalid format"}.`);
  }
  return { rows: parsed.data, headers };
}

export function parseCsvReport(csv: string, filename = "report.csv"): ParsedBacktest {
  const { rows, headers } = parseCsvRows(csv);
  if (headers.length === 0) throw new BacktestParseError("The CSV file has no header row.");
  if (rows.length === 0) throw new BacktestParseError("The CSV file has no data rows.");

  const isDeals = headers.includes("deal") && headers.includes("direction") && headers.includes("profit");
  const isTrades =
    headers.includes("profit") || headers.includes("netprofit")
      ? headers.some((h) => ["opentime", "closetime", "openprice", "closeprice", "ticket", "position", "positionid"].includes(h))
      : false;

  const warnings: string[] = [];

  if (isDeals) {
    const trades: ParsedBacktestTrade[] = [];
    let skipped = 0;
    for (const row of rows) {
      const dir = normalizeDirection(rowValue(row, "direction", "entry"));
      if (!["out", "out_by", "inout"].includes(dir)) {
        skipped += 1;
        continue;
      }
      const raw: Record<string, unknown> = {};
      for (const h of headers) raw[h] = row[h] ?? null;
      trades.push(
        makeClosingTrade({
          ticket: rowValue(row, "deal", "ticket", "id"),
          symbol: rowValue(row, "symbol", "instrument"),
          side: rowValue(row, "type", "side"),
          volume: rowValue(row, "volume", "lots", "size"),
          closeTime: rowValue(row, "time", "closetime", "date"),
          price: rowValue(row, "price", "closeprice"),
          profit: rowValue(row, "profit"),
          commission: rowValue(row, "commission"),
          swap: rowValue(row, "swap"),
          fee: rowValue(row, "fee"),
          raw,
        }),
      );
    }
    if (trades.length === 0) throw new BacktestParseError("No closing deals were found in this MT5 deals CSV.");
    if (skipped > 0) warnings.push(`${skipped} opening/non-closing deal rows were excluded from the trade distribution.`);
    return finalizeCsv("csv_deals", filename, trades, { initialDeposit: null, periodStart: null }, warnings);
  }

  if (isTrades) {
    const trades: ParsedBacktestTrade[] = [];
    let skipped = 0;
    for (const row of rows) {
      const profit = parseLooseNumber(rowValue(row, "profit", "grossprofit"));
      const net = parseLooseNumber(rowValue(row, "netprofit", "netpl", "pnl"));
      const commission = parseLooseNumber(rowValue(row, "commission")) ?? 0;
      const swap = parseLooseNumber(rowValue(row, "swap")) ?? 0;
      const fee = parseLooseNumber(rowValue(row, "fee")) ?? 0;
      if (profit === null && net === null) {
        skipped += 1;
        continue;
      }
      const gross = profit ?? net ?? 0;
      const ticket = parseLooseNumber(rowValue(row, "ticket", "position", "positionid", "id", "order"));
      const raw: Record<string, unknown> = {};
      for (const h of headers) raw[h] = row[h] ?? null;
      trades.push({
        ticket: ticket === null ? null : Math.trunc(ticket),
        symbol: asString(rowValue(row, "symbol", "instrument", "pair")),
        side: asString(rowValue(row, "side", "type", "direction"))?.toLowerCase() ?? null,
        volume: parseLooseNumber(rowValue(row, "volume", "lots", "size")),
        openTime: parseMt5Date(rowValue(row, "opentime", "open", "entrytime")),
        closeTime: parseMt5Date(rowValue(row, "closetime", "close", "exittime", "time")),
        openPrice: parseLooseNumber(rowValue(row, "openprice", "entryprice")),
        closePrice: parseLooseNumber(rowValue(row, "closeprice", "exitprice", "price")),
        profit: gross,
        commission,
        swap,
        netProfit: net ?? gross + commission + swap + fee,
        raw,
      });
    }
    if (trades.length === 0) throw new BacktestParseError("No trade rows with a profit or net P/L value were found.");
    if (skipped > 0) warnings.push(`${skipped} rows without a numeric profit or net P/L were skipped.`);
    const initialDeposit = parseLooseNumber(rowValue(rows[0]!, "initialdeposit", "deposit", "startingbalance"));
    const currency = asString(rowValue(rows[0]!, "currency", "accountcurrency"))?.toUpperCase() ?? null;
    return finalizeCsv("csv_trades", filename, trades, { initialDeposit, periodStart: null, currency }, warnings);
  }

  throw new BacktestParseError(
    "CSV format not recognised. Use an MT5 Deals CSV (with Deal, Direction, Profit columns) or a trade CSV with one closed trade per row (profit/net_profit plus open/close time or ticket columns).",
  );
}

function finalizeCsv(
  sourceFormat: "csv_trades" | "csv_deals",
  filename: string,
  trades: ParsedBacktestTrade[],
  options: { initialDeposit: number | null; periodStart: string | null; currency?: string | null },
  warnings: string[],
): ParsedBacktest {
  const derived = buildDerivedSummary(trades);
  const sortedTimes = trades.map((t) => t.closeTime).filter((t): t is string => !!t).sort();
  const metrics: ParsedBacktestMetrics = {
    netProfit: derived.netProfit,
    grossProfit: derived.grossProfit,
    grossLoss: derived.grossLoss,
    profitFactor: derived.profitFactor,
    expectedPayoff: derived.expectedPayoff,
    winRate: derived.winRate,
    maxDrawdownAbs: null,
    maxDrawdownPct: null,
    recoveryFactor: null,
    sharpeRatio: null,
    totalTrades: derived.totalTrades,
    initialDeposit: options.initialDeposit,
    currency: options.currency ?? null,
    symbol: trades.find((t) => t.symbol)?.symbol ?? null,
    timeframe: null,
    periodStart: options.periodStart ?? sortedTimes[0] ?? null,
    periodEnd: sortedTimes[sortedTimes.length - 1] ?? null,
    extras: {},
  };

  const equityCurve = buildEquityCurve(trades, metrics.initialDeposit, metrics.periodStart);
  if (metrics.initialDeposit !== null && trades.length > 0) {
    const curveDd = maxDrawdownFromCurve(equityCurve);
    metrics.maxDrawdownAbs = curveDd.abs;
    metrics.maxDrawdownPct = curveDd.pct;
    metrics.recoveryFactor = curveDd.abs > 0 && metrics.netProfit !== null ? metrics.netProfit / curveDd.abs : null;
  }
  if (metrics.initialDeposit === null) {
    warnings.push("Initial deposit was not present in the CSV, so drawdown percentage and recovery factor are not available.");
  }
  return {
    sourceFormat,
    sourceFilename: filename,
    metrics,
    trades,
    equityCurve,
    warnings,
    derivedFields: ["netProfit", "grossProfit", "grossLoss", "profitFactor", "expectedPayoff", "winRate", "totalTrades"],
  };
}

export function maxDrawdownFromCurve(points: Array<{ time: string; value: number }>): { abs: number; pct: number | null } {
  let peak = -Infinity;
  let maxAbs = 0;
  let maxPct: number | null = null;
  for (const point of points) {
    if (point.value > peak) peak = point.value;
    const dd = Math.max(0, peak - point.value);
    if (dd > maxAbs) {
      maxAbs = dd;
      maxPct = peak > 0 ? (dd / peak) * 100 : null;
    }
  }
  return { abs: maxAbs, pct: maxPct };
}

export function parseBacktestFile(content: string, filename: string): ParsedBacktest {
  const lower = filename.toLowerCase();
  const trimmed = content.trimStart();
  if (lower.endsWith(".html") || lower.endsWith(".htm") || trimmed.startsWith("<")) {
    return parseMt5HtmlReport(content, filename);
  }
  return parseCsvReport(content, filename);
}

export function sha256Hex(value: string): Promise<string> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)).then((digest) =>
    Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
}
