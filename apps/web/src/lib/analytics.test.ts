import { describe, expect, it } from "vitest";
import {
  buildClosedTrades,
  buildTrades,
  computeAccountDrawdown,
  filterTrades,
  periodPerformance,
  resolveStrategyAssignment,
  sessionOf,
  summarizeTrades,
  trailingLossStreak,
  type DealInput,
} from "./analytics";

const A = "11111111-1111-4111-8111-111111111111";
const ACC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let ticket = 100;
function deal(overrides: Partial<DealInput> & { position_id: number; entry_type: string; profit?: number }): DealInput {
  ticket += 1;
  const { position_id, entry_type, ...rest } = overrides;
  return {
    account_id: ACC,
    ticket,
    symbol: "EURUSD",
    deal_type: entry_type === "in" ? "buy" : "sell",
    volume: 1,
    price: 1.1,
    profit: 0,
    commission: 0,
    swap: 0,
    fee: 0,
    magic: 0,
    comment: null,
    executed_at: "2026-01-01T10:00:00.000Z",
    ...rest,
    position_id,
    entry_type,
  };
}

describe("trade grouping and partial closes", () => {
  it("groups entry and multiple partial-close deals into one trade", () => {
    const deals: DealInput[] = [
      deal({ position_id: 1, entry_type: "in", volume: 2, commission: -1, executed_at: "2026-01-01T10:00:00Z" }),
      deal({ position_id: 1, entry_type: "out", volume: 1, profit: 10, commission: -0.5, executed_at: "2026-01-01T11:00:00Z" }),
      deal({ position_id: 1, entry_type: "out", volume: 1, profit: 5, swap: -0.25, fee: -0.1, executed_at: "2026-01-01T12:00:00Z" }),
    ];
    const closed = buildClosedTrades(deals);
    expect(closed).toHaveLength(1);
    const trade = closed[0]!;
    expect(trade.volume).toBe(2);
    expect(trade.profit).toBe(15);
    expect(trade.commission).toBe(-1.5);
    expect(trade.swap).toBe(-0.25);
    expect(trade.fee).toBe(-0.1);
    expect(trade.netProfit).toBeCloseTo(13.15, 8);
    expect(trade.openTime).toBe("2026-01-01T10:00:00Z");
    expect(trade.closeTime).toBe("2026-01-01T12:00:00Z");
  });

  it("does not count a partially closed still-open position as a closed trade", () => {
    const deals: DealInput[] = [
      deal({ position_id: 1, entry_type: "in", volume: 2 }),
      deal({ position_id: 1, entry_type: "out", volume: 1, profit: 5 }),
      deal({ position_id: 2, entry_type: "in", volume: 1 }),
      deal({ position_id: 2, entry_type: "out", volume: 1, profit: -2 }),
    ];
    const trades = buildTrades(deals, new Set([1]));
    expect(trades).toHaveLength(2);
    expect(trades.find((t) => t.positionId === 1)?.isClosed).toBe(false);
    expect(buildClosedTrades(deals, new Set([1])).map((t) => t.positionId)).toEqual([2]);
  });

  it("excludes balance, credit and other cash-flow deals", () => {
    const deals: DealInput[] = [
      deal({ position_id: 0, entry_type: "in", deal_type: "balance", profit: 1000 }),
      deal({ position_id: 0, entry_type: "in", deal_type: "credit", profit: 50 }),
      deal({ position_id: 3, entry_type: "in", deal_type: "buy" }),
      deal({ position_id: 3, entry_type: "out", deal_type: "sell", profit: 4 }),
    ];
    const closed = buildClosedTrades(deals);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.netProfit).toBe(4);
  });

  it("uses magic from opening deal and retains comments across the trade", () => {
    const deals: DealInput[] = [
      deal({ position_id: 5, entry_type: "in", magic: 77, comment: "Mag3Fade" }),
      deal({ position_id: 5, entry_type: "out", magic: 77, profit: 1 }),
    ];
    const trade = buildClosedTrades(deals)[0]!;
    expect(trade.magic).toBe(77);
    expect(trade.side).toBe("buy");
  });
});

