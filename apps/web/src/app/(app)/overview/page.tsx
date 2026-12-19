"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  CircleDollarSign,
  Download,
  ExternalLink,
  Layers,
  PlugZap,
  RefreshCw,
  ShieldAlert,
  Target,
  Wallet,
} from "lucide-react";
import type { AccountSnapshot, Deal, Strategy, StrategyAssignment, StrategyVersion } from "@mag3lab/shared-types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Kpi } from "@/components/kpi";
import { StatusPill } from "@/components/status-pill";
import { TimeSeriesChart } from "@/components/chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  buildClosedTrades,
  computeAccountDrawdown,
  normalizeDealRows,
  periodPerformance,
  resolveStrategyAssignment,
  summarizeTrades,
} from "@/lib/analytics";
import { computeConnectionState, findAccountCollector } from "@/lib/connection";
import { createClient } from "@/lib/supabase/client";
import { fetchAccountDeals, fetchEquityCurve, fetchOpenPositions, type CurvePoint } from "@/lib/queries";
import {
  cn,
  errorMessage,
  fmtDate,
  fmtDuration,
  fmtMoney,
  fmtNumber,
  fmtPct,
  fmtRatio,
  fmtSignedMoney,
  fmtTime,
  num,
  timeAgo,
} from "@/lib/utils";

interface DrawdownSummaryRow {
  snapshotCount?: number;
  peakEquity?: number | string;
  peakEquityAt?: string | null;
  currentEquity?: number | string;
  currentDrawdownAbs?: number | string;
  currentDrawdownPct?: number | string;
  largestDrawdownAbs?: number | string;
  largestDrawdownPct?: number | string;
  balanceDrawdownAbs?: number | string;
  balanceDrawdownPct?: number | string;
}

interface CollectorEventRow {
  id: string;
  event_type: string;
  severity: "info" | "warning" | "error" | "critical";
  message: string;
  occurred_at: string;
}

function toneOf(value: number): "positive" | "negative" | "neutral" {
  if (value > 1e-9) return "positive";
  if (value < -1e-9) return "negative";
  return "neutral";
}

