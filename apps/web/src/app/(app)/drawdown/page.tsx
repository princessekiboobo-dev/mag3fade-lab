"use client";

import * as React from "react";
import Link from "next/link";
import { Activity, ChevronRight, Clock3, RefreshCw, ShieldAlert, TrendingDown, Waves } from "lucide-react";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Kpi } from "@/components/kpi";
import { TimeSeriesChart } from "@/components/chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  buildClosedTrades,
  computeAccountDrawdown,
  isTradeDeal,
  normalizeDealRows,
  type DrawdownEpisode,
} from "@/lib/analytics";
import { createClient } from "@/lib/supabase/client";
import { fetchEquityCurve, type CurvePoint } from "@/lib/queries";
import { cn, errorMessage, fmtDate, fmtDuration, fmtMoney, fmtNumber, fmtPct, fmtSignedMoney, num, numOrNull } from "@/lib/utils";

type Period = "30d" | "90d" | "all";

interface DdSummary {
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
}

function parseAnalysis(data: unknown): { summary: DdSummary; episodes: DrawdownEpisode[]; hasData: boolean } {
  const raw = (data ?? {}) as { summary?: Record<string, unknown>; episodes?: unknown };
  const s = raw.summary ?? {};
  const summary: DdSummary = {
    from: (s.from as string | null) ?? null,
    to: (s.to as string | null) ?? null,
    snapshotCount: num(s.snapshotCount),
    peakEquity: numOrNull(s.peakEquity),
    peakEquityAt: (s.peakEquityAt as string | null) ?? null,
    currentEquity: numOrNull(s.currentEquity),
    currentDrawdownAbs: num(s.currentDrawdownAbs),
    currentDrawdownPct: num(s.currentDrawdownPct),
    largestDrawdownAbs: num(s.largestDrawdownAbs),
    largestDrawdownPct: num(s.largestDrawdownPct),
    largestPeakAt: (s.largestPeakAt as string | null) ?? null,
    largestTroughAt: (s.largestTroughAt as string | null) ?? null,
    largestRecoveryAt: (s.largestRecoveryAt as string | null) ?? null,
    balancePeak: numOrNull(s.balancePeak),
    balancePeakAt: (s.balancePeakAt as string | null) ?? null,
    currentBalance: numOrNull(s.currentBalance),
    balanceDrawdownAbs: num(s.balanceDrawdownAbs),
    balanceDrawdownPct: num(s.balanceDrawdownPct),
  };
  const episodes: DrawdownEpisode[] = Array.isArray(raw.episodes)
    ? (raw.episodes as Array<Record<string, unknown>>).map((e, index) => ({
        id: String(e.id ?? `dd-${index + 1}`),
        peakAt: String(e.peakAt ?? ""),
        peakEquity: num(e.peakEquity),
        troughAt: String(e.troughAt ?? ""),
        troughEquity: num(e.troughEquity),
        recoveryAt: (e.recoveryAt as string | null) ?? null,
        recovered: e.recovered === true,
        drawdownAbs: num(e.drawdownAbs),
        drawdownPct: num(e.drawdownPct),
        durationSeconds: num(e.durationSeconds),
        recoverySeconds: e.recoverySeconds === null || e.recoverySeconds === undefined ? null : num(e.recoverySeconds),
        totalSeconds: num(e.totalSeconds),
      }))
    : [];
  return { summary, episodes, hasData: summary.snapshotCount > 0 };
}

interface CashEvent {
  id: string;
  time: string;
  type: string;
  amount: number;
  comment: string;
}