describe("trade statistics", () => {
  const trades = buildClosedTrades([
    deal({ position_id: 1, entry_type: "in", executed_at: "2026-01-01T10:00:00Z" }),
    deal({ position_id: 1, entry_type: "out", profit: 20, commission: -2, executed_at: "2026-01-01T11:00:00Z" }),
    deal({ position_id: 2, entry_type: "in", executed_at: "2026-01-02T10:00:00Z" }),
    deal({ position_id: 2, entry_type: "out", profit: -10, swap: -1, executed_at: "2026-01-02T12:00:00Z" }),
    deal({ position_id: 3, entry_type: "in", executed_at: "2026-01-03T10:00:00Z" }),
    deal({ position_id: 3, entry_type: "out", profit: 0, executed_at: "2026-01-03T11:00:00Z" }),
    deal({ position_id: 4, entry_type: "in", executed_at: "2026-01-04T10:00:00Z" }),
    deal({ position_id: 4, entry_type: "out", profit: 10, fee: -1, executed_at: "2026-01-04T11:00:00Z" }),
    deal({ position_id: 5, entry_type: "in", executed_at: "2026-01-05T10:00:00Z" }),
    deal({ position_id: 5, entry_type: "out", profit: -5, executed_at: "2026-01-05T11:00:00Z" }),
  ]);

  it("computes net profit, gross profit/loss, win rate and profit factor", () => {
    const s = summarizeTrades(trades);
    expect(s.totalTrades).toBe(5);
    expect(s.winningTrades).toBe(2);
    expect(s.losingTrades).toBe(2);
    expect(s.breakEvenTrades).toBe(1);
    expect(s.grossProfit).toBeCloseTo(27, 8); // 18 + 9
    expect(s.grossLoss).toBeCloseTo(16, 8); // 11 + 5
    expect(s.netProfit).toBeCloseTo(11, 8); // 18 - 11 + 0 + 9 - 5
    expect(s.winRate).toBeCloseTo(40, 8);
    expect(s.profitFactor).toBeCloseTo(27 / 16, 8);
    expect(s.expectancy).toBeCloseTo(11 / 5, 8);
    expect(s.averageWin).toBeCloseTo(13.5, 8);
    expect(s.averageLoss).toBeCloseTo(8, 8);
    expect(s.totalCommission).toBeCloseTo(-2, 8);
    expect(s.totalFees).toBeCloseTo(-1, 8);
  });

  it("computes peak-to-trough trade drawdown and recovery factor", () => {
    // Cumulative: 18, 7, 7, 16, 11. Peak 18 -> trough 7 => DD 11.
    const s = summarizeTrades(trades);
    expect(s.maxDrawdownAbs).toBeCloseTo(11, 8);
    expect(s.recoveryFactor).toBeCloseTo(1, 8);
    expect(s.maxDrawdownPct).toBeNull();
  });

  it("returns null ratios when there are no trades or no losses", () => {
    const empty = summarizeTrades([]);
    expect(empty.profitFactor).toBeNull();
    expect(empty.expectancy).toBeNull();
    expect(empty.winRate).toBeNull();
    expect(empty.totalTrades).toBe(0);

    const onlyWins = summarizeTrades(
      buildClosedTrades([
        deal({ position_id: 10, entry_type: "in" }),
        deal({ position_id: 10, entry_type: "out", profit: 5 }),
      ]),
    );
    expect(onlyWins.profitFactor).toBeNull();
    expect(onlyWins.recoveryFactor).toBeNull();
    expect(onlyWins.winRate).toBe(100);
  });

  it("tracks consecutive wins/losses, holding time and frequency", () => {
    const seq = buildClosedTrades([
      deal({ position_id: 1, entry_type: "in", executed_at: "2026-01-01T00:00:00Z" }),
      deal({ position_id: 1, entry_type: "out", profit: 1, executed_at: "2026-01-01T01:00:00Z" }),
      deal({ position_id: 2, entry_type: "in", executed_at: "2026-01-01T02:00:00Z" }),
      deal({ position_id: 2, entry_type: "out", profit: 1, executed_at: "2026-01-01T03:00:00Z" }),
      deal({ position_id: 3, entry_type: "in", executed_at: "2026-01-01T04:00:00Z" }),
      deal({ position_id: 3, entry_type: "out", profit: -1, executed_at: "2026-01-01T05:00:00Z" }),
      deal({ position_id: 4, entry_type: "in", executed_at: "2026-01-01T06:00:00Z" }),
      deal({ position_id: 4, entry_type: "out", profit: -2, executed_at: "2026-01-01T07:00:00Z" }),
      deal({ position_id: 5, entry_type: "in", executed_at: "2026-01-01T08:00:00Z" }),
      deal({ position_id: 5, entry_type: "out", profit: 3, executed_at: "2026-01-01T09:00:00Z" }),
    ]);
    const s = summarizeTrades(seq);
    expect(s.maxConsecutiveWins).toBe(2);
    expect(s.maxConsecutiveLosses).toBe(2);
    expect(s.averageHoldingMinutes).toBe(60);
    expect(s.tradesPerWeek).toBeCloseTo((5 * 7 * 24) / 9, 6);
    expect(trailingLossStreak(seq)).toBe(0);
  });

  it("filters trades by close time and symbol", () => {
    const filtered = filterTrades(trades, { from: "2026-01-02T00:00:00Z", to: "2026-01-04T23:59:59Z" });
    expect(filtered).toHaveLength(3);
    const none = filterTrades(trades, { symbols: ["GBPUSD"] });
    expect(none).toHaveLength(0);
  });

  it("computes daily, weekly and monthly performance from closed trades up to now", () => {
    // Sunday 4 Jan: only the trades already closed on or before this instant count.
    const p = periodPerformance(trades, new Date("2026-01-04T12:00:00Z"));
    expect(p.daily).toBeCloseTo(9, 8); // 4 Jan trade (the 5 Jan trade is still in the future)
    expect(p.weekly).toBeCloseTo(16, 8); // 18 - 11 + 0 + 9 since Monday 29 Dec
    expect(p.monthly).toBeCloseTo(16, 8);
    expect(p.weeklyTrades).toBe(4);

    // Monday 5 Jan: the week and day reset, but the month keeps the earlier result.
    const next = periodPerformance(trades, new Date("2026-01-05T12:00:00Z"));
    expect(next.daily).toBeCloseTo(-5, 8);
    expect(next.weekly).toBeCloseTo(-5, 8);
    expect(next.monthly).toBeCloseTo(11, 8);
  });
});

