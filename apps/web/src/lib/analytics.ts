/**
 * Central Mag3Lab analytics engine.
 *
 * Definitions (kept consistent across every page and API):
 * - A "trade" is all trade deals that share (account_id, position_id > 0).
 *   Balance/credit/charge/correction/bonus deals are cash flows and are NOT trades.
 * - A trade is closed when it has at least one closing deal (out, out_by, inout)
 *   and its position is not in the supplied open-position ticket set. If no open
 *   set is supplied, closing volume >= opening volume is used.
 * - Trade net P/L = profit + commission + swap + fee summed over ALL deals of the
 *   position (including commission charged on the opening deal). Partial closes
 *   are aggregated into the one trade; they are never counted as separate trades.
 * - Win rate = winning trades / total closed trades (net > 0 / all closed).
 * - Gross loss is a positive magnitude. Net profit = gross profit - gross loss.
 * - Profit factor = gross profit / gross loss. If there are no losing trades it
 *   is undefined (null), never Infinity.
 * - Max drawdown for a strategy is peak-to-trough of cumulative net P/L.
 *   Percentage drawdown is undefined there and only meaningful for account equity.
 */

export const EPSILON = 1e-9;

export type DealEntry = "in" | "out" | "inout" | "out_by" | "unknown";

export interface DealInput {
  account_id: string;
  ticket: number | string;
  position_id: number | string;
  symbol: string | null;
  deal_type: string;
  entry_type: string;
  volume: number | string;
  price?: number | string;
  profit: number | string;
  commission?: number | string | null;
  swap?: number | string | null;
  fee?: number | string | null;
  magic: number | string;
  comment?: string | null;
  executed_at: string;
}

export interface Trade {
  key: string;
  accountId: string;
  positionId: number;
  magic: number;
  symbol: string;
  side: "buy" | "sell" | "unknown";
  volume: number;
  openTime: string;
  closeTime: string;
  deals: DealInput[];
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  netProfit: number;
  isClosed: boolean;
}

export interface TradeSummary {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakEvenTrades: number;
  winRate: number | null;
  grossProfit: number;
  grossLoss: number;
  netProfit: number;
  profitFactor: number | null;
  expectancy: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  maxDrawdownAbs: number;
  maxDrawdownPct: number | null;
  recoveryFactor: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  averageHoldingMinutes: number | null;
  tradesPerWeek: number | null;
  totalCommission: number;
  totalSwap: number;
  totalFees: number;
}

export interface AssignmentLike {
  id: string;
  strategy_id: string;
  strategy_version_id: string | null;
  account_id: string | null;
  magic_number: number | string | null;
  symbol: string | null;
  comment_pattern: string | null;
  priority: number;
  is_active: boolean;
}

export interface StrategyResolution {
  strategyId: string | null;
  strategyVersionId: string | null;
  assignmentId: string | null;
  label: string;
}

export interface SnapshotInput {
  captured_at: string;
  balance: number | string;
  equity: number | string;
  profit?: number | string;
}

export interface DrawdownSeriesPoint {
  time: string;
  balance: number;
  equity: number;
  peakEquity: number;
  peakBalance: number;
  drawdownAbs: number;
  drawdownPct: number;
  balanceDrawdownAbs: number;
  balanceDrawdownPct: number;
  underwaterPct: number;
}

export interface DrawdownEpisode {
  id: string;
  peakAt: string;
  peakEquity: number;
  troughAt: string;
  troughEquity: number;
  recoveryAt: string | null;
  recovered: boolean;
  drawdownAbs: number;
  drawdownPct: number;
  durationSeconds: number;
  recoverySeconds: number | null;
  totalSeconds: number;
}

export interface DrawdownAnalysis {
  summary: {
    from: string | null;
    to: string | null;
    snapshotCount: number;
    peakEquity: number | null;
    peakEquityAt: string | null;
    currentEquity: number | null;
    currentDrawdownAbs: number;
    currentDrawdownPct: number;
    largestDrawdownAbs: number;
    largestDrawdownPct: number;
    largestPeakAt: string | null;
    largestTroughAt: string | null;
    largestRecoveryAt: string | null;
    balancePeak: number | null;
    balancePeakAt: string | null;
    currentBalance: number | null;
    balanceDrawdownAbs: number;
    balanceDrawdownPct: number;
  };
  series: DrawdownSeriesPoint[];
  episodes: DrawdownEpisode[];
}