export default function DrawdownPage() {
  const { accounts, selectedAccountId, selectedAccount, revision } = useApp();
  const supabase = React.useMemo(() => createClient(), []);
  const [period, setPeriod] = React.useState<Period>("90d");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [summary, setSummary] = React.useState<DdSummary | null>(null);
  const [episodes, setEpisodes] = React.useState<DrawdownEpisode[]>([]);
  const [curve, setCurve] = React.useState<CurvePoint[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const [episodeLoading, setEpisodeLoading] = React.useState(false);
  const [episodeTrades, setEpisodeTrades] = React.useState<Array<ReturnType<typeof buildClosedTrades>[number]>>([]);
  const [cashEvents, setCashEvents] = React.useState<CashEvent[]>([]);
  const [openPositions, setOpenPositions] = React.useState<Array<Record<string, unknown>>>([]);

  const load = React.useCallback(async () => {
    if (!selectedAccountId) {
      setLoading(false);
      setSummary(null);
      setEpisodes([]);
      setCurve([]);
      return;
    }
    try {
      const now = new Date();
      const from =
        period === "30d"
          ? new Date(now.getTime() - 30 * 86_400_000).toISOString()
          : period === "90d"
            ? new Date(now.getTime() - 90 * 86_400_000).toISOString()
            : null;
      const [analysisRes, curveRows] = await Promise.all([
        supabase.rpc("get_drawdown_analysis", { p_account_id: selectedAccountId }),
        fetchEquityCurve(supabase, selectedAccountId, from, now.toISOString(), 360),
      ]);
      if (analysisRes.error) throw analysisRes.error;
      const parsed = parseAnalysis(analysisRes.data);
      setSummary(parsed.summary);
      setEpisodes(parsed.episodes);
      setCurve(curveRows);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [period, selectedAccountId, supabase]);

  React.useEffect(() => {
    if (!selectedAccountId) return;
    setLoading(true);
    void load();
  }, [load, revision, selectedAccountId]);

  // Keep a valid episode selected; prefer the deepest historical episode first.
  React.useEffect(() => {
    setSelectedId((prev) => {
      if (prev && episodes.some((e) => e.id === prev)) return prev;
      const largest = episodes.reduce<DrawdownEpisode | null>((best, ep) => (!best || ep.drawdownPct > best.drawdownPct ? ep : best), null);
      return largest?.id ?? episodes[0]?.id ?? null;
    });
  }, [episodes]);

  const selectedEpisode = React.useMemo(
    () => episodes.find((e) => e.id === selectedId) ?? null,
    [episodes, selectedId],
  );

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!selectedAccountId || !selectedEpisode) {
        setEpisodeTrades([]);
        setCashEvents([]);
        setOpenPositions([]);
        return;
      }
      setEpisodeLoading(true);
      try {
        const peakMs = Date.parse(selectedEpisode.peakAt);
        const endMs = selectedEpisode.recoveryAt ? Date.parse(selectedEpisode.recoveryAt) : Date.now();
        const [windowRes, positionsRes] = await Promise.all([
          supabase
            .from("deals")
            .select("*")
            .eq("account_id", selectedAccountId)
            .gte("executed_at", new Date(peakMs).toISOString())
            .lte("executed_at", new Date(endMs + 1000).toISOString())
            .order("executed_at", { ascending: true })
            .limit(2000),
          supabase.from("positions").select("*").eq("account_id", selectedAccountId).eq("is_open", true).order("opened_at", { ascending: true }),
        ]);
        if (windowRes.error) throw windowRes.error;
        if (cancelled) return;
        const windowDeals = (windowRes.data ?? []) as Array<Record<string, unknown>>;
        const allOpen = (positionsRes.data ?? []) as Array<Record<string, unknown>>;
        const openTickets = new Set(allOpen.map((p) => Math.trunc(num(p.ticket))));
        const positionIds = Array.from(
          new Set(
            windowDeals
              .filter((d) => isTradeDeal({ position_id: d.position_id as number, deal_type: String(d.deal_type ?? "") }))
              .map((d) => Math.trunc(num(d.position_id)))
              .filter((id) => id > 0),
          ),
        ).slice(0, 200);

        const merged = new Map<string, Record<string, unknown>>();
        for (const d of windowDeals) merged.set(String(d.id ?? d.ticket), d);
        if (positionIds.length > 0) {
          const { data: fullDeals, error: fullError } = await supabase
            .from("deals")
            .select("*")
            .eq("account_id", selectedAccountId)
            .in("position_id", positionIds)
            .order("executed_at", { ascending: true });
          if (fullError) throw fullError;
          for (const d of (fullDeals ?? []) as Array<Record<string, unknown>>) merged.set(String(d.id ?? d.ticket), d);
        }
        if (cancelled) return;

        const trades = buildClosedTrades(normalizeDealRows([...merged.values()]), openTickets).filter((t) => {
          const ms = Date.parse(t.closeTime);
          return ms >= peakMs && ms <= endMs + 2000;
        });

        const cash: CashEvent[] = windowDeals
          .filter((d) => {
            const type = String(d.deal_type ?? "").toLowerCase();
            return ["balance", "credit", "charge", "correction", "bonus"].includes(type) || (num(d.position_id) <= 0 && Math.abs(num(d.profit)) > 0);
          })
          .map((d) => ({
            id: String(d.id ?? d.ticket),
            time: String(d.executed_at),
            type: String(d.deal_type ?? "balance"),
            amount: num(d.profit),
            comment: String(d.comment ?? ""),
          }));

        setEpisodeTrades(trades);
        setCashEvents(cash);
        setOpenPositions(allOpen.filter((p) => Date.parse(String(p.opened_at)) <= endMs + 1000));
      } catch (err) {
        if (!cancelled) console.error("episode load failed", err);
      } finally {
        if (!cancelled) setEpisodeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [revision, selectedAccountId, selectedEpisode, supabase]);

  const currency = selectedAccount?.currency ?? "USD";
  const chartDd = React.useMemo(
    () => computeAccountDrawdown(curve.map((c) => ({ captured_at: c.captured_at, balance: c.balance, equity: c.equity, profit: c.profit }))),
    [curve],
  );
  const equitySeries = chartDd.series.map((p) => ({ time: p.time, value: p.equity }));
  const peakSeries = chartDd.series.map((p) => ({ time: p.time, value: p.peakEquity }));
  const underwaterSeries = chartDd.series.map((p) => ({ time: p.time, value: p.underwaterPct }));

  const closedCount = React.useMemo(() => episodeTrades.length, [episodeTrades]);
  const negativeTrades = React.useMemo(() => episodeTrades.filter((t) => t.netProfit < 0), [episodeTrades]);
  const episodeTradeNet = React.useMemo(() => episodeTrades.reduce((sum, t) => sum + t.netProfit, 0), [episodeTrades]);
  const contributingTotal = React.useMemo(() => negativeTrades.reduce((sum, t) => sum + Math.abs(t.netProfit), 0), [negativeTrades]);
  const sortedTrades = React.useMemo(() => [...episodeTrades].sort((a, b) => a.netProfit - b.netProfit), [episodeTrades]);
  const negativeOpen = React.useMemo(() => {
    const endMs = selectedEpisode ? (selectedEpisode.recoveryAt ? Date.parse(selectedEpisode.recoveryAt) : Date.now()) : 0;
    return openPositions
      .filter((p) => Date.parse(String(p.opened_at)) <= endMs + 1000)
      .map((p): Record<string, unknown> & { floating: number } => ({ ...p, floating: num(p.profit) + num(p.swap) + num(p.commission) }))
      .sort((a, b) => a.floating - b.floating);
  }, [openPositions, selectedEpisode]);

  const episodesSorted = React.useMemo(
    () => [...episodes].sort((a, b) => Date.parse(b.peakAt) - Date.parse(a.peakAt)),
    [episodes],
  );

  const hasData = !!summary && summary.snapshotCount > 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Drawdown Intelligence"
        description="Drawdown relative to the running equity peak — absolute and percentage — with recovery timing and trade-level attribution."
        actions={
          selectedAccountId ? (
            <>
              <div className="w-[150px]">
                <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="h-8 text-xs" aria-label="Chart period">
                  <option value="30d">Chart: last 30 days</option>
                  <option value="90d">Chart: last 90 days</option>
                  <option value="all">Chart: all history</option>
                </Select>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                Refresh
              </Button>
            </>
          ) : null
        }
      />

      {error ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {!selectedAccountId ? (
        <EmptyState
          icon={TrendingDown}
          title="No account selected"
          description="Connect a collector and store account snapshots to analyse drawdown. No synthetic curve is shown."
          action={<Button asChild variant="secondary"><Link href="/settings">Connections & Settings</Link></Button>}
        />
      ) : loading && !summary ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}
          </div>
          <Skeleton className="h-[320px]" />
        </div>
      ) : !hasData ? (
        <EmptyState
          icon={TrendingDown}
          title="No equity snapshots yet"
          description="Drawdown analysis needs at least one stored account snapshot. Start the Mag3Lab Collector on the Windows VPS and wait for the first upload."
          steps={[
            "Confirm the collector is running and the standard MT5 terminal is logged in.",
            "Open Live Monitor and check collector health.",
            "Return here after the first snapshots arrive.",
          ]}
          action={<Button asChild variant="secondary"><Link href="/live">Open Live Monitor</Link></Button>}
        />
      ) : (
        <>
          <div className="rounded-lg border border-border bg-surface px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            <span className="font-medium text-foreground">Definition.</span> For each stored equity snapshot, drawdown is{" "}
            <span className="font-mono text-foreground">((running peak equity − current equity) / running peak equity) × 100</span>. The reference peak is the highest equity observed since the first stored snapshot, not the original deposit. An episode starts when equity falls below its peak and ends when equity reaches that peak again. Snapshots are discrete, so moves between uploads are not captured.
          </div>

          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi label="Peak equity" value={summary!.peakEquity === null ? "—" : fmtMoney(summary!.peakEquity, currency)} sub={summary!.peakEquityAt ? `Reached ${fmtDate(summary!.peakEquityAt)}` : undefined} icon={Waves} />
            <Kpi label="Current equity" value={summary!.currentEquity === null ? "—" : fmtMoney(summary!.currentEquity, currency)} sub={summary!.to ? `Latest snapshot ${fmtDate(summary!.to)}` : undefined} icon={Activity} />
            <Kpi
              label="Current drawdown"
              value={fmtPct(summary!.currentDrawdownPct, 2)}
              tone={summary!.currentDrawdownPct > 0 ? "negative" : "neutral"}
              sub={`${fmtMoney(summary!.currentDrawdownAbs, currency)} below peak`}
              icon={TrendingDown}
            />
            <Kpi
              label="Largest equity drawdown"
              value={fmtPct(summary!.largestDrawdownPct, 2)}
              tone={summary!.largestDrawdownPct > 0 ? "negative" : "neutral"}
              sub={`${fmtMoney(summary!.largestDrawdownAbs, currency)} peak-to-trough`}
              icon={TrendingDown}
            />
            <Kpi
              label="Balance drawdown"
              value={fmtPct(summary!.balanceDrawdownPct, 2)}
              tone={summary!.balanceDrawdownPct > 0 ? "warning" : "neutral"}
              sub={`${fmtMoney(summary!.balanceDrawdownAbs, currency)} below balance peak of ${summary!.balancePeak === null ? "—" : fmtMoney(summary!.balancePeak, currency)}`}
              icon={Waves}
            />
            <Kpi
              label="Episodes / snapshots"
              value={`${episodes.length} / ${fmtNumber(summary!.snapshotCount, 0)}`}
              sub={`History from ${summary!.from ? fmtDate(summary!.from, false) : "—"} to ${summary!.to ? fmtDate(summary!.to, false) : "—"}`}
              icon={Clock3}
            />
          </section>

          <section className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Equity and running peak</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Chart period: {period === "all" ? "all history" : period === "90d" ? "last 90 days" : "last 30 days"} · sampled buckets</p>
                </div>
                <Badge variant="muted">{curve.length} sampled points</Badge>
              </CardHeader>
              <CardContent className="pt-4">
                <TimeSeriesChart
                  height={250}
                  series={[
                    { id: "equity", label: "Equity", color: "#e4e4e7", type: "line", data: equitySeries, lineWidth: 2 },
                    { id: "peak", label: "Running peak equity", color: "#34d399", type: "line", data: peakSeries, lineWidth: 1 },
                  ]}
                  valueFormatter={(v) => fmtMoney(v, currency)}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Underwater drawdown timeline</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Percentage below running peak · negative values are drawdown</p>
                </div>
                <Badge variant="muted">Sampled curve</Badge>
              </CardHeader>
              <CardContent className="pt-4">
                <TimeSeriesChart
                  height={250}
                  series={[
                    {
                      id: "underwater",
                      label: "Underwater %",
                      color: "#f87171",
                      type: "area",
                      data: underwaterSeries,
                      topColor: "rgba(248,113,113,0.05)",
                      bottomColor: "rgba(248,113,113,0.28)",
                      priceFormat: { type: "percent", precision: 2, minMove: 0.01 },
                    },
                  ]}
                  valueFormatter={(v) => `${v.toFixed(2)}%`}
                />
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  Summary figures and episodes use every stored snapshot. This chart uses at most 360 sampled buckets, so brief spikes between buckets may be visible in the table but not in the chart.
                </p>
              </CardContent>
            </Card>
          </section>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Drawdown episodes</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Select an episode to inspect its underlying trades and account cash events. Newest first.</p>
              </div>
              <Badge variant="muted">{episodes.length} episodes</Badge>
            </CardHeader>
            {episodes.length === 0 ? (
              <CardContent>
                <EmptyState compact icon={TrendingDown} title="No drawdown episodes" description="Equity has not fallen below its running peak in the stored snapshots." />
              </CardContent>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Episode</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Peak (UTC)</TableHead>
                    <TableHead className="text-right">Peak equity</TableHead>
                    <TableHead>Trough (UTC)</TableHead>
                    <TableHead className="text-right">Trough equity</TableHead>
                    <TableHead className="text-right">Drawdown</TableHead>
                    <TableHead className="text-right">To trough</TableHead>
                    <TableHead className="text-right">Recovery</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {episodesSorted.map((ep) => {
                    const active = ep.id === selectedId;
                    return (
                      <TableRow key={ep.id} className={cn("cursor-pointer", active && "bg-white/[0.045] hover:bg-white/[0.055]")} onClick={() => setSelectedId(ep.id)}>
                        <TableCell className="font-mono text-xs font-medium">{ep.id}</TableCell>
                        <TableCell>
                          <Badge variant={ep.recovered ? "muted" : "negative"}>{ep.recovered ? "Recovered" : "Open"}</Badge>
                        </TableCell>
                        <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(ep.peakAt)}</TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{fmtMoney(ep.peakEquity, currency)}</TableCell>
                        <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(ep.troughAt)}</TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{fmtMoney(ep.troughEquity, currency)}</TableCell>
                        <TableCell className="tabular text-right">
                          <div className="font-mono text-xs font-semibold text-negative">−{fmtPct(ep.drawdownPct, 2)}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">−{fmtMoney(ep.drawdownAbs, currency)}</div>
                        </TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{fmtDuration(ep.durationSeconds)}</TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{ep.recoverySeconds === null ? "—" : fmtDuration(ep.recoverySeconds)}</TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{fmtDuration(ep.totalSeconds)}</TableCell>
                        <TableCell className="pr-5 text-right">
                          <ChevronRight className={cn("ml-auto h-4 w-4", active ? "text-foreground" : "text-muted-foreground")} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>

          {selectedEpisode ? (
            <Card>
              <CardHeader className="flex-col gap-3 space-y-0 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>Episode {selectedEpisode.id}</CardTitle>
                    <Badge variant={selectedEpisode.recovered ? "muted" : "negative"}>{selectedEpisode.recovered ? "Recovered" : "Open / not recovered"}</Badge>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Peak {fmtDate(selectedEpisode.peakAt)} → trough {fmtDate(selectedEpisode.troughAt)}
                    {selectedEpisode.recoveryAt ? ` → recovery ${fmtDate(selectedEpisode.recoveryAt)}` : " → not yet recovered"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-4 text-xs">
                  <div>
                    <div className="text-muted-foreground">Drawdown at trough</div>
                    <div className="tabular mt-0.5 font-mono font-semibold text-negative">−{fmtPct(selectedEpisode.drawdownPct, 2)} · −{fmtMoney(selectedEpisode.drawdownAbs, currency)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Closed-trade net in window</div>
                    <div className={cn("tabular mt-0.5 font-mono font-semibold", episodeTradeNet < 0 ? "text-negative" : episodeTradeNet > 0 ? "text-positive" : "text-foreground")}>
                      {fmtSignedMoney(episodeTradeNet, currency)} · {closedCount} trades
                    </div>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                {episodeLoading ? (
                  <div className="space-y-2">
                    {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
                  </div>
                ) : (
                  <>
                    <div>
                      <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Trade contributions (most negative first)</div>
                      {sortedTrades.length === 0 ? (
                        <div className="rounded-md border border-dashed border-border px-4 py-5 text-xs leading-relaxed text-muted-foreground">
                          No closed trades have a closing deal inside this window. The equity move may come from floating positions, swaps, commissions or cash flows shown below.
                        </div>
                      ) : (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Position</TableHead>
                              <TableHead>Symbol</TableHead>
                              <TableHead>Side</TableHead>
                              <TableHead className="text-right">Volume</TableHead>
                              <TableHead className="text-right">Magic</TableHead>
                              <TableHead>Closed in window (UTC)</TableHead>
                              <TableHead className="text-right">Net P/L</TableHead>
                              <TableHead className="text-right">Share of gross losses</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sortedTrades.slice(0, 40).map((t) => (
                              <TableRow key={t.key}>
                                <TableCell className="tabular font-mono text-xs text-muted-foreground">{t.positionId}</TableCell>
                                <TableCell className="font-mono text-xs font-medium">{t.symbol || "—"}</TableCell>
                                <TableCell><Badge variant={t.side === "buy" ? "positive" : t.side === "sell" ? "negative" : "muted"} className="capitalize">{t.side}</Badge></TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(t.volume, 2)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{t.magic}</TableCell>
                                <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(t.closeTime)}</TableCell>
                                <TableCell className={cn("tabular text-right font-mono text-xs font-medium", t.netProfit > 0 ? "text-positive" : t.netProfit < 0 ? "text-negative" : "text-muted-foreground")}>
                                  {fmtSignedMoney(t.netProfit, currency)}
                                </TableCell>
                                <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">
                                  {t.netProfit < 0 && contributingTotal > 0 ? fmtPct((Math.abs(t.netProfit) / contributingTotal) * 100, 1) : "—"}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                      {sortedTrades.length > 40 ? <p className="mt-2 text-[11px] text-muted-foreground">Showing the 40 largest loss contributors of {sortedTrades.length} trades closed in this window.</p> : null}
                    </div>

                    {negativeOpen.length > 0 ? (
                      <div>
                        <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Currently open positions opened before the episode ended (floating P/L today)</div>
                        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                          {negativeOpen.slice(0, 6).map((p) => (
                            <div key={String(p.id ?? p.ticket)} className="flex items-center justify-between gap-3 rounded-md border border-border/80 bg-background/40 px-3 py-2 text-xs">
                              <div className="min-w-0">
                                <div className="truncate font-mono font-medium text-foreground">{String(p.symbol)} · {String(p.position_type)} {fmtNumber(num(p.volume), 2)}</div>
                                <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">#{String(p.ticket)} · opened {fmtDate(String(p.opened_at))}</div>
                              </div>
                              <span className={cn("tabular shrink-0 font-mono font-medium", p.floating < 0 ? "text-negative" : "text-positive")}>{fmtSignedMoney(p.floating, currency)}</span>
                            </div>
                          ))}
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">Floating values are today's values, not the values at the episode trough. Snapshots do not store per-position history at each instant.</p>
                      </div>
                    ) : null}

                    <div>
                      <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Account cash events in window (deposits, withdrawals, adjustments)</div>
                      {cashEvents.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No balance, credit or adjustment deals were recorded during this episode. The equity move is trading-related or from marks on open positions.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {cashEvents.map((c) => (
                            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-background/40 px-3 py-2 text-xs">
                              <div className="flex items-center gap-2">
                                <Badge variant={c.amount >= 0 ? "positive" : "negative"} className="capitalize">{c.type}</Badge>
                                <span className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(c.time)}</span>
                                {c.comment ? <span className="text-muted-foreground">{c.comment}</span> : null}
                              </div>
                              <span className={cn("tabular font-mono font-medium", c.amount >= 0 ? "text-positive" : "text-negative")}>{fmtSignedMoney(c.amount, currency)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                        Cash deposits and withdrawals change balance and equity but are not trading profit. They can create or enlarge a peak, so always read the account events with the trade contributions.
                      </p>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ) : null}
        </>
      )}
    </div>
  );
}