describe("strategy assignment", () => {
  const baseTrade = buildClosedTrades([
    deal({ position_id: 1, entry_type: "in", magic: 101, comment: "Mag3Fade v2" }),
    deal({ position_id: 1, entry_type: "out", magic: 101, profit: 1 }),
  ])[0]!;
  const baseAssignment = {
    id: "as1",
    strategy_id: A,
    strategy_version_id: null,
    account_id: null,
    magic_number: 101,
    symbol: null,
    comment_pattern: null,
    priority: 0,
    is_active: true,
  };

  it("maps by magic number and scopes by account and symbol", () => {
    expect(resolveStrategyAssignment(baseTrade, [baseAssignment])?.id).toBe("as1");
    expect(resolveStrategyAssignment(baseTrade, [{ ...baseAssignment, account_id: "other" }])).toBeNull();
    expect(resolveStrategyAssignment(baseTrade, [{ ...baseAssignment, symbol: "GBPUSD" }])).toBeNull();
    expect(resolveStrategyAssignment(baseTrade, [{ ...baseAssignment, symbol: "eurusd" }])?.id).toBe("as1");
  });

  it("does not attribute manual trades (magic 0) or unmatched magics", () => {
    const manual = buildClosedTrades([
      deal({ position_id: 2, entry_type: "in", magic: 0 }),
      deal({ position_id: 2, entry_type: "out", magic: 0, profit: 1 }),
    ])[0]!;
    expect(resolveStrategyAssignment(manual, [baseAssignment])).toBeNull();
    expect(resolveStrategyAssignment({ ...baseTrade, magic: 999 }, [baseAssignment])).toBeNull();
  });

  it("supports comment-only assignments and higher priority override", () => {
    const commentOnly = { ...baseAssignment, id: "as2", magic_number: null, comment_pattern: "Mag3Fade" };
    expect(resolveStrategyAssignment(baseTrade, [commentOnly])?.id).toBe("as2");
    const high = { ...baseAssignment, id: "as3", priority: 10 };
    expect(resolveStrategyAssignment(baseTrade, [baseAssignment, high])?.id).toBe("as3");
  });

  it("requires the comment pattern when both magic and comment are configured", () => {
    const both = { ...baseAssignment, comment_pattern: "does-not-exist" };
    expect(resolveStrategyAssignment(baseTrade, [both])).toBeNull();
  });
});