function toNum(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeEntry(entry: unknown): DealEntry {
  const value = String(entry ?? "").toLowerCase();
  if (value === "in" || value === "out" || value === "inout" || value === "out_by") return value;
  return "unknown";
}

const CASH_FLOW_TYPES = new Set(["balance", "credit", "charge", "correction", "bonus"]);

export function isTradeDeal(deal: Pick<DealInput, "position_id" | "deal_type">): boolean {
  const positionId = toNum(deal.position_id, 0);
  if (positionId <= 0) return false;
  return !CASH_FLOW_TYPES.has(String(deal.deal_type ?? "").toLowerCase());
}

/**
 * Group raw MT5 deals into trades. Returns both open and closed trades; use
 * buildClosedTrades when only closed trades are needed.
 */
export function buildTrades(deals: DealInput[], openPositionTickets?: Set<number> | number[]): Trade[] {
  const openSet =
    openPositionTickets === undefined
      ? undefined
      : openPositionTickets instanceof Set
        ? openPositionTickets
        : new Set(openPositionTickets.map((t) => Number(t)));

  const groups = new Map<string, DealInput[]>();
  for (const deal of deals) {
    if (!isTradeDeal(deal)) continue;
    const positionId = Math.trunc(toNum(deal.position_id, 0));
    const key = `${deal.account_id}:${positionId}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(deal);
    else groups.set(key, [deal]);
  }

  const trades: Trade[] = [];
  for (const [key, group] of groups) {
    const sorted = [...group].sort(
      (a, b) => toMs(a.executed_at) - toMs(b.executed_at) || toNum(a.ticket) - toNum(b.ticket),
    );
    const first = sorted[0]!;
    const positionId = Math.trunc(toNum(first.position_id, 0));
    const opening = sorted.filter((d) => normalizeEntry(d.entry_type) === "in");
    const closing = sorted.filter((d) => ["out", "out_by", "inout"].includes(normalizeEntry(d.entry_type)));

    const entrySideDeal = opening.find((d) => ["buy", "sell"].includes(String(d.deal_type).toLowerCase()));
    const anySideDeal = sorted.find((d) => ["buy", "sell"].includes(String(d.deal_type).toLowerCase()));
    const side = String(entrySideDeal?.deal_type ?? anySideDeal?.deal_type ?? "").toLowerCase();

    const magicSource = opening[0] ?? sorted[0]!;
    const symbol = sorted.find((d) => !!d.symbol)?.symbol ?? "";

    let profit = 0;
    let commission = 0;
    let swap = 0;
    let fee = 0;
    for (const d of sorted) {
      profit += toNum(d.profit);
      commission += toNum(d.commission);
      swap += toNum(d.swap);
      fee += toNum(d.fee);
    }

    const entryVolume = opening.reduce((sum, d) => sum + toNum(d.volume), 0) +
      sorted.filter((d) => normalizeEntry(d.entry_type) === "inout").reduce((sum, d) => sum + toNum(d.volume), 0);
    const closingVolume = closing.reduce((sum, d) => sum + toNum(d.volume), 0);
    const volume = entryVolume > 0 ? entryVolume : closingVolume;

    const openTime = (opening[0] ?? sorted[0]!).executed_at;
    const closeTime = (closing.length > 0 ? closing[closing.length - 1]! : sorted[sorted.length - 1]!).executed_at;

    const closedByPresence = openSet ? !openSet.has(positionId) : true;
    const closedByVolume = closing.length > 0 && closingVolume + EPSILON >= entryVolume;
    const isClosed = closing.length > 0 && closedByPresence && (openSet ? true : closedByVolume);

    trades.push({
      key,
      accountId: first.account_id,
      positionId,
      magic: Math.trunc(toNum(magicSource.magic, 0)),
      symbol,
      side: side === "buy" || side === "sell" ? side : "unknown",
      volume,
      openTime,
      closeTime,
      deals: sorted,
      profit,
      commission,
      swap,
      fee,
      netProfit: profit + commission + swap + fee,
      isClosed,
    });
  }

  return trades.sort((a, b) => toMs(a.closeTime) - toMs(b.closeTime) || a.positionId - b.positionId);
}

export function buildClosedTrades(deals: DealInput[], openPositionTickets?: Set<number> | number[]): Trade[] {
  return buildTrades(deals, openPositionTickets).filter((t) => t.isClosed);
}

function selectString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/**
 * Resolve the active strategy assignment for a trade. Returns null for
 * Unassigned. Manual trades (magic 0) only match if explicitly mapped.
 */
export function resolveStrategyAssignment(
  trade: Pick<Trade, "accountId" | "magic" | "symbol" | "deals">,
  assignments: AssignmentLike[],
): AssignmentLike | null {
  const comment = trade.deals
    .map((d) => selectString(d.comment))
    .filter((v): v is string => !!v)
    .join(" ");

  const ordered = assignments
    .filter((a) => a.is_active)
    .slice()
    .sort((a, b) => toNum(b.priority) - toNum(a.priority));

  for (const a of ordered) {
    if (a.account_id && a.account_id !== trade.accountId) continue;
    const symbolScope = selectString(a.symbol);
    if (symbolScope && symbolScope.toUpperCase() !== trade.symbol.toUpperCase()) continue;

    const magic = a.magic_number === null || a.magic_number === undefined ? null : Math.trunc(toNum(a.magic_number, 0));
    if (magic !== null) {
      if (magic !== Math.trunc(trade.magic)) continue;
    }

    const pattern = selectString(a.comment_pattern);
    if (pattern) {
      if (!comment) continue;
      let matched = false;
      try {
        matched = new RegExp(pattern, "i").test(comment);
      } catch {
        matched = comment.toLowerCase().includes(pattern.toLowerCase());
      }
      if (!matched) continue;
    } else if (magic === null) {
      // Comment-only assignments require a pattern; without one they cannot match.
      continue;
    }

    return a;
  }
  return null;
}

export function resolveStrategy(
  trade: Pick<Trade, "accountId" | "magic" | "symbol" | "deals">,
  assignments: AssignmentLike[],
): StrategyResolution {
  const match = resolveStrategyAssignment(trade, assignments);
  if (!match) {
    return { strategyId: null, strategyVersionId: null, assignmentId: null, label: "Unassigned" };
  }
  return {
    strategyId: match.strategy_id,
    strategyVersionId: match.strategy_version_id,
    assignmentId: match.id,
    label: "Assigned",
  };
}

/** UTC trading-session label for a timestamp. */
export function sessionOf(iso: string): "Asia" | "London" | "London / New York" | "New York" | "Late" {
  const d = new Date(iso);
  const hour = Number.isFinite(d.getTime()) ? d.getUTCHours() : 0;
  if (hour < 7) return "Asia";
  if (hour < 12) return "London";
  if (hour < 16) return "London / New York";
  if (hour < 21) return "New York";
  return "Late";
}

export function summarizeTrades(trades: Trade[]): TradeSummary {
  const closed = trades.filter((t) => t.isClosed).slice().sort((a, b) => toMs(a.closeTime) - toMs(b.closeTime));
  const totalTrades = closed.length;

  let winningTrades = 0;
  let losingTrades = 0;
  let breakEvenTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netProfit = 0;
  let totalCommission = 0;
  let totalSwap = 0;
  let totalFees = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  let currentWins = 0;
  let currentLosses = 0;
  let peakEquity = 0;
  let maxDrawdownAbs = 0;
  let cumulative = 0;
  let holdingSumMs = 0;
  let holdingCount = 0;

  for (const trade of closed) {
    const net = trade.netProfit;
    netProfit += net;
    totalCommission += trade.commission;
    totalSwap += trade.swap;
    totalFees += trade.fee;

    if (net > EPSILON) {
      winningTrades += 1;
      grossProfit += net;
      currentWins += 1;
      currentLosses = 0;
    } else if (net < -EPSILON) {
      losingTrades += 1;
      grossLoss += -net;
      currentLosses += 1;
      currentWins = 0;
    } else {
      breakEvenTrades += 1;
      currentWins = 0;
      currentLosses = 0;
    }
    maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWins);
    maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLosses);

    cumulative += net;
    if (cumulative > peakEquity) peakEquity = cumulative;
    maxDrawdownAbs = Math.max(maxDrawdownAbs, peakEquity - cumulative);

    const holdMs = toMs(trade.closeTime) - toMs(trade.openTime);
    if (holdMs >= 0 && trade.openTime && trade.closeTime) {
      holdingSumMs += holdMs;
      holdingCount += 1;
    }
  }

  let maxConsecutiveWins2 = maxConsecutiveWins;
  let maxConsecutiveLosses2 = maxConsecutiveLosses;

  const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : null;
  const profitFactor = grossLoss > EPSILON ? grossProfit / grossLoss : null;
  const expectancy = totalTrades > 0 ? netProfit / totalTrades : null;
  const averageWin = winningTrades > 0 ? grossProfit / winningTrades : null;
  const averageLoss = losingTrades > 0 ? grossLoss / losingTrades : null;
  const recoveryFactor = maxDrawdownAbs > EPSILON ? netProfit / maxDrawdownAbs : null;

  let tradesPerWeek: number | null = null;
  if (totalTrades > 0) {
    const openTimes = closed.map((t) => toMs(t.openTime)).filter((ms) => ms > 0);
    const firstOpen = openTimes.length > 0 ? Math.min(...openTimes) : Number.NaN;
    const lastClose = Math.max(...closed.map((t) => toMs(t.closeTime)));
    if (Number.isFinite(firstOpen) && Number.isFinite(lastClose)) {
      // Use the observed open-to-close span, with a one-hour floor so a tiny
      // sample cannot produce an infinite rate.
      const spanDays = Math.max((lastClose - firstOpen) / 86_400_000, 1 / 24);
      tradesPerWeek = totalTrades / (spanDays / 7);
    }
  }

  return {
    totalTrades,
    winningTrades,
    losingTrades,
    breakEvenTrades,
    winRate,
    grossProfit,
    grossLoss,
    netProfit,
    profitFactor,
    expectancy,
    averageWin,
    averageLoss,
    maxDrawdownAbs,
    maxDrawdownPct: null,
    recoveryFactor,
    maxConsecutiveWins: maxConsecutiveWins2,
    maxConsecutiveLosses: maxConsecutiveLosses2,
    averageHoldingMinutes: holdingCount > 0 ? holdingSumMs / holdingCount / 60_000 : null,
    tradesPerWeek,
    totalCommission,
    totalSwap,
    totalFees,
  };
}

export interface TradeFilters {
  from?: string | null;
  to?: string | null;
  symbols?: string[];
  positionIds?: number[];
}

export function filterTrades(trades: Trade[], filters: TradeFilters): Trade[] {
  const fromMs = filters.from ? toMs(filters.from) : null;
  const toMsValue = filters.to ? toMs(filters.to) : null;
  const symbols = filters.symbols && filters.symbols.length > 0 ? new Set(filters.symbols.map((s) => s.toUpperCase())) : null;
  const positions = filters.positionIds ? new Set(filters.positionIds) : null;

  return trades.filter((t) => {
    if (!t.isClosed) return false;
    const closeMs = toMs(t.closeTime);
    if (fromMs !== null && closeMs < fromMs) return false;
    if (toMsValue !== null && closeMs > toMsValue) return false;
    if (symbols && !symbols.has(t.symbol.toUpperCase())) return false;
    if (positions && !positions.has(t.positionId)) return false;
    return true;
  });
}

/** Net P/L for trades closed since the start of the current UTC day/week/month. */
export function periodPerformance(trades: Trade[], now: Date = new Date()): {
  daily: number;
  weekly: number;
  monthly: number;
  dailyTrades: number;
  weeklyTrades: number;
  monthlyTrades: number;
} {
  const nowMs = now.getTime();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const weekDay = (now.getUTCDay() + 6) % 7; // Monday = 0
  const weekStart = dayStart - weekDay * 86_400_000;
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

  const result = { daily: 0, weekly: 0, monthly: 0, dailyTrades: 0, weeklyTrades: 0, monthlyTrades: 0 };
  for (const t of trades) {
    if (!t.isClosed) continue;
    const close = toMs(t.closeTime);
    // Only trades already closed at `now` count toward any period.
    if (close < monthStart || close > nowMs) continue;
    result.monthly += t.netProfit;
    result.monthlyTrades += 1;
    if (close >= weekStart) {
      result.weekly += t.netProfit;
      result.weeklyTrades += 1;
    }
    if (close >= dayStart) {
      result.daily += t.netProfit;
      result.dailyTrades += 1;
    }
  }
  return result;
}

/** Consecutive losing closed trades at the end of the chronological trade list. */
export function trailingLossStreak(trades: Trade[]): number {
  const closed = trades
    .filter((t) => t.isClosed)
    .slice()
    .sort((a, b) => toMs(a.closeTime) - toMs(b.closeTime));
  let streak = 0;
  for (let i = closed.length - 1; i >= 0; i -= 1) {
    if (closed[i]!.netProfit < -EPSILON) streak += 1;
    else break;
  }
  return streak;
}

/**
 * Account drawdown relative to the running equity peak of the supplied snapshot
 * history. The first snapshot is the initial reference peak; deposits and the
 * original account capital are never treated as the drawdown peak.
 */
export function computeAccountDrawdown(snapshots: SnapshotInput[]): DrawdownAnalysis {
  const rows = snapshots
    .map((s, index) => ({
      time: s.captured_at,
      ms: toMs(s.captured_at),
      index,
      balance: toNum(s.balance),
      equity: toNum(s.equity),
    }))
    .filter((s) => s.ms > 0)
    .sort((a, b) => a.ms - b.ms || a.index - b.index);

  const empty: DrawdownAnalysis = {
    summary: {
      from: null,
      to: null,
      snapshotCount: 0,
      peakEquity: null,
      peakEquityAt: null,
      currentEquity: null,
      currentDrawdownAbs: 0,
      currentDrawdownPct: 0,
      largestDrawdownAbs: 0,
      largestDrawdownPct: 0,
      largestPeakAt: null,
      largestTroughAt: null,
      largestRecoveryAt: null,
      balancePeak: null,
      balancePeakAt: null,
      currentBalance: null,
      balanceDrawdownAbs: 0,
      balanceDrawdownPct: 0,
    },
    series: [],
    episodes: [],
  };
  if (rows.length === 0) return empty;

  const series: DrawdownSeriesPoint[] = [];
  const episodes: DrawdownEpisode[] = [];

  let peakEquity = rows[0]!.equity;
  let peakAt = rows[0]!.time;
  let peakBalance = rows[0]!.balance;
  let balancePeakAt = rows[0]!.time;

  interface OpenEpisode {
    peakAt: string;
    peakEquity: number;
    troughAt: string;
    troughEquity: number;
    troughDdAbs: number;
    troughDdPct: number;
    open: boolean;
  }
  let current: OpenEpisode | null = null;

  const closeEpisode = (ep: OpenEpisode, recoveryAt: string | null, lastTime: string) => {
    const end = recoveryAt ?? lastTime;
    const troughMs = toMs(ep.troughAt);
    episodes.push({
      id: `dd-${episodes.length + 1}`,
      peakAt: ep.peakAt,
      peakEquity: ep.peakEquity,
      troughAt: ep.troughAt,
      troughEquity: ep.troughEquity,
      recoveryAt,
      recovered: recoveryAt !== null,
      drawdownAbs: ep.troughDdAbs,
      drawdownPct: ep.troughDdPct,
      durationSeconds: Math.max(0, (troughMs - toMs(ep.peakAt)) / 1000),
      recoverySeconds: recoveryAt ? Math.max(0, (toMs(recoveryAt) - troughMs) / 1000) : null,
      totalSeconds: Math.max(0, (toMs(end) - toMs(ep.peakAt)) / 1000),
    });
  };

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const isLast = i === rows.length - 1;

    if (row.balance > peakBalance) {
      peakBalance = row.balance;
      balancePeakAt = row.time;
    }

    if (current) {
      if (row.equity + EPSILON >= current.peakEquity) {
        // Recovered to (or above) the episode peak; close the episode at this time.
        closeEpisode(current, row.time, row.time);
        current = null;
        if (row.equity > peakEquity) {
          peakEquity = row.equity;
          peakAt = row.time;
        }
      } else {
        const ddAbs = current.peakEquity - row.equity;
        const ddPct = current.peakEquity > 0 ? (ddAbs / current.peakEquity) * 100 : 0;
        if (ddAbs > current.troughDdAbs) {
          current.troughAt = row.time;
          current.troughEquity = row.equity;
          current.troughDdAbs = ddAbs;
          current.troughDdPct = ddPct;
        }
      }
    } else if (row.equity + EPSILON >= peakEquity) {
      if (row.equity > peakEquity) {
        peakEquity = row.equity;
        peakAt = row.time;
      }
    } else {
      const ddAbs = peakEquity - row.equity;
      const ddPct = peakEquity > 0 ? (ddAbs / peakEquity) * 100 : 0;
      current = {
        peakAt,
        peakEquity,
        troughAt: row.time,
        troughEquity: row.equity,
        troughDdAbs: ddAbs,
        troughDdPct: ddPct,
        open: true,
      };
    }

    const drawdownAbs = Math.max(0, peakEquity - row.equity);
    const drawdownPct = peakEquity > 0 ? (drawdownAbs / peakEquity) * 100 : 0;
    const balanceDrawdownAbs = Math.max(0, peakBalance - row.balance);
    const balanceDrawdownPct = peakBalance > 0 ? (balanceDrawdownAbs / peakBalance) * 100 : 0;

    series.push({
      time: row.time,
      balance: row.balance,
      equity: row.equity,
      peakEquity,
      peakBalance,
      drawdownAbs,
      drawdownPct,
      balanceDrawdownAbs,
      balanceDrawdownPct,
      underwaterPct: -drawdownPct,
    });

    if (isLast && current) {
      closeEpisode(current, null, row.time);
      current = null;
    }
  }

  const last = rows[rows.length - 1]!;
  const largest = episodes.reduce<DrawdownEpisode | null>((best, ep) => {
    if (!best) return ep;
    if (ep.drawdownPct > best.drawdownPct) return ep;
    if (Math.abs(ep.drawdownPct - best.drawdownPct) <= EPSILON && ep.drawdownAbs > best.drawdownAbs) return ep;
    return best;
  }, null);

  return {
    summary: {
      from: rows[0]!.time,
      to: last.time,
      snapshotCount: rows.length,
      peakEquity,
      peakEquityAt: peakAt,
      currentEquity: last.equity,
      currentDrawdownAbs: Math.max(0, peakEquity - last.equity),
      currentDrawdownPct: peakEquity > 0 ? (Math.max(0, peakEquity - last.equity) / peakEquity) * 100 : 0,
      largestDrawdownAbs: largest?.drawdownAbs ?? 0,
      largestDrawdownPct: largest?.drawdownPct ?? 0,
      largestPeakAt: largest?.peakAt ?? null,
      largestTroughAt: largest?.troughAt ?? null,
      largestRecoveryAt: largest?.recoveryAt ?? null,
      balancePeak: peakBalance,
      balancePeakAt,
      currentBalance: last.balance,
      balanceDrawdownAbs: Math.max(0, peakBalance - last.balance),
      balanceDrawdownPct: peakBalance > 0 ? (Math.max(0, peakBalance - last.balance) / peakBalance) * 100 : 0,
    },
    series,
    episodes,
  };
}

/** Downsample a chart series while always keeping the first and last point. */
export function downsampleSeries<T>(points: T[], maxPoints: number): T[] {
  if (maxPoints <= 1 || points.length <= maxPoints) return points;
  const out: T[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  let lastIndex = -1;
  for (let i = 0; i < maxPoints; i += 1) {
    const index = Math.round(i * step);
    if (index !== lastIndex) {
      out.push(points[index]!);
      lastIndex = index;
    }
  }
  return out;
}

/** Format an MT5 server timestamp converted by the collector into ISO UTC. */
export function normalizeDealRows(rows: Array<Record<string, unknown>>): DealInput[] {
  return rows.map((r) => ({
    account_id: String(r.account_id ?? ""),
    ticket: toNum(r.ticket),
    position_id: toNum(r.position_id),
    symbol: (r.symbol as string | null) ?? null,
    deal_type: String(r.deal_type ?? ""),
    entry_type: String(r.entry_type ?? "unknown"),
    volume: toNum(r.volume),
    price: toNum(r.price),
    profit: toNum(r.profit),
    commission: toNum(r.commission),
    swap: toNum(r.swap),
    fee: toNum(r.fee),
    magic: toNum(r.magic),
    comment: (r.comment as string | null) ?? null,
    executed_at: String(r.executed_at ?? ""),
  }));
}
