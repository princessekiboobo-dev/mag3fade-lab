import { describe, expect, it } from "vitest";
import {
  BacktestParseError,
  buildEquityCurve,
  extractPercent,
  parseBacktestFile,
  parseCsvReport,
  parseDrawdownCell,
  parseLooseNumber,
  parseMt5Date,
  parseMt5HtmlReport,
} from "./parser";

const HTML_REPORT = `
<html><body>
<table>
  <tr><td>Expert:</td><td>Mag3Fade V2</td></tr>
  <tr><td>Symbol:</td><td>EURUSD</td></tr>
  <tr><td>Period:</td><td>H1 (2024.01.01 - 2024.06.30)</td></tr>
  <tr><td>Currency:</td><td>USD</td></tr>
  <tr><td>Initial Deposit:</td><td>10 000.00</td></tr>
</table>
<table>
  <tr><td>Total Net Profit:</td><td>2 500.50</td></tr>
  <tr><td>Gross Profit:</td><td>4 000.00</td></tr>
  <tr><td>Gross Loss:</td><td>-1 499.50</td></tr>
  <tr><td>Profit Factor:</td><td>2.67</td></tr>
  <tr><td>Expected Payoff:</td><td>125.03</td></tr>
  <tr><td>Recovery Factor:</td><td>3.10</td></tr>
  <tr><td>Sharpe Ratio:</td><td>1.42</td></tr>
  <tr><td>Balance Drawdown Maximal:</td><td>500.00 (4.76%)</td></tr>
  <tr><td>Equity Drawdown Maximal:</td><td>806.45 (7.68%)</td></tr>
  <tr><td>Total Trades:</td><td>20</td></tr>
  <tr><td>Profit Trades (% of total):</td><td>12 (60.00%)</td></tr>
</table>
<table>
  <tr><th>Time</th><th>Deal</th><th>Symbol</th><th>Type</th><th>Direction</th><th>Volume</th><th>Price</th><th>Order</th><th>Commission</th><th>Swap</th><th>Profit</th><th>Balance</th><th>Comment</th></tr>
  <tr><td>2024.01.02 10:00:00</td><td>1</td><td>EURUSD</td><td>buy</td><td>in</td><td>1.00</td><td>1.10000</td><td>1</td><td>-2.00</td><td>0.00</td><td>0.00</td><td>9998.00</td><td></td></tr>
  <tr><td>2024.01.02 12:00:00</td><td>2</td><td>EURUSD</td><td>sell</td><td>out</td><td>1.00</td><td>1.10500</td><td>2</td><td>-2.00</td><td>-0.50</td><td>500.00</td><td>10495.50</td><td>tp</td></tr>
  <tr><td>2024.01.03 09:00:00</td><td>3</td><td>EURUSD</td><td>buy</td><td>in</td><td>1.00</td><td>1.11000</td><td>3</td><td>0.00</td><td>0.00</td><td>0.00</td><td>10495.50</td><td></td></tr>
  <tr><td>2024.01.03 11:00:00</td><td>4</td><td>EURUSD</td><td>sell</td><td>out</td><td>1.00</td><td>1.10500</td><td>4</td><td>-2.00</td><td>0.00</td><td>-200.00</td><td>10293.50</td><td>sl</td></tr>
</table>
</body></html>`;

describe("number and date helpers", () => {
  it("parses thousands separators, parentheses and comma decimals", () => {
    expect(parseLooseNumber("10 000.00")).toBe(10000);
    expect(parseLooseNumber("1\u00a0234,56")).toBeCloseTo(1234.56, 8);
    expect(parseLooseNumber("-1 499.50")).toBeCloseTo(-1499.5, 8);
    expect(parseLooseNumber("(250.25)")).toBeCloseTo(-250.25, 8);
    expect(parseLooseNumber("n/a")).toBeNull();
    expect(parseLooseNumber("")).toBeNull();
  });

  it("parses percentages and MT5 drawdown cells", () => {
    expect(extractPercent("12 (60.00%)")).toBe(60);
    expect(extractPercent("no percent")).toBeNull();
    expect(parseDrawdownCell("806.45 (7.68%)")).toEqual({ value: 806.45, percent: 7.68 });
    expect(parseDrawdownCell("-806.45 (7.68%)")).toEqual({ value: 806.45, percent: 7.68 });
  });

  it("parses MT5 UTC dates", () => {
    expect(parseMt5Date("2024.01.02 03:04:05")).toBe("2024-01-02T03:04:05.000Z");
    expect(parseMt5Date("2024-01-02T03:04:05Z")).toBe("2024-01-02T03:04:05.000Z");
    expect(parseMt5Date("not a date")).toBeNull();
  });
});