describe("account drawdown", () => {
  const snapshot = (time: string, equity: number, balance = equity) => ({ captured_at: time, equity, balance });

  it("computes drawdown from running equity peaks, including recovery durations", () => {
    const analysis = computeAccountDrawdown([
      snapshot("2026-01-01T00:00:00Z", 1000),
      snapshot("2026-01-01T01:00:00Z", 1100),
      snapshot("2026-01-01T02:00:00Z", 990), // 10% below 1100
      snapshot("2026-01-01T03:00:00Z", 1045),
      snapshot("2026-01-01T04:00:00Z", 1100), // recovered
      snapshot("2026-01-01T05:00:00Z", 1210),
      snapshot("2026-01-01T06:00:00Z", 1149.5), // 5% below 1210
    ]);
    const s = analysis.summary;
    expect(s.peakEquity).toBe(1210);
    expect(s.currentEquity).toBe(1149.5);
    expect(s.currentDrawdownAbs).toBeCloseTo(60.5, 8);
    expect(s.currentDrawdownPct).toBeCloseTo(5, 8);
    expect(s.largestDrawdownAbs).toBeCloseTo(110, 8);
    expect(s.largestDrawdownPct).toBeCloseTo(10, 8);
    expect(analysis.episodes).toHaveLength(2);

    const first = analysis.episodes[0]!;
    expect(first.peakEquity).toBe(1100);
    expect(first.troughEquity).toBe(990);
    expect(first.recovered).toBe(true);
    expect(first.durationSeconds).toBe(3600);
    expect(first.recoverySeconds).toBe(7200);
    const second = analysis.episodes[1]!;
    expect(second.recovered).toBe(false);
    expect(second.recoveryAt).toBeNull();
    expect(analysis.series[2]!.drawdownPct).toBeCloseTo(10, 8);
  });

  it("tracks balance drawdown separately from equity drawdown", () => {
    const analysis = computeAccountDrawdown([
      snapshot("2026-01-01T00:00:00Z", 1000, 1000),
      snapshot("2026-01-01T01:00:00Z", 1000, 1200),
      snapshot("2026-01-01T02:00:00Z", 900, 1080),
    ]);
    expect(analysis.summary.balancePeak).toBe(1200);
    expect(analysis.summary.balanceDrawdownAbs).toBe(120);
    expect(analysis.summary.balanceDrawdownPct).toBeCloseTo(10, 8);
    expect(analysis.summary.currentDrawdownPct).toBeCloseTo(10, 8);
  });

  it("uses the first snapshot as the initial peak, not original capital", () => {
    const analysis = computeAccountDrawdown([
      snapshot("2026-01-01T00:00:00Z", 500),
      snapshot("2026-01-01T01:00:00Z", 1000),
      snapshot("2026-01-01T02:00:00Z", 900),
    ]);
    expect(analysis.summary.largestDrawdownPct).toBeCloseTo(10, 8);
    expect(analysis.summary.largestDrawdownAbs).toBeCloseTo(100, 8);
    expect(analysis.summary.largestPeakAt).toBe("2026-01-01T01:00:00Z");
  });

  it("returns an empty analysis for no snapshots", () => {
    const analysis = computeAccountDrawdown([]);
    expect(analysis.summary.snapshotCount).toBe(0);
    expect(analysis.episodes).toHaveLength(0);
    expect(analysis.series).toHaveLength(0);
  });

  it("assigns UTC sessions", () => {
    expect(sessionOf("2026-01-01T03:00:00Z")).toBe("Asia");
    expect(sessionOf("2026-01-01T09:00:00Z")).toBe("London");
    expect(sessionOf("2026-01-01T13:00:00Z")).toBe("London / New York");
    expect(sessionOf("2026-01-01T18:00:00Z")).toBe("New York");
    expect(sessionOf("2026-01-01T23:00:00Z")).toBe("Late");
  });
});
