"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Clock3,
  Filter,
  Gauge,
  ListTree,
  PlugZap,
  RefreshCw,
  Server,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import type { AccountSnapshot, Deal, Position, RealtimeSnapshotPayload, StrategyAssignment } from "@mag3lab/shared-types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Kpi } from "@/components/kpi";
import { StatusPill } from "@/components/status-pill";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { normalizeDealRows, resolveStrategyAssignment, type AssignmentLike, type DealInput } from "@/lib/analytics";
import { computeConnectionState, findAccountCollector } from "@/lib/connection";
import { createClient } from "@/lib/supabase/client";
import { cn, errorMessage, fmtDate, fmtDuration, fmtMoney, fmtNumber, fmtPct, fmtSignedMoney, fmtTime, num, timeAgo } from "@/lib/utils";

interface CollectorEventRow {
  id: string;
  event_type: string;
  severity: "info" | "warning" | "error" | "critical";
  message: string;
  occurred_at: string;
}

function assignmentFor(row: { magic?: unknown; symbol?: unknown; comment?: unknown }, accountId: string, assignments: StrategyAssignment[]) {
  const pseudo = {
    accountId,
    magic: Math.trunc(num(row.magic)),
    symbol: String(row.symbol ?? ""),
    deals: [{ comment: (row.comment as string | null) ?? null } as unknown as DealInput],
  };
  return resolveStrategyAssignment(pseudo, assignments as unknown as AssignmentLike[]);
}

function strategyLabel(strategyId: string | null, strategies: Array<{ id: string; name: string }>): string {
  if (!strategyId) return "Unassigned";
  return strategies.find((s) => s.id === strategyId)?.name ?? "Assigned";
}