describe("MT5 HTML report parser", () => {
  it("extracts summary metrics and closing deals", () => {
    const parsed = parseMt5HtmlReport(HTML_REPORT, "mag3fade.html");
    expect(parsed.sourceFormat).toBe("mt5_html");
    expect(parsed.metrics.symbol).toBe("EURUSD");
    expect(parsed.metrics.timeframe).toBe("H1");
    expect(parsed.metrics.periodStart).toBe("2024-01-01T00:00:00.000Z");
    expect(parsed.metrics.periodEnd).toBe("2024-06-30T00:00:00.000Z");
    expect(parsed.metrics.currency).toBe("USD");
    expect(parsed.metrics.initialDeposit).toBe(10000);
    expect(parsed.metrics.netProfit).toBeCloseTo(2500.5, 8);
    expect(parsed.metrics.grossProfit).toBe(4000);
    expect(parsed.metrics.grossLoss).toBeCloseTo(1499.5, 8);
    expect(parsed.metrics.profitFactor).toBeCloseTo(2.67, 8);
    expect(parsed.metrics.expectedPayoff).toBeCloseTo(125.03, 8);
    expect(parsed.metrics.winRate).toBe(60);
    expect(parsed.metrics.sharpeRatio).toBe(1.42);
    expect(parsed.metrics.recoveryFactor).toBe(3.1);
    expect(parsed.metrics.maxDrawdownAbs).toBeCloseTo(806.45, 8);
    expect(parsed.metrics.maxDrawdownPct).toBeCloseTo(7.68, 8);
    expect(parsed.metrics.totalTrades).toBe(20);
    expect(parsed.trades).toHaveLength(2);
    expect(parsed.trades[0]!.netProfit).toBeCloseTo(497.5, 8);
    expect(parsed.trades[1]!.netProfit).toBeCloseTo(-202, 8);
    expect(parsed.trades[0]!.closeTime).toBe("2024-01-02T12:00:00.000Z");
    expect(parsed.derivedFields).toHaveLength(0);
  });

  it("leaves Sharpe and other unavailable fields null instead of inventing them", () => {
    const html = HTML_REPORT.replace("<tr><td>Sharpe Ratio:</td><td>1.42</td></tr>", "").replace(
      "<tr><td>Recovery Factor:</td><td>3.10</td></tr>",
      "",
    );
    const parsed = parseMt5HtmlReport(html);
    expect(parsed.metrics.sharpeRatio).toBeNull();
    expect(parsed.metrics.recoveryFactor).toBeNull();
    expect(parsed.metrics.netProfit).toBeCloseTo(2500.5, 8);
  });

  it("builds an equity curve starting from the initial deposit", () => {
    const parsed = parseMt5HtmlReport(HTML_REPORT);
    expect(parsed.equityCurve[0]).toEqual({ time: "2024-01-01T00:00:00.000Z", value: 10000 });
    expect(parsed.equityCurve[parsed.equityCurve.length - 1]!.value).toBeCloseTo(10295.5, 8);
  });

  it("derives metrics from deals when the summary is missing and marks them derived", () => {
    const dealsOnly = HTML_REPORT.split("<table>")[0]! + "<table>" + HTML_REPORT.split("<table>")[3]!;
    const parsed = parseMt5HtmlReport(dealsOnly);
    expect(parsed.metrics.netProfit).toBeCloseTo(295.5, 8);
    expect(parsed.metrics.grossProfit).toBeCloseTo(497.5, 8);
    expect(parsed.metrics.grossLoss).toBeCloseTo(202, 8);
    expect(parsed.metrics.totalTrades).toBe(2);
    expect(parsed.metrics.winRate).toBe(50);
    expect(parsed.metrics.profitFactor).toBeCloseTo(497.5 / 202, 8);
    expect(parsed.metrics.sharpeRatio).toBeNull();
    expect(parsed.derivedFields).toContain("netProfit");
    expect(parsed.derivedFields).toContain("winRate");
  });

  it("rejects HTML without report tables", () => {
    expect(() => parseMt5HtmlReport("<html><body>Hello</body></html>", "x.html")).toThrow(BacktestParseError);
  });
});