export default function OverviewPage() {
  const {
    accounts,
    collectors,
    selectedAccount,
    selectedAccountId,
    strategies,
    versions,
    assignments,
    revision,
    lastSnapshot,
    nowMs,
    metaLoading,
  } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [positions, setPositions] = React.useState<Array<Record<string, unknown>>>([]);
  const [deals, setDeals] = React.useState<Array<Record<string, unknown>>>([]);
  const [curve, setCurve] = React.useState<CurvePoint[]>([]);
  const [events, setEvents] = React.useState<CollectorEventRow[]>([]);
  const [ddSummary, setDdSummary] = React.useState<DrawdownSummaryRow | null>(null);

  const load = React.useCallback(async () => {
    if (!selectedAccountId) {
      setLoading(false);
      return;
    }
    const accountId = selectedAccountId;
    try {
      const from = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const to = new Date().toISOString();
      const [pos, dealRows, curveRows, eventsRes, ddRes] = await Promise.all([
        fetchOpenPositions(supabase, accountId),
        fetchAccountDeals(supabase, accountId, 10_000),
        fetchEquityCurve(supabase, accountId, from, to, 260),
        supabase
          .from("collector_events")
          .select("id,event_type,severity,message,occurred_at")
          .eq("account_id", accountId)
          .order("occurred_at", { ascending: false })
          .limit(8),
        supabase.rpc("get_drawdown_analysis", { p_account_id: accountId }),
      ]);
      setPositions(pos);
      setDeals(dealRows);
      setCurve(curveRows);
      setEvents((eventsRes.data ?? []) as CollectorEventRow[]);
      const dd = ddRes.error ? null : ((ddRes.data as { summary?: DrawdownSummaryRow } | null)?.summary ?? null);
      setDdSummary(dd);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, supabase]);

  React.useEffect(() => {
    if (!selectedAccountId) return;
    setLoading(true);
    void load();
  }, [load, revision, selectedAccountId]);

  const currency = selectedAccount?.currency ?? "USD";

  const openTickets = React.useMemo(
    () => new Set(positions.map((p) => Math.trunc(num(p.ticket)))),
    [positions],
  );
  const trades = React.useMemo(
    () => buildClosedTrades(normalizeDealRows(deals), openTickets),
    [deals, openTickets],
  );
  const summary = React.useMemo(() => summarizeTrades(trades), [trades]);
  const perf = React.useMemo(() => periodPerformance(trades, new Date(nowMs)), [nowMs, trades]);

  const floating = React.useMemo(
    () => positions.reduce((sum, p) => sum + num(p.profit) + num(p.swap) + num(p.commission), 0),
    [positions],
  );

  const realtimeMatches = !!lastSnapshot && lastSnapshot.account_id === selectedAccountId;
  const latestCurve = curve.length > 0 ? curve[curve.length - 1]! : null;
  const latestBalance = realtimeMatches ? lastSnapshot!.balance : latestCurve?.balance ?? null;
  const latestEquity = realtimeMatches ? lastSnapshot!.equity : latestCurve?.equity ?? null;

  const fallbackDd = React.useMemo(
    () =>
      computeAccountDrawdown(
        curve.map((c) => ({ captured_at: c.captured_at, balance: c.balance, equity: c.equity, profit: c.profit })),
      ),
    [curve],
  );
  const currentDdAbs = ddSummary?.currentDrawdownAbs !== undefined ? num(ddSummary.currentDrawdownAbs) : fallbackDd.summary.currentDrawdownAbs;
  const currentDdPct = ddSummary?.currentDrawdownPct !== undefined ? num(ddSummary.currentDrawdownPct) : fallbackDd.summary.currentDrawdownPct;
  const largestDdPct = ddSummary?.largestDrawdownPct !== undefined ? num(ddSummary.largestDrawdownPct) : fallbackDd.summary.largestDrawdownPct;

  const collector = React.useMemo(
    () => findAccountCollector(selectedAccount, collectors),
    [collectors, selectedAccount],
  );
  const lastSnapshotAt = realtimeMatches ? lastSnapshot!.captured_at : selectedAccount?.last_snapshot_at ?? null;
  const connection = computeConnectionState({ collector, lastSnapshotAt, nowMs });

  const hasAnyData = curve.length > 0 || positions.length > 0 || deals.length > 0 || latestBalance !== null;
  const dealBasisCapped = deals.length >= 10_000;

  const recentDeals = React.useMemo(() => deals.slice(0, 8) as unknown as Deal[], [deals]);

  const strategyRows = React.useMemo(() => {
    const rows = strategies.map((strategy: Strategy) => {
      const strategyTrades = trades.filter((t) => resolveStrategyAssignment(t, assignments)?.strategy_id === strategy.id);
      const magics = Array.from(
        new Set(
          assignments
            .filter((a: StrategyAssignment) => a.strategy_id === strategy.id && a.is_active && a.magic_number !== null)
            .map((a) => String(a.magic_number)),
        ),
      );
      const versionCount = versions.filter((v: StrategyVersion) => v.strategy_id === strategy.id).length;
      return {
        strategy,
        magics,
        versionCount,
        summary: summarizeTrades(strategyTrades),
      };
    });
    const unassignedTrades = trades.filter((t) => !resolveStrategyAssignment(t, assignments));
    return { rows, unassigned: summarizeTrades(unassignedTrades) };
  }, [assignments, strategies, trades, versions]);

  const equityData = React.useMemo(
    () => curve.map((c) => ({ time: c.captured_at, value: c.equity })),
    [curve],
  );
  const balanceData = React.useMemo(
    () => curve.map((c) => ({ time: c.captured_at, value: c.balance })),
    [curve],
  );

  const downloadUrl =
    process.env.NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL ??
    "https://raw.githubusercontent.com/princessekiboobo-dev/mag3fade-lab/main/downloads/mag3lab-collector.zip";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Overview"
        description="Live account state, performance, drawdown and strategy status from your stored MT5 records."
        actions={
          selectedAccount ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                Refresh
              </Button>
              <Button asChild size="sm">
                <Link href="/live">
                  Open Live Monitor
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </>
          ) : null
        }
      />

      {error ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-medium">Could not load account data</div>
            <div className="mt-0.5 text-xs text-negative/90">{error}</div>
          </div>
        </div>
      ) : null}

      {metaLoading && accounts.length === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-[104px]" />
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <EmptyState
          icon={PlugZap}
          title="Connect your first MT5 account"
          description="Mag3Lab has no account data yet. Pair a Windows collector with your VPS to start monitoring the standard MetaTrader 5 terminal. Nothing is fabricated or pre-filled."
          steps={[
            "Open Connections & Settings and generate a one-time pairing code.",
            "Download Mag3Lab Collector on the Windows VPS and run install.bat.",
            "Enter the pairing code. The collector finds your already logged-in standard MT5 terminal.",
            "Keep the VPS online. The first account snapshot and deal history appear here.",
          ]}
          action={
            <>
              <Button asChild>
                <Link href="/settings">
                  <PlugZap className="h-4 w-4" />
                  Connections & Settings
                </Link>
              </Button>
              <Button asChild variant="secondary">
                <a href={downloadUrl} target="_blank" rel="noreferrer">
                  <Download className="h-4 w-4" />
                  Download collector
                </a>
              </Button>
            </>
          }
        />
      ) : (
        <>
          {selectedAccount && connection.state !== "connected" ? (
            <div
              className={cn(
                "flex flex-col gap-3 rounded-lg border px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between",
                connection.state === "offline"
                  ? "border-negative/25 bg-negative/[0.07]"
                  : "border-warning/25 bg-warning/[0.06]",
              )}
            >
              <div className="flex items-start gap-3">
                <StatusPill state={connection.state} label={connection.label} animate={false} />
                <div className="text-xs leading-relaxed text-muted-foreground">
                  <span className="text-foreground">{connection.detail}</span>{" "}
                  {connection.state !== "synchronising"
                    ? "Figures below are the latest stored values and may be stale."
                    : "Data will appear as soon as synchronisation completes."}
                </div>
              </div>
              <Button asChild variant="secondary" size="sm" className="shrink-0 self-start sm:self-auto">
                <Link href="/settings">Collector settings</Link>
              </Button>
            </div>
          ) : null}

          {!loading && !hasAnyData && selectedAccount ? (
            <EmptyState
              icon={Activity}
              title={
                connection.state === "synchronising"
                  ? "Waiting for the first MT5 snapshot"
                  : "No data has arrived for this account yet"
              }
              description={`Account ${selectedAccount.login}${selectedAccount.broker_server ? ` on ${selectedAccount.broker_server}` : ""} is registered, but no snapshots, positions or deals are stored. ${connection.detail}`}
              steps={[
                "Confirm the collector is running on the VPS and the standard MT5 terminal is logged in.",
                "Check the collector log or the event feed on Live Monitor for connection errors.",
                "Wait for the first heartbeat (10s), account snapshot and deal history sync.",
              ]}
              action={
                <Button asChild variant="secondary">
                  <Link href="/live">Open Live Monitor</Link>
                </Button>
              }
            />
          ) : null}

          <section aria-label="Account metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi
              label="Balance"
              value={latestBalance === null ? "—" : fmtMoney(latestBalance, currency)}
              sub={selectedAccount ? `${selectedAccount.login} · ${selectedAccount.broker_server || "MT5"}` : undefined}
              icon={Wallet}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Equity"
              value={latestEquity === null ? "—" : fmtMoney(latestEquity, currency)}
              sub={latestEquity !== null && latestBalance !== null ? `Balance + ${fmtSignedMoney(latestEquity - latestBalance, currency)} floating/credit` : undefined}
              icon={CircleDollarSign}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Floating P/L"
              value={fmtSignedMoney(floating, currency)}
              tone={toneOf(floating) === "neutral" ? "neutral" : toneOf(floating)}
              sub={`${positions.length} open ${positions.length === 1 ? "position" : "positions"} · includes swap & commission`}
              icon={Activity}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Realised P/L"
              value={fmtSignedMoney(summary.netProfit, currency)}
              tone={toneOf(summary.netProfit) === "neutral" ? "neutral" : toneOf(summary.netProfit)}
              sub={`${summary.totalTrades} closed trades${dealBasisCapped ? " · latest 10,000 deals" : ""}`}
              icon={summary.netProfit >= 0 ? ArrowUpRight : ArrowDownRight}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Current drawdown"
              value={latestEquity === null ? "—" : fmtPct(currentDdPct, 2)}
              tone={currentDdPct > 0 ? "negative" : "neutral"}
              sub={`${fmtMoney(currentDdAbs, currency)} below equity peak · largest ${fmtPct(largestDdPct, 2)}`}
              icon={ArrowDownRight}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Open positions"
              value={String(positions.length)}
              sub={positions.length > 0 ? `${new Set(positions.map((p) => String(p.symbol))).size} symbols · ${fmtMoney(floating, currency)} floating` : "No open exposure"}
              icon={Layers}
              loading={loading && !hasAnyData}
            />
          </section>

          <section aria-label="Performance and quality" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Kpi
              label="Daily performance"
              value={fmtSignedMoney(perf.daily, currency)}
              tone={toneOf(perf.daily) === "neutral" ? "neutral" : toneOf(perf.daily)}
              sub={`${perf.dailyTrades} closed today (UTC) · realised`}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Weekly performance"
              value={fmtSignedMoney(perf.weekly, currency)}
              tone={toneOf(perf.weekly) === "neutral" ? "neutral" : toneOf(perf.weekly)}
              sub={`${perf.weeklyTrades} closed this week (UTC) · realised`}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Monthly performance"
              value={fmtSignedMoney(perf.monthly, currency)}
              tone={toneOf(perf.monthly) === "neutral" ? "neutral" : toneOf(perf.monthly)}
              sub={`${perf.monthlyTrades} closed this month (UTC) · realised`}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Win rate"
              value={summary.winRate === null ? "—" : fmtPct(summary.winRate, 1)}
              sub={`${summary.winningTrades}W · ${summary.losingTrades}L · ${summary.breakEvenTrades}BE`}
              loading={loading && !hasAnyData}
            />
            <Kpi
              label="Profit factor"
              value={summary.profitFactor === null ? (summary.grossProfit > 0 ? "∞" : "—") : fmtRatio(summary.profitFactor)}
              sub={summary.expectancy === null ? "No closed trades" : `Expectancy ${fmtSignedMoney(summary.expectancy, currency)} / trade`}
              loading={loading && !hasAnyData}
            />
          </section>

          <section className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Equity curve</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Last 30 days · Sampled from stored account snapshots</p>
                </div>
                <Badge variant="muted">{curve.length} points</Badge>
              </CardHeader>
              <CardContent className="pt-4">
                <TimeSeriesChart
                  height={250}
                  series={[
                    {
                      id: "equity",
                      label: "Equity",
                      color: "#34d399",
                      type: "area",
                      data: equityData,
                      topColor: "rgba(52,211,153,0.20)",
                      bottomColor: "rgba(52,211,153,0.01)",
                    },
                  ]}
                  valueFormatter={(v) => fmtMoney(v, currency)}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Balance curve</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Last 30 days · Closed balance after deposits and withdrawals</p>
                </div>
                <Badge variant="muted">{curve.length} points</Badge>
              </CardHeader>
              <CardContent className="pt-4">
                <TimeSeriesChart
                  height={250}
                  series={[
                    {
                      id: "balance",
                      label: "Balance",
                      color: "#e4e4e7",
                      type: "area",
                      data: balanceData,
                      topColor: "rgba(228,228,231,0.14)",
                      bottomColor: "rgba(228,228,231,0.01)",
                    },
                  ]}
                  valueFormatter={(v) => fmtMoney(v, currency)}
                />
              </CardContent>
            </Card>
          </section>

          <section className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Recent trading activity</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Latest MT5 deals stored for this account</p>
                </div>
                <Button asChild variant="ghost" size="sm">
                  <Link href="/live">View all</Link>
                </Button>
              </CardHeader>
              {loading && !hasAnyData ? (
                <CardContent className="space-y-2">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-8 w-full" />
                  ))}
                </CardContent>
              ) : recentDeals.length === 0 ? (
                <CardContent>
                  <EmptyState compact icon={Activity} title="No deals stored yet" description="Closed and open deals appear here after the collector synchronises MT5 history." />
                </CardContent>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time (UTC)</TableHead>
                      <TableHead>Symbol</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Entry</TableHead>
                      <TableHead className="text-right">Volume</TableHead>
                      <TableHead className="text-right">Net P/L</TableHead>
                      <TableHead className="text-right">Magic</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recentDeals.map((d) => {
                      const row = d as unknown as Record<string, unknown>;
                      const net = num(row.profit) + num(row.commission) + num(row.swap) + num(row.fee);
                      const entry = String(row.entry_type ?? "unknown");
                      const isOpening = entry === "in";
                      const type = String(row.deal_type ?? "");
                      return (
                        <TableRow key={String(row.id ?? row.ticket)}>
                          <TableCell className="tabular font-mono text-xs text-muted-foreground">{fmtDate(String(row.executed_at))}</TableCell>
                          <TableCell className="font-mono text-xs font-medium">{String(row.symbol ?? "—")}</TableCell>
                          <TableCell>
                            <Badge variant={type === "buy" ? "positive" : type === "sell" ? "negative" : "muted"} className="capitalize">
                              {type || "deal"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs capitalize text-muted-foreground">{entry.replace("_", " ")}</TableCell>
                          <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(row.volume), 2)}</TableCell>
                          <TableCell
                            className={cn(
                              "tabular text-right font-mono text-xs font-medium",
                              isOpening ? "text-muted-foreground" : net > 0 ? "text-positive" : net < 0 ? "text-negative" : "text-muted-foreground",
                            )}
                          >
                            {isOpening ? "—" : fmtSignedMoney(net, currency)}
                          </TableCell>
                          <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{String(row.magic ?? 0)}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Strategy status</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Closed-trade attribution by active magic mappings</p>
                </div>
                <Button asChild variant="ghost" size="sm">
                  <Link href="/strategies">Manage</Link>
                </Button>
              </CardHeader>
              <CardContent className="space-y-3 p-4">
                {strategyRows.rows.length === 0 ? (
                  <EmptyState compact icon={Target} title="No strategies yet" description="Create Mag3Fade or another strategy on Strategy Intelligence." />
                ) : (
                  strategyRows.rows.map(({ strategy, magics, versionCount, summary: s }) => (
                    <div key={strategy.id} className="rounded-md border border-border/80 bg-background/40 p-3.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-foreground">{strategy.name}</span>
                            <Badge variant={strategy.is_active ? "positive" : "muted"}>{strategy.is_active ? "Active" : "Paused"}</Badge>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {magics.length > 0 ? (
                              magics.map((m) => (
                                <span key={m} className="tabular rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  magic {m}
                                </span>
                              ))
                            ) : (
                              <span className="text-[11px] text-warning">No magic number mapped — trades stay Unassigned</span>
                            )}
                            {versionCount > 0 ? <span className="text-[11px] text-muted-foreground">· {versionCount} versions</span> : null}
                          </div>
                        </div>
                        <div className={cn("tabular shrink-0 text-right text-sm font-semibold", s.netProfit > 0 ? "text-positive" : s.netProfit < 0 ? "text-negative" : "text-foreground")}>
                          {s.totalTrades > 0 ? fmtSignedMoney(s.netProfit, currency) : "—"}
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/60 pt-2.5 text-[11px]">
                        <div>
                          <div className="text-muted-foreground">Trades</div>
                          <div className="tabular mt-0.5 font-mono text-xs text-foreground">{s.totalTrades}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Win rate</div>
                          <div className="tabular mt-0.5 font-mono text-xs text-foreground">{s.winRate === null ? "—" : fmtPct(s.winRate, 1)}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Profit factor</div>
                          <div className="tabular mt-0.5 font-mono text-xs text-foreground">
                            {s.profitFactor === null ? (s.grossProfit > 0 ? "∞" : "—") : fmtRatio(s.profitFactor)}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
                {strategyRows.unassigned.totalTrades > 0 ? (
                  <div className="flex items-center justify-between rounded-md border border-border/70 px-3.5 py-2.5 text-xs">
                    <div>
                      <span className="font-medium text-foreground">Unassigned</span>
                      <span className="ml-2 text-muted-foreground">{strategyRows.unassigned.totalTrades} closed trades</span>
                    </div>
                    <span className="tabular font-mono text-muted-foreground">{fmtSignedMoney(strategyRows.unassigned.netProfit, currency)}</span>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </section>

          <section className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Drawdown snapshot</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">All stored snapshots since the first recorded observation · peak-to-trough</p>
                </div>
                <Button asChild variant="ghost" size="sm">
                  <Link href="/drawdown">Open analysis</Link>
                </Button>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-3">
                <div>
                  <div className="text-[11px] uppercase tracking-[0.1em] text-muted-foreground">Current drawdown</div>
                  <div className="tabular mt-1 font-mono text-lg text-foreground">{fmtPct(currentDdPct, 2)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">{fmtMoney(currentDdAbs, currency)} from peak</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-[0.1em] text-muted-foreground">Largest drawdown</div>
                  <div className="tabular mt-1 font-mono text-lg text-negative">{fmtPct(largestDdPct, 2)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">{fmtMoney(num(ddSummary?.largestDrawdownAbs ?? fallbackDd.summary.largestDrawdownAbs), currency)} peak-to-trough</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-[0.1em] text-muted-foreground">Balance drawdown</div>
                  <div className="tabular mt-1 font-mono text-lg text-foreground">
                    {fmtPct(ddSummary?.balanceDrawdownPct !== undefined ? num(ddSummary.balanceDrawdownPct) : fallbackDd.summary.balanceDrawdownPct, 2)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">Separate from equity drawdown</div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Collector health</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Heartbeat, latency and last error</p>
                </div>
                {selectedAccount ? <StatusPill state={connection.state} label={connection.label} /> : null}
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                {collector ? (
                  <>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Collector</span>
                      <span className="truncate font-medium text-foreground">{collector.name}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Last heartbeat</span>
                      <span className="tabular font-mono text-foreground">
                        {collector.last_seen_at ? `${timeAgo(collector.last_seen_at, nowMs)} (${fmtDuration(connection.heartbeatAgeSeconds)})` : "never"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Last snapshot</span>
                      <span className="tabular font-mono text-foreground">{lastSnapshotAt ? `${timeAgo(lastSnapshotAt, nowMs)} (${fmtDuration(connection.snapshotAgeSeconds)})` : "never"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Heartbeat latency</span>
                      <span className="tabular font-mono text-foreground">{collector.last_latency_ms !== null ? `${collector.last_latency_ms} ms` : "—"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Version</span>
                      <span className="font-mono text-foreground">{collector.version ?? "—"}</span>
                    </div>
                    {collector.last_error ? (
                      <div className="rounded border border-negative/25 bg-negative/[0.07] px-2.5 py-2 leading-relaxed text-negative">{collector.last_error}</div>
                    ) : null}
                  </>
                ) : (
                  <div className="text-muted-foreground">No active collector is attached to this account.</div>
                )}
                {events.length > 0 ? (
                  <div className="border-t border-border/60 pt-2.5">
                    <div className="mb-1.5 text-[11px] uppercase tracking-[0.1em] text-muted-foreground">Latest collector events</div>
                    <ul className="space-y-1">
                      {events.slice(0, 4).map((event) => (
                        <li key={event.id} className="flex items-start gap-2 leading-relaxed">
                          <span
                            className={cn(
                              "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                              event.severity === "error" || event.severity === "critical"
                                ? "bg-negative"
                                : event.severity === "warning"
                                  ? "bg-warning"
                                  : "bg-muted-foreground",
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={event.message}>
                            {event.message || event.event_type}
                          </span>
                          <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">{fmtTime(event.occurred_at)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </section>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Definitions: realised P/L is net closed-trade P/L (profit + commission + swap + fee across all deals of each closed position).
            Floating P/L sums open position profit, swap and commission. Daily, weekly and monthly figures are realised P/L for trades closed since the start of the current UTC day, Monday week and calendar month.
            {dealBasisCapped ? " Realised statistics use the latest 10,000 deals loaded." : ""}
          </p>
        </>
      )}
    </div>
  );
}
