"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ChevronDown, GitCompareArrows, Plus, RefreshCw, ShieldAlert, X } from "lucide-react";
import type { Backtest, StrategyVersion } from "@mag3lab/shared-types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  buildClosedTrades,
  normalizeDealRows,
  resolveStrategyAssignment,
  summarizeTrades,
  type Trade,
} from "@/lib/analytics";
import { createClient } from "@/lib/supabase/client";
import { fetchAccountDeals, fetchOpenPositions } from "@/lib/queries";
import { cn, errorMessage, fmtDate, fmtMoney, fmtNumber, fmtPct, fmtRatio, fmtSignedMoney, num, numOrNull } from "@/lib/utils";

interface ConditionField {
  key: string;
  label: string;
  value: (b: Backtest) => string;
}

const CONDITION_FIELDS: ConditionField[] = [
  { key: "source", label: "Report format", value: (b) => (b.source_format === "mt5_html" ? "MT5 HTML" : b.source_format === "csv_deals" ? "MT5 Deals CSV" : "Trade CSV") },
  { key: "symbol", label: "Symbol", value: (b) => b.symbol ?? "Not specified" },
  { key: "timeframe", label: "Timeframe", value: (b) => b.timeframe ?? "Not specified" },
  { key: "period", label: "Testing period", value: (b) => `${b.period_start ? fmtDate(b.period_start, false) : "not set"} → ${b.period_end ? fmtDate(b.period_end, false) : "not set"}` },
  { key: "deposit", label: "Initial deposit", value: (b) => (b.initial_deposit === null ? "Not specified" : `${fmtNumber(num(b.initial_deposit), 2)} ${b.currency ?? "units"}`) },
  { key: "currency", label: "Currency", value: (b) => b.currency ?? "Not specified" },
];