describe("CSV parsers", () => {
  it("parses a one-row-per-trade CSV", () => {
    const csv = [
      "ticket,symbol,side,volume,open_time,close_time,open_price,close_price,profit,commission,swap,fee",
      "1,EURUSD,buy,1.0,2024-01-02T10:00:00Z,2024-01-02T12:00:00Z,1.1,1.105,50,-1,0,0",
      "2,EURUSD,sell,0.5,2024-01-03T10:00:00Z,2024-01-03T11:00:00Z,1.11,1.115,-20,-0.5,-0.25,0",
      "3,EURUSD,buy,1.0,2024-01-04T10:00:00Z,2024-01-04T11:00:00Z,1.1,1.1,0,0,0,0",
    ].join("\n");
    const parsed = parseCsvReport(csv, "trades.csv");
    expect(parsed.sourceFormat).toBe("csv_trades");
    expect(parsed.trades).toHaveLength(3);
    expect(parsed.metrics.netProfit).toBeCloseTo(50 - 1 - 20 - 0.5 - 0.25, 8);
    expect(parsed.metrics.grossProfit).toBe(49);
    expect(parsed.metrics.grossLoss).toBeCloseTo(20.75, 8);
    expect(parsed.metrics.winRate).toBeCloseTo(100 / 3, 8);
    expect(parsed.metrics.maxDrawdownAbs).toBeNull();
    expect(parsed.metrics.sharpeRatio).toBeNull();
    expect(parsed.derivedFields).toContain("netProfit");
  });

  it("uses net_profit when present and calculates drawdown when initial deposit is supplied", () => {
    const csv = [
      "ticket,symbol,side,volume,close_time,profit,commission,swap,net_profit,initial_deposit",
      "1,EURUSD,buy,1,2024-01-02T12:00:00Z,100,0,0,100,1000",
      "2,EURUSD,buy,1,2024-01-03T12:00:00Z,-40,0,0,-40,1000",
    ].join("\n");
    const parsed = parseCsvReport(csv, "trades.csv");
    expect(parsed.metrics.netProfit).toBe(60);
    expect(parsed.metrics.initialDeposit).toBe(1000);
    expect(parsed.metrics.maxDrawdownAbs).toBe(40);
    expect(parsed.metrics.maxDrawdownPct).toBeCloseTo(40 / 1100 * 100, 8);
    expect(parsed.metrics.recoveryFactor).toBeCloseTo(60 / 40, 8);
    // The starting capital is anchored just before the first close so both the
    // 1000 start and the 1100 first-trade result keep distinct timestamps.
    expect(parsed.equityCurve[0]).toEqual({ time: "2024-01-02T11:59:59.999Z", value: 1000 });
    expect(parsed.equityCurve[1]).toEqual({ time: "2024-01-02T12:00:00.000Z", value: 1100 });
  });

  it("parses an MT5 Deals CSV and excludes opening deals", () => {
    const csv = [
      "Time,Deal,Symbol,Type,Direction,Volume,Price,Order,Commission,Swap,Profit,Balance,Comment",
      "2024.01.02 10:00:00,1,EURUSD,buy,in,1.00,1.10000,1,-2.00,0.00,0.00,9998.00,",
      "2024.01.02 12:00:00,2,EURUSD,sell,out,1.00,1.10500,2,-2.00,-0.50,500.00,10495.50,tp",
      "2024.01.03 09:00:00,3,EURUSD,buy,in,1.00,1.11000,3,0.00,0.00,0.00,10495.50,",
      "2024.01.03 11:00:00,4,EURUSD,sell,out,1.00,1.10500,4,-2.00,0.00,-200.00,10293.50,sl",
    ].join("\n");
    const parsed = parseCsvReport(csv, "deals.csv");
    expect(parsed.sourceFormat).toBe("csv_deals");
    expect(parsed.trades).toHaveLength(2);
    expect(parsed.metrics.netProfit).toBeCloseTo(295.5, 8);
    expect(parsed.warnings.join(" ")).toContain("excluded");
  });

  it("detects file type and rejects unknown CSV formats", () => {
    expect(parseBacktestFile(HTML_REPORT, "report.html").sourceFormat).toBe("mt5_html");
    expect(() => parseBacktestFile("foo,bar\n1,2", "unknown.csv")).toThrow(BacktestParseError);
    expect(() => parseBacktestFile("<html><body>nothing</body></html>", "bad.html")).toThrow(BacktestParseError);
  });

  it("builds a cumulative curve without initial deposit", () => {
    const curve = buildEquityCurve(
      [
        { ticket: 1, symbol: null, side: null, volume: null, openTime: null, closeTime: "2024-01-02T12:00:00Z", openPrice: null, closePrice: null, profit: 10, commission: 0, swap: 0, netProfit: 10, raw: {} },
        { ticket: 2, symbol: null, side: null, volume: null, openTime: null, closeTime: "2024-01-03T12:00:00Z", openPrice: null, closePrice: null, profit: -4, commission: 0, swap: 0, netProfit: -4, raw: {} },
      ],
      null,
      null,
    );
    expect(curve).toEqual([
      { time: "2024-01-02T12:00:00.000Z", value: 10 },
      { time: "2024-01-03T12:00:00.000Z", value: 6 },
    ]);
  });
});