export default function LiveMonitorPage() {
  const {
    accounts,
    collectors,
    selectedAccount,
    selectedAccountId,
    strategies,
    assignments,
    revision,
    lastSnapshot,
    nowMs,
    metaLoading,
  } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [snapshot, setSnapshot] = React.useState<AccountSnapshot | null>(null);
  const [positions, setPositions] = React.useState<Position[]>([]);
  const [deals, setDeals] = React.useState<Deal[]>([]);
  const [events, setEvents] = React.useState<CollectorEventRow[]>([]);

  const [strategyFilter, setStrategyFilter] = React.useState("all");
  const [symbolFilter, setSymbolFilter] = React.useState("all");
  const [statusFilter, setStatusFilter] = React.useState<"open" | "closed" | "all">("open");

  React.useEffect(() => {
    setStrategyFilter("all");
    setSymbolFilter("all");
    setStatusFilter("open");
  }, [selectedAccountId]);

  const load = React.useCallback(async () => {
    if (!selectedAccountId) {
      setLoading(false);
      return;
    }
    try {
      const [snapRes, posRes, dealRes, evRes] = await Promise.all([
        supabase
          .from("account_snapshots")
          .select("*")
          .eq("account_id", selectedAccountId)
          .order("captured_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("positions")
          .select("*")
          .eq("account_id", selectedAccountId)
          .order("is_open", { ascending: false })
          .order("opened_at", { ascending: false })
          .limit(500),
        supabase
          .from("deals")
          .select("*")
          .eq("account_id", selectedAccountId)
          .order("executed_at", { ascending: false })
          .order("ticket", { ascending: false })
          .limit(160),
        supabase
          .from("collector_events")
          .select("id,event_type,severity,message,occurred_at")
          .eq("account_id", selectedAccountId)
          .order("occurred_at", { ascending: false })
          .limit(30),
      ]);
      const firstError = [snapRes, posRes, dealRes].find((r) => r.error)?.error;
      if (firstError) throw firstError;
      setSnapshot((snapRes.data as AccountSnapshot | null) ?? null);
      setPositions((posRes.data ?? []) as Position[]);
      setDeals((dealRes.data ?? []) as Deal[]);
      setEvents((evRes.data ?? []) as CollectorEventRow[]);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, supabase]);

  React.useEffect(() => {
    if (!selectedAccountId) return;
    void load();
  }, [load, revision, selectedAccountId]);

  const curr = selectedAccount?.currency ?? snapshot?.currency ?? "USD";
  const openPositions = React.useMemo(() => positions.filter((p) => p.is_open), [positions]);
  const floating = React.useMemo(
    () => openPositions.reduce((sum, p) => sum + num(p.profit) + num(p.swap) + num(p.commission), 0),
    [openPositions],
  );

  const realtimeMatches = !!lastSnapshot && lastSnapshot.account_id === selectedAccountId;
  const snapMs = snapshot ? Date.parse(snapshot.captured_at) : 0;
  const rtMs = realtimeMatches && lastSnapshot ? Date.parse(lastSnapshot.captured_at) : 0;
  const useRealtime = realtimeMatches && rtMs > snapMs;
  const rt: RealtimeSnapshotPayload | null = realtimeMatches ? lastSnapshot : null;

  const balance = useRealtime && rt ? rt.balance : snapshot ? num(snapshot.balance) : null;
  const equity = useRealtime && rt ? rt.equity : snapshot ? num(snapshot.equity) : null;
  const latestSnapshotAt = useRealtime && rt ? rt.captured_at : snapshot?.captured_at ?? null;
  const marginLevel = snapshot?.margin_level !== null && snapshot?.margin_level !== undefined ? num(snapshot.margin_level) : null;
  const marginFree = snapshot?.margin_free !== null && snapshot?.margin_free !== undefined ? num(snapshot.margin_free) : null;
  const margin = snapshot?.margin !== null && snapshot?.margin !== undefined ? num(snapshot.margin) : null;

  const collector = React.useMemo(() => findAccountCollector(selectedAccount, collectors), [collectors, selectedAccount]);
  const connection = computeConnectionState({ collector, lastSnapshotAt: latestSnapshotAt, nowMs });

  const symbolOptions = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of positions) if (p.symbol) set.add(p.symbol);
    for (const d of deals) if (d.symbol) set.add(d.symbol);
    return [...set].sort();
  }, [deals, positions]);

  const strategyOptions = React.useMemo(
    () => [...strategies].sort((a, b) => a.name.localeCompare(b.name)),
    [strategies],
  );

  const filteredPositions = React.useMemo(() => {
    return positions.filter((p) => {
      if (statusFilter === "open" && !p.is_open) return false;
      if (statusFilter === "closed" && p.is_open) return false;
      if (symbolFilter !== "all" && p.symbol !== symbolFilter) return false;
      if (strategyFilter !== "all") {
        const a = assignmentFor(p, selectedAccountId ?? p.account_id, assignments);
        if (strategyFilter === "unassigned" && a) return false;
        if (strategyFilter !== "unassigned" && a?.strategy_id !== strategyFilter) return false;
      }
      return true;
    });
  }, [assignments, positions, selectedAccountId, strategyFilter, statusFilter, symbolFilter]);

  const filteredDeals = React.useMemo(() => {
    return deals.filter((d) => {
      if (symbolFilter !== "all" && (d.symbol ?? "") !== symbolFilter) return false;
      if (strategyFilter !== "all") {
        const a = assignmentFor(d, selectedAccountId ?? d.account_id, assignments);
        if (strategyFilter === "unassigned" && a) return false;
        if (strategyFilter !== "unassigned" && a?.strategy_id !== strategyFilter) return false;
      }
      return true;
    });
  }, [assignments, deals, selectedAccountId, strategyFilter, symbolFilter]);

  const feed = React.useMemo(() => {
    type FeedItem = { id: string; time: string; kind: "collector" | "deal" | "position"; tone: "neutral" | "positive" | "negative" | "warning"; title: string; detail: string };
    const items: FeedItem[] = [];
    for (const e of events) {
      items.push({
        id: `ev-${e.id}`,
        time: e.occurred_at,
        kind: "collector",
        tone: e.severity === "error" || e.severity === "critical" ? "negative" : e.severity === "warning" ? "warning" : "neutral",
        title: e.event_type.replace(/_/g, " "),
        detail: e.message || "Collector event",
      });
    }
    for (const d of deals.slice(0, 16)) {
      const net = num(d.profit) + num(d.commission) + num(d.swap) + num(d.fee);
      const closing = ["out", "out_by", "inout"].includes(d.entry_type);
      items.push({
        id: `deal-${d.id}`,
        time: d.executed_at,
        kind: "deal",
        tone: closing ? (net > 0 ? "positive" : net < 0 ? "negative" : "neutral") : "neutral",
        title: `${d.symbol ?? "Account"} ${d.deal_type} · ${d.entry_type.replace("_", " ")}`,
        detail: `Deal #${d.ticket} · ${fmtNumber(num(d.volume), 2)} lots @ ${fmtNumber(num(d.price), 5)}${closing ? ` · net ${fmtSignedMoney(net, curr)}` : " · opening deal"}`,
      });
    }
    for (const p of openPositions.slice(0, 12)) {
      items.push({
        id: `pos-${p.id}`,
        time: p.opened_at,
        kind: "position",
        tone: "neutral",
        title: `Position opened · ${p.symbol} ${p.position_type}`,
        detail: `Ticket #${p.ticket} · ${fmtNumber(num(p.volume), 2)} lots @ ${fmtNumber(num(p.price_open), 5)} · magic ${p.magic}`,
      });
    }
    return items.sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).slice(0, 24);
  }, [curr, deals, events, openPositions]);

  const downloadUrl =
    process.env.NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL ??
    "https://raw.githubusercontent.com/princessekiboobo-dev/mag3fade-lab/main/downloads/mag3lab-collector.zip";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Live Monitor"
        description="Real-time account metrics, open positions, deals, event feed and collector health. Read-only: no trade actions exist."
        actions={
          selectedAccount ? (
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
          ) : null
        }
      />

      {error ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-medium">Live data could not be loaded</div>
            <div className="mt-0.5 text-xs text-negative/90">{error}</div>
          </div>
        </div>
      ) : null}

      {!selectedAccount && !metaLoading ? (
        <EmptyState
          icon={Activity}
          title="No account selected"
          description="Connect a collector to see live positions, deals and account health. Mag3Lab does not display placeholder market data."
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
                  Download collector
                </a>
              </Button>
            </>
          }
        />
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi label="Balance" value={balance === null ? "—" : fmtMoney(balance, curr)} sub={latestSnapshotAt ? `Snapshot ${timeAgo(latestSnapshotAt, nowMs)}` : "No snapshot yet"} icon={Wallet} loading={loading && !snapshot} />
            <Kpi label="Equity" value={equity === null ? "—" : fmtMoney(equity, curr)} sub={equity !== null && balance !== null ? `Balance + ${fmtSignedMoney(equity - balance, curr)}` : undefined} icon={Activity} loading={loading && !snapshot} />
            <Kpi
              label="Floating P/L"
              value={fmtSignedMoney(floating, curr)}
              tone={floating > 0 ? "positive" : floating < 0 ? "negative" : "neutral"}
              sub={`${openPositions.length} open · includes swap & commission`}
              icon={floating >= 0 ? ArrowUpRight : ArrowDownRight}
            />
            <Kpi
              label="Margin level"
              value={marginLevel === null ? "—" : `${fmtNumber(marginLevel, 1)}%`}
              sub={marginFree !== null ? `Free margin ${fmtMoney(marginFree, curr)} · used ${margin === null ? "—" : fmtMoney(margin, curr)}` : "Not reported in latest snapshot"}
              icon={Gauge}
            />
            <Kpi label="Open positions" value={String(openPositions.length)} sub={`${new Set(openPositions.map((p) => p.symbol)).size} symbols`} icon={ListTree} />
            <Kpi
              label="Data freshness"
              value={latestSnapshotAt ? timeAgo(latestSnapshotAt, nowMs) : "—"}
              sub={`Last update ${latestSnapshotAt ? fmtTime(latestSnapshotAt) : "—"} UTC · ${realtimeMatches && useRealtime ? "pushed by realtime" : "from stored snapshot"}`}
              tone={connection.stale ? "warning" : "neutral"}
              icon={Clock3}
            />
          </section>

          {connection.state !== "connected" ? (
            <div
              className={cn(
                "flex flex-col gap-2.5 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
                connection.state === "offline" ? "border-negative/25 bg-negative/[0.07]" : "border-warning/25 bg-warning/[0.06]",
              )}
            >
              <div className="flex items-start gap-3">
                <StatusPill state={connection.state} label={connection.label} animate={false} />
                <div className="text-xs leading-relaxed text-muted-foreground">
                  <span className="text-foreground">{connection.detail}</span>{" "}
                  {connection.state !== "synchronising" ? "Displayed values are the latest stored data and may be stale." : null}
                </div>
              </div>
              <Button asChild variant="secondary" size="sm" className="shrink-0 self-start sm:self-auto">
                <Link href="/settings">Troubleshoot collector</Link>
              </Button>
            </div>
          ) : null}

          <Card>
            <CardHeader className="flex-col gap-3 space-y-0 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Filter className="h-3.5 w-3.5 text-muted-foreground" />
                  Live filters
                </CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  Account selection is in the top bar. Filters apply to the positions and deals tables.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="min-w-[150px] space-y-1">
                  <Label htmlFor="live-strategy">Strategy</Label>
                  <Select id="live-strategy" value={strategyFilter} onChange={(e) => setStrategyFilter(e.target.value)} className="h-8 text-xs">
                    <option value="all">All strategies</option>
                    {strategyOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                    <option value="unassigned">Unassigned</option>
                  </Select>
                </div>
                <div className="min-w-[130px] space-y-1">
                  <Label htmlFor="live-symbol">Symbol</Label>
                  <Select id="live-symbol" value={symbolFilter} onChange={(e) => setSymbolFilter(e.target.value)} className="h-8 text-xs">
                    <option value="all">All symbols</option>
                    {symbolOptions.map((symbol) => (
                      <option key={symbol} value={symbol}>
                        {symbol}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="min-w-[120px] space-y-1">
                  <Label htmlFor="live-status">Position status</Label>
                  <Select id="live-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "open" | "closed" | "all")} className="h-8 text-xs">
                    <option value="open">Open</option>
                    <option value="closed">Closed</option>
                    <option value="all">All</option>
                  </Select>
                </div>
              </div>
            </CardHeader>
          </Card>

          <section className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Positions</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {filteredPositions.length} shown · {openPositions.length} open · {positions.length} stored
                  </p>
                </div>
                <Badge variant="muted">{statusFilter === "all" ? "All statuses" : statusFilter === "open" ? "Open only" : "Closed only"}</Badge>
              </CardHeader>
              {loading && positions.length === 0 ? (
                <CardContent className="space-y-2">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-9 w-full" />
                  ))}
                </CardContent>
              ) : filteredPositions.length === 0 ? (
                <CardContent>
                  <EmptyState
                    compact
                    icon={Activity}
                    title={openPositions.length === 0 ? "No open positions" : "No positions match these filters"}
                    description={openPositions.length === 0 ? "Open trades appear here from the collector's 1-second position snapshots." : "Change the strategy, symbol or status filter."}
                  />
                </CardContent>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Ticket</TableHead>
                        <TableHead>Symbol</TableHead>
                        <TableHead>Side</TableHead>
                        <TableHead className="text-right">Volume</TableHead>
                        <TableHead className="text-right">Open</TableHead>
                        <TableHead className="text-right">Current</TableHead>
                        <TableHead className="text-right">SL / TP</TableHead>
                        <TableHead className="text-right">Floating P/L</TableHead>
                        <TableHead>Strategy</TableHead>
                        <TableHead>Magic</TableHead>
                        <TableHead>Opened (UTC)</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredPositions.slice(0, 200).map((p) => {
                        const pnl = num(p.profit) + num(p.swap) + num(p.commission);
                        const assignment = assignmentFor(p, selectedAccountId ?? p.account_id, assignments);
                        return (
                          <TableRow key={p.id}>
                            <TableCell className="tabular font-mono text-xs text-muted-foreground">{p.ticket}</TableCell>
                            <TableCell className="font-mono text-xs font-medium">{p.symbol}</TableCell>
                            <TableCell>
                              <Badge variant={p.position_type === "buy" ? "positive" : p.position_type === "sell" ? "negative" : "muted"} className="capitalize">
                                {p.position_type}
                              </Badge>
                            </TableCell>
                            <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(p.volume), 2)}</TableCell>
                            <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(p.price_open), 5)}</TableCell>
                            <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(p.price_current), 5)}</TableCell>
                            <TableCell className="tabular text-right font-mono text-[11px] text-muted-foreground">
                              {p.sl !== null ? fmtNumber(num(p.sl), 5) : "—"} / {p.tp !== null ? fmtNumber(num(p.tp), 5) : "—"}
                            </TableCell>
                            <TableCell className={cn("tabular text-right font-mono text-xs font-medium", pnl > 0 ? "text-positive" : pnl < 0 ? "text-negative" : "text-muted-foreground")}>
                              {fmtSignedMoney(pnl, curr)}
                            </TableCell>
                            <TableCell className="text-xs">
                              <Badge variant={assignment ? "default" : "muted"}>{strategyLabel(assignment?.strategy_id ?? null, strategies)}</Badge>
                            </TableCell>
                            <TableCell className="tabular font-mono text-xs text-muted-foreground">{p.magic}</TableCell>
                            <TableCell className="tabular font-mono text-[11px] text-muted-foreground" title={fmtDate(p.opened_at)}>
                              {fmtDate(p.opened_at, false)} {fmtTime(p.opened_at)}
                            </TableCell>
                            <TableCell>
                              <Badge variant={p.is_open ? "positive" : "muted"}>{p.is_open ? "Open" : "Closed"}</Badge>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  <div className="border-t border-border px-5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                    Closed rows show the last position snapshot before the ticket left the open-position set. Realised results are calculated from immutable deals.
                    {filteredPositions.length > 200 ? " Showing the first 200 matching positions." : ""}
                  </div>
                </>
              )}
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Collector health</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Latest heartbeat and terminal state</p>
                </div>
                {selectedAccount ? <StatusPill state={connection.state} label={connection.label} /> : null}
              </CardHeader>
              <CardContent className="space-y-3">
                {collector ? (
                  <>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="text-muted-foreground">Collector</div>
                        <div className="mt-0.5 truncate font-medium text-foreground">{collector.name}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Version</div>
                        <div className="mt-0.5 font-mono text-foreground">{collector.version ?? "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Last heartbeat</div>
                        <div className="tabular mt-0.5 font-mono text-foreground">{collector.last_seen_at ? timeAgo(collector.last_seen_at, nowMs) : "never"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Heartbeat latency</div>
                        <div className="tabular mt-0.5 font-mono text-foreground">{collector.last_latency_ms !== null ? `${collector.last_latency_ms} ms` : "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Snapshot age</div>
                        <div className="tabular mt-0.5 font-mono text-foreground">{fmtDuration(connection.snapshotAgeSeconds)}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Local queue depth</div>
                        <div className="tabular mt-0.5 font-mono text-foreground">
                          {collector.metadata && typeof collector.metadata.local_queue_depth === "number" ? collector.metadata.local_queue_depth : "—"}
                        </div>
                      </div>
                    </div>
                    <div className="rounded-md border border-border/70 bg-background/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                      {connection.detail}
                    </div>
                    {collector.last_error ? (
                      <div className="rounded-md border border-negative/25 bg-negative/[0.07] px-3 py-2.5 text-xs leading-relaxed text-negative">
                        {collector.last_error}
                      </div>
                    ) : null}
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      <Server className="h-3.5 w-3.5" />
                      {collector.hostname ?? "Windows VPS"} · {collector.platform ?? "windows"}
                    </div>
                  </>
                ) : (
                  <EmptyState compact icon={PlugZap} title="No active collector" description="Generate a pairing code in Connections & Settings, then run install.bat on the Windows VPS." action={<Button asChild size="sm" variant="secondary"><Link href="/settings">Open settings</Link></Button>} />
                )}
              </CardContent>
            </Card>
          </section>

          <section className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Recent deals</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Latest {deals.length} deals for this account · filters apply where a symbol or strategy can be resolved</p>
                </div>
                <Badge variant="muted">{filteredDeals.length} shown</Badge>
              </CardHeader>
              {filteredDeals.length === 0 ? (
                <CardContent>
                  <EmptyState compact icon={Activity} title="No deals match" description={deals.length === 0 ? "Deal history is synchronised every 15 seconds and backfilled for the configured period." : "Change the strategy or symbol filter."} />
                </CardContent>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time (UTC)</TableHead>
                      <TableHead>Deal</TableHead>
                      <TableHead>Symbol</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Entry</TableHead>
                      <TableHead className="text-right">Volume</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                      <TableHead className="text-right">Net P/L</TableHead>
                      <TableHead>Strategy</TableHead>
                      <TableHead className="text-right">Magic</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredDeals.slice(0, 80).map((d) => {
                      const net = num(d.profit) + num(d.commission) + num(d.swap) + num(d.fee);
                      const closing = ["out", "out_by", "inout"].includes(d.entry_type);
                      const a = assignmentFor(d, selectedAccountId ?? d.account_id, assignments);
                      return (
                        <TableRow key={d.id}>
                          <TableCell className="tabular font-mono text-[11px] text-muted-foreground" title={fmtDate(d.executed_at)}>
                            {fmtDate(d.executed_at, false)} {fmtTime(d.executed_at)}
                          </TableCell>
                          <TableCell className="tabular font-mono text-xs text-muted-foreground">{d.ticket}</TableCell>
                          <TableCell className="font-mono text-xs font-medium">{d.symbol ?? "—"}</TableCell>
                          <TableCell>
                            <Badge variant={d.deal_type === "buy" ? "positive" : d.deal_type === "sell" ? "negative" : "muted"} className="capitalize">
                              {d.deal_type}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs capitalize text-muted-foreground">{d.entry_type.replace("_", " ")}</TableCell>
                          <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(d.volume), 2)}</TableCell>
                          <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(num(d.price), 5)}</TableCell>
                          <TableCell className={cn("tabular text-right font-mono text-xs font-medium", !closing ? "text-muted-foreground" : net > 0 ? "text-positive" : net < 0 ? "text-negative" : "text-muted-foreground")}>
                            {closing ? fmtSignedMoney(net, curr) : "—"}
                          </TableCell>
                          <TableCell className="text-xs">
                            <Badge variant={a ? "default" : "muted"}>{strategyLabel(a?.strategy_id ?? null, strategies)}</Badge>
                          </TableCell>
                          <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{d.magic}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Trading & collector event feed</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Newest first · deals, position opens and collector logs</p>
              </CardHeader>
              <CardContent className="p-0">
                {feed.length === 0 ? (
                  <div className="px-5 py-8">
                    <EmptyState compact icon={ListTree} title="No events yet" description="Events appear as soon as deals, positions or collector logs arrive." />
                  </div>
                ) : (
                  <ul className="max-h-[560px] divide-y divide-border/60 overflow-y-auto">
                    {feed.map((item) => (
                      <li key={item.id} className="flex gap-3 px-5 py-3">
                        <span
                          className={cn(
                            "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                            item.tone === "positive"
                              ? "bg-positive"
                              : item.tone === "negative"
                                ? "bg-negative"
                                : item.tone === "warning"
                                  ? "bg-warning"
                                  : "bg-muted-foreground",
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-3">
                            <p className="truncate text-xs font-medium capitalize text-foreground">{item.title}</p>
                            <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground" title={fmtDate(item.time)}>
                              {timeAgo(item.time, nowMs)}
                            </span>
                          </div>
                          <p className="mt-0.5 break-words text-[11px] leading-relaxed text-muted-foreground">{item.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </section>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Freshness rule: Connected requires a collector heartbeat within 25 seconds and an account snapshot within 20 seconds. Delayed means the heartbeat is recent but data is late. Offline means no heartbeat for more than 60 seconds or the MT5 terminal is disconnected. Stale values are always labelled.
          </p>
        </>
      )}
    </div>
  );
}