function dateOnly(value: string | null): string {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

function tradesPerWeekFromBacktest(b: Backtest): number | null {
  if (b.total_trades === null || b.period_start === null || b.period_end === null) return null;
  const start = Date.parse(b.period_start);
  const end = Date.parse(b.period_end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const weeks = Math.max((end - start) / (7 * 86_400_000), 1 / 7);
  return b.total_trades / weeks;
}

function signed(v: number, currency: string | null): string {
  return currency ? fmtSignedMoney(v, currency) : `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNumber(Math.abs(v), 2)}`;
}

function money(v: number, currency: string | null): string {
  return currency ? fmtMoney(v, currency) : fmtNumber(v, 2);
}

export default function VersionComparisonPage() {
  const { user, strategies, versions, assignments, selectedAccount, selectedAccountId, revision, refreshMeta, metaLoading } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [backtests, setBacktests] = React.useState<Backtest[]>([]);
  const [deals, setDeals] = React.useState<Array<Record<string, unknown>>>([]);
  const [openTickets, setOpenTickets] = React.useState<Set<number>>(new Set());
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [selectedStrategyId, setSelectedStrategyId] = React.useState("");
  const [choices, setChoices] = React.useState<Record<string, string>>({});
  const [showVersionForm, setShowVersionForm] = React.useState(false);
  const [newVersion, setNewVersion] = React.useState("");
  const [newNotes, setNewNotes] = React.useState("");

  const load = React.useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    try {
      const [btRes, dealRows, positions] = await Promise.all([
        supabase.from("backtests").select("*").order("imported_at", { ascending: false }),
        selectedAccountId ? fetchAccountDeals(supabase, selectedAccountId, 20_000) : Promise.resolve([]),
        selectedAccountId ? fetchOpenPositions(supabase, selectedAccountId) : Promise.resolve([]),
      ]);
      if (btRes.error) throw btRes.error;
      setBacktests((btRes.data ?? []) as Backtest[]);
      setDeals(dealRows);
      setOpenTickets(new Set(positions.map((p) => Math.trunc(num(p.ticket)))));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, supabase, user?.id]);

  React.useEffect(() => {
    void load();
  }, [load, revision]);

  React.useEffect(() => {
    if (strategies.length === 0) {
      setSelectedStrategyId("");
      return;
    }
    setSelectedStrategyId((prev) => {
      if (prev && strategies.some((s) => s.id === prev)) return prev;
      return strategies.find((s) => s.slug === "mag3fade")?.id ?? strategies[0]!.id;
    });
  }, [strategies]);

  const selectedStrategy = React.useMemo(
    () => strategies.find((s) => s.id === selectedStrategyId) ?? null,
    [selectedStrategyId, strategies],
  );
  const strategyVersions = React.useMemo(
    () => versions.filter((v) => v.strategy_id === selectedStrategyId),
    [selectedStrategyId, versions],
  );

  const liveTrades = React.useMemo(
    () => buildClosedTrades(normalizeDealRows(deals), openTickets),
    [deals, openTickets],
  );

  const backtestsForVersion = React.useCallback(
    (versionId: string) =>
      backtests
        .filter((b) => b.strategy_version_id === versionId)
        .sort((a, b) => Date.parse(b.imported_at) - Date.parse(a.imported_at)),
    [backtests],
  );

  const chosenBacktest = React.useCallback(
    (versionId: string): Backtest | null => {
      const list = backtestsForVersion(versionId);
      if (list.length === 0) return null;
      const chosenId = choices[versionId];
      return list.find((b) => b.id === chosenId) ?? list[0]!;
    },
    [backtestsForVersion, choices],
  );

  const liveForVersion = React.useCallback(
    (version: StrategyVersion): Trade[] =>
      liveTrades.filter((t) => {
        const a = resolveStrategyAssignment(t, assignments);
        return a?.strategy_id === version.strategy_id && a.strategy_version_id === version.id;
      }),
    [assignments, liveTrades],
  );

  const liveSummaries = React.useMemo(() => {
    const map = new Map<string, ReturnType<typeof summarizeTrades>>();
    for (const v of strategyVersions) map.set(v.id, summarizeTrades(liveForVersion(v)));
    return map;
  }, [liveForVersion, strategyVersions]);

  const chosenPairs = React.useMemo(
    () => strategyVersions.map((v) => ({ version: v, backtest: chosenBacktest(v.id) })).filter((p): p is { version: StrategyVersion; backtest: Backtest } => p.backtest !== null),
    [chosenBacktest, strategyVersions],
  );

  const conditionDiffs = React.useMemo(() => {
    if (chosenPairs.length < 2) return [];
    const diffs: Array<{ label: string; values: Array<{ version: string; value: string }> }> = [];
    for (const field of CONDITION_FIELDS) {
      const values = chosenPairs.map((p) => ({
        version: p.version.version,
        value: field.key === "period" ? `${dateOnly(p.backtest.period_start)}|${dateOnly(p.backtest.period_end)}` : field.value(p.backtest),
      }));
      if (new Set(values.map((v) => v.value)).size > 1) {
        diffs.push({
          label: field.label,
          values: chosenPairs.map((p, i) => ({ version: p.version.version, value: field.value(p.backtest) + (values[i] ? "" : "") })),
        });
      }
    }
    return diffs;
  }, [chosenPairs]);

  const chosenConditionsSame = chosenPairs.length >= 2 && conditionDiffs.length === 0;
  const currency = selectedAccount?.currency ?? "USD";
  const accountLabel = selectedAccount ? `${selectedAccount.login}${selectedAccount.broker_server ? ` · ${selectedAccount.broker_server}` : ""}` : "No account selected";

  const unversionedBacktests = React.useMemo(
    () => backtests.filter((b) => b.strategy_id === selectedStrategyId && b.strategy_version_id === null).length,
    [backtests, selectedStrategyId],
  );

  async function registerVersion(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !selectedStrategy) return;
    const v = newVersion.trim();
    if (!v) {
      setActionError("Enter a version name, for example V2.");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const { error: insertError } = await supabase.from("strategy_versions").insert({
        owner_id: user.id,
        strategy_id: selectedStrategy.id,
        version: v,
        notes: newNotes.trim() || null,
      });
      if (insertError) throw insertError;
      setNewVersion("");
      setNewNotes("");
      setShowVersionForm(false);
      await refreshMeta();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Research"
        title="Version Comparison"
        description="Compare backtest and live performance across EA versions. Backtest and live figures are always labelled separately, and differing test conditions are shown before any comparison."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setShowVersionForm((v) => !v)} disabled={!selectedStrategy}>
              {showVersionForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {showVersionForm ? "Close" : "Register version"}
            </Button>
          </>
        }
      />

      {error || actionError ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <div className="flex items-start gap-2.5"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{error ?? actionError}</span></div>
          <button type="button" onClick={() => { setError(null); setActionError(null); }} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}

      {strategies.length === 0 && !metaLoading ? (
        <EmptyState icon={GitCompareArrows} title="No strategies to compare" description="Create a strategy and at least two versions, then import backtests for each version." action={<Button asChild><Link href="/strategies">Open Strategy Intelligence</Link></Button>} />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
                <div className="w-full sm:w-[260px]">
                  <Label htmlFor="version-strategy" className="mb-1.5 block">Strategy</Label>
                  <Select id="version-strategy" value={selectedStrategyId} onChange={(e) => { setSelectedStrategyId(e.target.value); setChoices({}); }} className="font-medium">
                    {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                </div>
                <div className="text-xs leading-relaxed text-muted-foreground sm:max-w-md">
                  <span className="text-foreground">{strategyVersions.length} registered {strategyVersions.length === 1 ? "version" : "versions"}</span> · live basis: {accountLabel} · realised closed-trade attribution uses the current magic-number mapping.
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="secondary" size="sm"><Link href="/backtests">Import backtests</Link></Button>
                <Button asChild variant="ghost" size="sm"><Link href="/strategies">Manage mappings</Link></Button>
              </div>
            </CardContent>
          </Card>

          {showVersionForm && selectedStrategy ? (
            <Card>
              <CardHeader><CardTitle>Register a version for {selectedStrategy.name}</CardTitle></CardHeader>
              <CardContent>
                <form onSubmit={registerVersion} className="grid gap-4 md:grid-cols-[200px_1fr_auto] md:items-end">
                  <div className="space-y-1.5">
                    <Label htmlFor="compare-version-name">Version name</Label>
                    <Input id="compare-version-name" value={newVersion} onChange={(e) => setNewVersion(e.target.value)} placeholder="V2" maxLength={80} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="compare-version-notes">Notes (optional)</Label>
                    <Input id="compare-version-notes" value={newNotes} onChange={(e) => setNewNotes(e.target.value)} placeholder="What changed in this EA version" maxLength={240} />
                  </div>
                  <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Register version"}</Button>
                </form>
              </CardContent>
            </Card>
          ) : null}

          {loading && backtests.length === 0 ? (
            <Skeleton className="h-[380px]" />
          ) : strategyVersions.length === 0 ? (
            <EmptyState
              icon={GitCompareArrows}
              title={`No versions registered for ${selectedStrategy?.name ?? "this strategy"}`}
              description="Register V1, V2, V3 and later EA versions. Then import a backtest for each version and map live magic numbers to the version that is running."
              action={<Button onClick={() => setShowVersionForm(true)}><Plus className="h-4 w-4" />Register first version</Button>}
            />
          ) : (
            <>
              <section className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
                <Card>
                  <CardHeader className="flex-row items-center justify-between space-y-0">
                    <div>
                      <CardTitle>Test-condition comparison</CardTitle>
                      <p className="mt-1 text-xs text-muted-foreground">Latest (or selected) backtest for each version · these conditions decide whether a backtest comparison is fair</p>
                    </div>
                    {chosenPairs.length >= 2 ? (
                      <Badge variant={chosenConditionsSame ? "positive" : "warning"}>
                        {chosenConditionsSame ? "Matching listed conditions" : "Conditions differ"}
                      </Badge>
                    ) : null}
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {chosenPairs.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border px-4 py-5 text-xs leading-relaxed text-muted-foreground">
                        No registered version has a backtest yet. Import a report in Backtest Laboratory and assign it to a version.
                      </div>
                    ) : (
                      <>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {chosenPairs.map(({ version, backtest }) => (
                            <div key={version.id} className="rounded-md border border-border bg-background/40 p-3.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-foreground">{version.version}</span>
                                <span className="truncate text-[11px] text-muted-foreground" title={backtest.name}>{backtest.name}</span>
                              </div>
                              <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                                {CONDITION_FIELDS.map((field) => (
                                  <div key={field.key} className="min-w-0">
                                    <dt className="text-muted-foreground">{field.label}</dt>
                                    <dd className="mt-0.5 break-words font-mono text-foreground">{field.value(backtest)}</dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          ))}
                        </div>
                        {chosenPairs.length >= 2 ? (
                          chosenConditionsSame ? (
                            <div className="flex items-start gap-2.5 rounded-md border border-positive/25 bg-positive/[0.07] px-3.5 py-2.5 text-xs leading-relaxed text-positive">
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              These versions&apos; selected backtests use the same listed conditions. They can be compared on these metrics, but always read the sample size and trade distribution too.
                            </div>
                          ) : (
                            <div className="rounded-md border border-warning/25 bg-warning/[0.07] px-3.5 py-3 text-xs leading-relaxed text-warning">
                              <div className="mb-1.5 flex items-center gap-2 font-medium"><AlertTriangle className="h-3.5 w-3.5" />Test conditions differ — do not treat these backtests as directly comparable.</div>
                              <ul className="space-y-1">
                                {conditionDiffs.map((d) => (
                                  <li key={d.label}>
                                    <span className="font-medium">{d.label}:</span> {d.values.map((v) => `${v.version} = ${v.value}`).join(" · ")}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )
                        ) : (
                          <p className="text-[11px] leading-relaxed text-muted-foreground">Two versions with backtests are needed to check condition differences.</p>
                        )}
                      </>
                    )}
                    {unversionedBacktests > 0 ? (
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {unversionedBacktests} backtest{unversionedBacktests === 1 ? " is" : "s are"} assigned to this strategy without a version and {unversionedBacktests === 1 ? "is" : "are"} not included in this comparison.
                      </p>
                    ) : null}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader><CardTitle>How to read this comparison</CardTitle></CardHeader>
                  <CardContent className="space-y-3 text-xs leading-relaxed text-muted-foreground">
                    <div className="rounded-md border border-border/70 bg-background/40 p-3">
                      <div className="mb-1 font-medium text-foreground">Backtest rows</div>
                      Values come from the imported MT5 report and its parsed closing deals. Max drawdown is the report&apos;s equity drawdown maximal (falling back to balance drawdown maximal). Frequency uses the report&apos;s testing period when both dates are known.
                    </div>
                    <div className="rounded-md border border-border/70 bg-background/40 p-3">
                      <div className="mb-1 font-medium text-foreground">Live rows</div>
                      Values come from closed trades on {accountLabel} whose current magic mapping points to that version. Net P/L includes commission, swap and fee. Drawdown is the peak-to-trough decline of cumulative net P/L — not account equity drawdown. Frequency is closed trades per week over the loaded history.
                    </div>
                    <div className="rounded-md border border-warning/20 bg-warning/[0.05] p-3 text-[11px]">
                      Live and backtest results are never directly comparable: live trading includes execution, spread, slippage, latency and changing market conditions. Backtest conditions also differ from live if the symbol, timeframe, period or deposit differ.
                    </div>
                  </CardContent>
                </Card>
              </section>

              <Card>
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle>Performance comparison · Backtest vs Live</CardTitle>
                    <p className="mt-1 text-xs text-muted-foreground">Choose which imported backtest represents each version. Live figures refresh with the selected account.</p>
                  </div>
                  <Badge variant="muted">{strategyVersions.length} versions</Badge>
                </CardHeader>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Version</TableHead>
                      <TableHead>Basis</TableHead>
                      <TableHead className="text-right">Trades</TableHead>
                      <TableHead className="text-right">Net result</TableHead>
                      <TableHead className="text-right">Profit factor</TableHead>
                      <TableHead className="text-right">Win rate</TableHead>
                      <TableHead className="text-right">Expectancy</TableHead>
                      <TableHead className="text-right">Drawdown</TableHead>
                      <TableHead className="text-right">Recovery factor</TableHead>
                      <TableHead className="text-right">Frequency</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {strategyVersions.map((version) => {
                      const btList = backtestsForVersion(version.id);
                      const bt = chosenBacktest(version.id);
                      const live = liveSummaries.get(version.id) ?? summarizeTrades([]);
                      const liveCount = live.totalTrades;
                      const btCurrency = bt?.currency ?? null;
                      const btFreq = bt ? tradesPerWeekFromBacktest(bt) : null;
                      return (
                        <React.Fragment key={version.id}>
                          <TableRow className="border-b-0 bg-white/[0.018] hover:bg-white/[0.018]">
                            <TableCell rowSpan={2} className="w-[220px] max-w-[260px] whitespace-normal border-b border-border/60 align-top">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-foreground">{version.version}</span>
                                <Badge variant={bt ? "default" : "muted"}>{bt ? "Has backtest" : "No backtest"}</Badge>
                              </div>
                              {version.notes ? <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{version.notes}</p> : null}
                              {btList.length > 0 ? (
                                <div className="mt-2.5">
                                  <div className="mb-1 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">Backtest source</div>
                                  <div className="relative">
                                    <Select
                                      aria-label={`Backtest for ${version.version}`}
                                      value={bt?.id ?? ""}
                                      onChange={(e) => setChoices((prev) => ({ ...prev, [version.id]: e.target.value }))}
                                      className="h-7 bg-background pr-7 text-[11px]"
                                    >
                                      {btList.map((b) => (
                                        <option key={b.id} value={b.id}>{b.name} · {fmtDate(b.imported_at, false)}</option>
                                      ))}
                                    </Select>
                                  </div>
                                </div>
                              ) : null}
                            </TableCell>
                            <TableCell>
                              <Badge variant="muted">Backtest</Badge>
                              <span className="ml-2 text-[11px] text-muted-foreground">
                                {bt ? `${dateOnly(bt.period_start) || "?"} → ${dateOnly(bt.period_end) || "?"}` : "—"}
                              </span>
                            </TableCell>
                            {bt ? (
                              <>
                                <TableCell className="tabular text-right font-mono text-xs">{bt.total_trades === null ? "Not available" : bt.total_trades}</TableCell>
                                <TableCell className={cn("tabular text-right font-mono text-xs font-medium", bt.net_profit === null ? "text-muted-foreground" : num(bt.net_profit) > 0 ? "text-positive" : num(bt.net_profit) < 0 ? "text-negative" : "text-foreground")}>
                                  {bt.net_profit === null ? "Not available" : signed(num(bt.net_profit), btCurrency)}
                                </TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{bt.profit_factor === null ? "Not available" : fmtRatio(num(bt.profit_factor))}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{bt.win_rate === null ? "Not available" : fmtPct(num(bt.win_rate), 2)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{bt.expected_payoff === null ? "Not available" : signed(num(bt.expected_payoff), btCurrency)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">
                                  {bt.max_drawdown_pct !== null ? (
                                    <>
                                      <div>−{fmtPct(num(bt.max_drawdown_pct), 2)}</div>
                                      <div className="text-[11px] text-muted-foreground">{bt.max_drawdown_abs === null ? "abs not in report" : `−${money(num(bt.max_drawdown_abs), btCurrency)}`}</div>
                                    </>
                                  ) : bt.max_drawdown_abs !== null ? (
                                    `−${money(num(bt.max_drawdown_abs), btCurrency)}`
                                  ) : (
                                    "Not available"
                                  )}
                                </TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{bt.recovery_factor === null ? "Not available" : fmtRatio(num(bt.recovery_factor))}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{btFreq === null ? "Not available" : `${fmtNumber(btFreq, 2)} / wk`}</TableCell>
                              </>
                            ) : (
                              <TableCell colSpan={8} className="text-xs text-muted-foreground">
                                No backtest imported for this version. <Link href="/backtests" className="text-foreground underline underline-offset-4">Import a report</Link>.
                              </TableCell>
                            )}
                          </TableRow>
                          <TableRow>
                            <TableCell>
                              <Badge variant="positive">Live</Badge>
                              <span className="ml-2 text-[11px] text-muted-foreground">{accountLabel}</span>
                            </TableCell>
                            {liveCount === 0 ? (
                              <TableCell colSpan={8} className="text-xs leading-relaxed text-muted-foreground">
                                {selectedAccountId
                                  ? "No closed live trades are currently assigned to this version. Map its magic number on Strategy Intelligence; live attribution uses the current mapping."
                                  : "No account selected. Choose an account in the top bar to load live attribution."}
                              </TableCell>
                            ) : (
                              <>
                                <TableCell className="tabular text-right font-mono text-xs">{live.totalTrades}</TableCell>
                                <TableCell className={cn("tabular text-right font-mono text-xs font-medium", live.netProfit > 0 ? "text-positive" : live.netProfit < 0 ? "text-negative" : "text-foreground")}>{fmtSignedMoney(live.netProfit, currency)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{live.profitFactor === null ? (live.grossProfit > 0 ? "∞" : "—") : fmtRatio(live.profitFactor)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{live.winRate === null ? "—" : fmtPct(live.winRate, 2)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{live.expectancy === null ? "—" : fmtSignedMoney(live.expectancy, currency)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">
                                  <div>{live.maxDrawdownAbs > 0 ? `−${fmtMoney(live.maxDrawdownAbs, currency)}` : fmtMoney(0, currency)}</div>
                                  <div className="text-[10px] text-muted-foreground">trade-sequence</div>
                                </TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{live.recoveryFactor === null ? "—" : fmtRatio(live.recoveryFactor)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{live.tradesPerWeek === null ? "—" : `${fmtNumber(live.tradesPerWeek, 2)} / wk`}</TableCell>
                              </>
                            )}
                          </TableRow>
                        </React.Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="border-t border-border px-5 py-3 text-[11px] leading-relaxed text-muted-foreground">
                  Live attribution uses the magic-number mapping that is active now. When a new EA version starts trading, update or add its mapping prospectively; historical live trades cannot be split automatically between EA builds. Backtest drawdown is the report&apos;s maximal equity/balance drawdown; live drawdown here is the largest peak-to-trough decline of cumulative closed-trade net P/L. Account equity drawdown is on Drawdown Intelligence.
                </div>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
