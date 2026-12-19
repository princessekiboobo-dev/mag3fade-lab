"use client";

import * as React from "react";
import Link from "next/link";
import { Download, ExternalLink, FileText, FlaskConical, Info, Plus, RefreshCw, ShieldAlert, Trash2, Upload, X } from "lucide-react";
import type { Backtest, BacktestTrade } from "@mag3lab/shared-types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Kpi } from "@/components/kpi";
import { TimeSeriesChart } from "@/components/chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  BacktestParseError,
  parseBacktestFile,
  parseLooseNumber,
  sha256Hex,
  type ParsedBacktest,
} from "@/lib/backtests/parser";
import { createClient } from "@/lib/supabase/client";
import { cn, errorMessage, fmtDate, fmtMoney, fmtNumber, fmtPct, fmtRatio, fmtSignedMoney, num, numOrNull } from "@/lib/utils";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function sourceLabel(format: string): string {
  if (format === "mt5_html") return "MT5 HTML report";
  if (format === "csv_deals") return "MT5 Deals CSV";
  return "Trade CSV";
}

function metric(v: number | null | undefined, render: (n: number) => string): string {
  return v === null || v === undefined ? "Not available" : render(v);
}

export default function BacktestLaboratoryPage() {
  const { user, strategies, versions, refreshMeta, metaLoading } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [backtests, setBacktests] = React.useState<Backtest[]>([]);
  const [listLoading, setListLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [trades, setTrades] = React.useState<BacktestTrade[]>([]);
  const [tradesLoading, setTradesLoading] = React.useState(false);
  const [signedUrl, setSignedUrl] = React.useState<string | null>(null);

  const [showImport, setShowImport] = React.useState(false);
  const [source, setSource] = React.useState<{ name: string; text: string; size: number } | null>(null);
  const [parsed, setParsed] = React.useState<ParsedBacktest | null>(null);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [fileInputKey, setFileInputKey] = React.useState(0);

  // Import metadata form
  const [formName, setFormName] = React.useState("");
  const [formStrategy, setFormStrategy] = React.useState("");
  const [formVersion, setFormVersion] = React.useState("");
  const [formNewVersion, setFormNewVersion] = React.useState("");
  const [formSymbol, setFormSymbol] = React.useState("");
  const [formTimeframe, setFormTimeframe] = React.useState("");
  const [formStart, setFormStart] = React.useState("");
  const [formEnd, setFormEnd] = React.useState("");
  const [formDeposit, setFormDeposit] = React.useState("");
  const [formCurrency, setFormCurrency] = React.useState("USD");

  const loadBacktests = React.useCallback(async () => {
    if (!user?.id) return;
    setListLoading(true);
    const { data, error: loadError } = await supabase
      .from("backtests")
      .select("*")
      .order("imported_at", { ascending: false });
    if (loadError) setError(loadError.message);
    else {
      const rows = (data ?? []) as Backtest[];
      setBacktests(rows);
      setSelectedId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : rows[0]?.id ?? null));
    }
    setListLoading(false);
  }, [supabase, user?.id]);

  React.useEffect(() => {
    void loadBacktests();
  }, [loadBacktests]);

  const selected = React.useMemo(() => backtests.find((b) => b.id === selectedId) ?? null, [backtests, selectedId]);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!selectedId) {
        setTrades([]);
        return;
      }
      setTradesLoading(true);
      const { data, error: tradeError } = await supabase
        .from("backtest_trades")
        .select("*")
        .eq("backtest_id", selectedId)
        .order("trade_index", { ascending: true });
      if (cancelled) return;
      if (tradeError) setError(tradeError.message);
      else setTrades((data ?? []) as BacktestTrade[]);
      setTradesLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, supabase]);

  React.useEffect(() => {
    let cancelled = false;
    setSignedUrl(null);
    if (!selected?.file_path) return;
    void supabase.storage
      .from("backtests")
      .createSignedUrl(selected.file_path, 3600)
      .then(({ data }) => {
        if (!cancelled && data?.signedUrl) setSignedUrl(data.signedUrl);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, supabase]);

  const formVersions = React.useMemo(
    () => versions.filter((v) => v.strategy_id === formStrategy),
    [formStrategy, versions],
  );

  React.useEffect(() => {
    if (formStrategy && !strategies.some((s) => s.id === formStrategy)) {
      setFormStrategy(strategies[0]?.id ?? "");
    }
    if (strategies.length > 0 && !formStrategy) setFormStrategy(strategies[0]!.id);
  }, [formStrategy, strategies]);

  React.useEffect(() => {
    if (formVersion !== "__new__" && formVersion && !formVersions.some((v) => v.id === formVersion)) {
      setFormVersion("");
    }
  }, [formVersion, formVersions]);

  async function handleFile(file: File | null) {
    setImportError(null);
    setNotice(null);
    setParsed(null);
    setSource(null);
    setFileInputKey((k) => k + 1);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setImportError("The report is larger than 5 MB. Reduce the report or export CSV trades instead.");
      return;
    }
    try {
      const text = await file.text();
      const result = parseBacktestFile(text, file.name);
      setSource({ name: file.name, text, size: file.size });
      setParsed(result);
      const base = file.name.replace(/\.[^.]+$/, "");
      setFormName(base.slice(0, 150) || "Backtest");
      setFormSymbol(result.metrics.symbol ?? "");
      setFormTimeframe(result.metrics.timeframe ?? "");
      setFormStart(result.metrics.periodStart ? result.metrics.periodStart.slice(0, 10) : "");
      setFormEnd(result.metrics.periodEnd ? result.metrics.periodEnd.slice(0, 10) : "");
      setFormDeposit(result.metrics.initialDeposit === null ? "" : String(result.metrics.initialDeposit));
      setFormCurrency(result.metrics.currency ?? "USD");
      setFormVersion("");
      setFormNewVersion("");
      const firstStrategy = strategies.find((s) => s.slug === "mag3fade") ?? strategies[0];
      if (firstStrategy) setFormStrategy(firstStrategy.id);
    } catch (err) {
      setImportError(err instanceof BacktestParseError ? err.message : `Could not read this file: ${errorMessage(err)}`);
    }
  }

  async function handleImport(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !parsed || !source) return;
    setImportError(null);
    setNotice(null);

    const name = formName.trim();
    if (name.length < 1) {
      setImportError("Give this backtest a name.");
      return;
    }
    if (!formStrategy) {
      setImportError("Create or select a strategy for this report.");
      return;
    }
    const deposit = formDeposit.trim() === "" ? null : parseLooseNumber(formDeposit);
    if (formDeposit.trim() !== "" && deposit === null) {
      setImportError("Initial deposit must be a number or empty.");
      return;
    }
    const currency = formCurrency.trim().toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      setImportError("Currency must be a 3-letter code such as USD, or empty.");
      return;
    }

    setImporting(true);
    let uploadedPath: string | null = null;
    try {
      let versionId: string | null = formVersion && formVersion !== "__new__" ? formVersion : null;
      if (formVersion === "__new__") {
        const vName = formNewVersion.trim();
        if (!vName) {
          setImportError("Enter the new version name, for example V1.");
          setImporting(false);
          return;
        }
        const { data: versionRow, error: versionError } = await supabase
          .from("strategy_versions")
          .insert({ owner_id: user.id, strategy_id: formStrategy, version: vName })
          .select("id")
          .single();
        if (versionError) throw new Error(`Could not create version: ${versionError.message}`);
        versionId = String(versionRow.id);
      }

      const warnings = [...parsed.warnings];
      const backtestId = crypto.randomUUID();
      const ext = source.name.toLowerCase().endsWith(".csv") ? "csv" : "html";
      const contentType = ext === "csv" ? "text/csv" : "text/html";
      const hash = await sha256Hex(source.text);
      const path = `${user.id}/${backtestId}/original.${ext}`;
      const upload = await supabase.storage
        .from("backtests")
        .upload(path, new Blob([source.text], { type: contentType }), { contentType, upsert: false });
      if (upload.error) {
        warnings.push(`Original report could not be stored in cloud storage: ${upload.error.message}. Parsed data was still imported.`);
      } else {
        uploadedPath = path;
      }

      const metrics = parsed.metrics;
      const row = {
        id: backtestId,
        owner_id: user.id,
        strategy_id: formStrategy,
        strategy_version_id: versionId,
        name,
        source_format: parsed.sourceFormat,
        source_filename: source.name.slice(0, 200),
        file_path: uploadedPath,
        file_sha256: hash,
        symbol: formSymbol.trim() ? formSymbol.trim().toUpperCase() : null,
        timeframe: formTimeframe.trim() ? formTimeframe.trim().toUpperCase() : null,
        period_start: formStart ? new Date(`${formStart}T00:00:00.000Z`).toISOString() : null,
        period_end: formEnd ? new Date(`${formEnd}T23:59:59.000Z`).toISOString() : null,
        initial_deposit: deposit,
        currency: currency || null,
        net_profit: metrics.netProfit,
        gross_profit: metrics.grossProfit,
        gross_loss: metrics.grossLoss,
        profit_factor: metrics.profitFactor,
        expected_payoff: metrics.expectedPayoff,
        win_rate: metrics.winRate,
        max_drawdown_abs: metrics.maxDrawdownAbs,
        max_drawdown_pct: metrics.maxDrawdownPct,
        recovery_factor: metrics.recoveryFactor,
        sharpe_ratio: metrics.sharpeRatio,
        total_trades: metrics.totalTrades,
        metrics: {
          extras: metrics.extras,
          derived_fields: parsed.derivedFields,
          warnings,
          source_format: parsed.sourceFormat,
          source_filename: source.name,
        },
        equity_curve: parsed.equityCurve,
      };

      const { error: insertError } = await supabase.from("backtests").insert(row);
      if (insertError) throw new Error(insertError.message);

      const tradeRows = parsed.trades.map((t, index) => ({
        owner_id: user.id,
        backtest_id: backtestId,
        trade_index: index,
        ticket: t.ticket,
        symbol: t.symbol,
        side: t.side,
        volume: t.volume,
        open_time: t.openTime,
        close_time: t.closeTime,
        open_price: t.openPrice,
        close_price: t.closePrice,
        profit: t.profit,
        commission: t.commission,
        swap: t.swap,
        net_profit: t.netProfit,
        raw: t.raw,
      }));
      for (let i = 0; i < tradeRows.length; i += 400) {
        const { error: tradesError } = await supabase.from("backtest_trades").insert(tradeRows.slice(i, i + 400));
        if (tradesError) {
          await supabase.from("backtests").delete().eq("id", backtestId);
          if (uploadedPath) await supabase.storage.from("backtests").remove([uploadedPath]);
          throw new Error(`Could not store parsed trades: ${tradesError.message}`);
        }
      }

      await loadBacktests();
      setSelectedId(backtestId);
      setShowImport(false);
      setParsed(null);
      setSource(null);
      setFileInputKey((k) => k + 1);
      setNotice(
        `Imported "${name}" with ${parsed.trades.length} parsed trade rows.${warnings.length > 0 ? " Review the report warnings in the detail view." : ""}`,
      );
      if (versionId) await refreshMeta();
    } catch (err) {
      setImportError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  }

  async function handleDelete(backtest: Backtest) {
    if (!window.confirm(`Delete backtest "${backtest.name}" and its parsed trades? This cannot be undone.`)) return;
    try {
      if (backtest.file_path) await supabase.storage.from("backtests").remove([backtest.file_path]);
      const { error: deleteError } = await supabase.from("backtests").delete().eq("id", backtest.id);
      if (deleteError) throw deleteError;
      setNotice(`Deleted backtest "${backtest.name}".`);
      setSelectedId(null);
      await loadBacktests();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const selectedCurrency = selected?.currency || "USD";
  const curve = React.useMemo(() => {
    if (!selected) return [];
    const raw = Array.isArray(selected.equity_curve) ? selected.equity_curve : [];
    return raw
      .map((p) => ({ time: String((p as { time?: string }).time ?? ""), value: num((p as { value?: number }).value) }))
      .filter((p) => p.time && Number.isFinite(Date.parse(p.time)));
  }, [selected]);

  const tradeStats = React.useMemo(() => {
    let wins = 0;
    let losses = 0;
    let be = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let largestWin: number | null = null;
    let largestLoss: number | null = null;
    for (const t of trades) {
      const net = num(t.net_profit);
      if (net > 0) {
        wins += 1;
        grossProfit += net;
        largestWin = largestWin === null ? net : Math.max(largestWin, net);
      } else if (net < 0) {
        losses += 1;
        grossLoss += Math.abs(net);
        largestLoss = largestLoss === null ? net : Math.min(largestLoss, net);
      } else be += 1;
    }
    return {
      wins,
      losses,
      be,
      grossProfit,
      grossLoss,
      largestWin,
      largestLoss,
      avgWin: wins > 0 ? grossProfit / wins : null,
      avgLoss: losses > 0 ? grossLoss / losses : null,
    };
  }, [trades]);

  const warningsFromSelected = React.useMemo(() => {
    const m = selected?.metrics as { warnings?: unknown } | undefined;
    return Array.isArray(m?.warnings) ? m!.warnings!.map(String) : [];
  }, [selected]);
  const derivedFromSelected = React.useMemo(() => {
    const m = selected?.metrics as { derived_fields?: unknown } | undefined;
    return Array.isArray(m?.derived_fields) ? m!.derived_fields!.map(String) : [];
  }, [selected]);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Research"
        title="Backtest Laboratory"
        description="Import MT5 Strategy Tester HTML reports or CSV exports, assign them to a strategy version, and calculate backtest performance without inventing missing fields."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void loadBacktests()} disabled={listLoading}>
              <RefreshCw className={cn("h-3.5 w-3.5", listLoading && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setShowImport((v) => !v)}>
              {showImport ? <X className="h-3.5 w-3.5" /> : <Upload className="h-3.5 w-3.5" />}
              {showImport ? "Close import" : "Import report"}
            </Button>
          </>
        }
      />

      {error ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <div className="flex items-start gap-2.5"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span></div>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-positive/25 bg-positive/10 px-4 py-3 text-xs leading-relaxed text-positive">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}

      {importError ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{importError}</span>
        </div>
      ) : null}

      {showImport ? (
        <Card>
          <CardHeader>
            <CardTitle>Import a backtest report</CardTitle>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Supported: MT5 Strategy Tester HTML report, MT5 Deals CSV (Time, Deal, Symbol, Type, Direction, Volume, Price, Order, Commission, Swap, Profit, Balance, Comment), or a trade CSV with one closed trade per row (profit/net_profit and open/close time or ticket columns). Maximum 5 MB. The original file is stored privately when storage accepts it.
            </p>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
              <div className="space-y-2">
                <Label htmlFor="backtest-file">Report file (.html, .htm, .csv)</Label>
                <Input
                  key={fileInputKey}
                  id="backtest-file"
                  type="file"
                  accept=".html,.htm,.csv,text/html,text/csv,text/plain"
                  onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
                  className="h-auto cursor-pointer py-2 text-xs file:mr-3 file:rounded file:border-0 file:bg-surface-2 file:px-2.5 file:py-1.5 file:text-xs file:text-foreground"
                />
                {source ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <FileText className="h-3.5 w-3.5" />
                    {source.name} · {fmtNumber(source.size / 1024, 1)} KB · parsed as {sourceLabel(parsed?.sourceFormat ?? "")}
                  </div>
                ) : (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">Choose a file to parse a preview. Nothing is saved until you confirm the import.</p>
                )}
              </div>
              {parsed ? (
                <div className="rounded-lg border border-border bg-background/40 p-4">
                  <div className="mb-2.5 flex flex-wrap items-center gap-2">
                    <Badge variant="positive">Preview parsed</Badge>
                    <span className="text-xs text-muted-foreground">{parsed.trades.length} closing trade rows · {parsed.equityCurve.length} curve points</span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                    <div><div className="text-muted-foreground">Net profit</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.netProfit, (v) => fmtSignedMoney(v, parsed.metrics.currency ?? "USD"))}</div></div>
                    <div><div className="text-muted-foreground">Profit factor</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.profitFactor, (v) => fmtRatio(v))}</div></div>
                    <div><div className="text-muted-foreground">Win rate</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.winRate, (v) => fmtPct(v, 1))}</div></div>
                    <div><div className="text-muted-foreground">Max DD</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.maxDrawdownPct, (v) => fmtPct(v, 2))}</div></div>
                    <div><div className="text-muted-foreground">Total trades</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.totalTrades, (v) => String(Math.trunc(v)))}</div></div>
                    <div><div className="text-muted-foreground">Expected payoff</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.expectedPayoff, (v) => fmtNumber(v, 2))}</div></div>
                    <div><div className="text-muted-foreground">Recovery factor</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.recoveryFactor, (v) => fmtRatio(v))}</div></div>
                    <div><div className="text-muted-foreground">Sharpe ratio</div><div className="tabular mt-0.5 font-mono">{metric(parsed.metrics.sharpeRatio, (v) => fmtRatio(v))}</div></div>
                  </div>
                  {parsed.warnings.length > 0 || parsed.derivedFields.length > 0 ? (
                    <ul className="mt-3 space-y-1 border-t border-border/70 pt-2.5 text-[11px] leading-relaxed text-warning">
                      {parsed.derivedFields.length > 0 ? <li>Computed from parsed trade rows because the report summary did not include: {parsed.derivedFields.join(", ")}.</li> : null}
                      {parsed.warnings.map((w) => <li key={w}>{w}</li>)}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>

            {parsed && source ? (
              <form onSubmit={handleImport} className="space-y-4 border-t border-border pt-5">
                <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Assign report metadata</div>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-name">Backtest name</Label>
                    <Input id="bt-name" value={formName} onChange={(e) => setFormName(e.target.value)} required maxLength={150} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-strategy">Strategy</Label>
                    <Select id="bt-strategy" value={formStrategy} onChange={(e) => { setFormStrategy(e.target.value); setFormVersion(""); }} required>
                      {strategies.length === 0 ? <option value="">No strategies — create one first</option> : null}
                      {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-version">Strategy version</Label>
                    <Select id="bt-version" value={formVersion} onChange={(e) => setFormVersion(e.target.value)}>
                      <option value="">Unversioned</option>
                      {formVersions.map((v) => <option key={v.id} value={v.id}>{v.version}</option>)}
                      <option value="__new__">+ Create new version…</option>
                    </Select>
                  </div>
                  {formVersion === "__new__" ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="bt-new-version">New version name</Label>
                      <Input id="bt-new-version" value={formNewVersion} onChange={(e) => setFormNewVersion(e.target.value)} placeholder="V1" maxLength={80} />
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <Label htmlFor="bt-symbol">Symbol</Label>
                      <Input id="bt-symbol" value={formSymbol} onChange={(e) => setFormSymbol(e.target.value.toUpperCase())} placeholder="EURUSD" maxLength={32} />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-timeframe">Timeframe</Label>
                    <Input id="bt-timeframe" value={formTimeframe} onChange={(e) => setFormTimeframe(e.target.value.toUpperCase())} placeholder="H1" maxLength={16} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-start">Testing start (UTC)</Label>
                    <Input id="bt-start" type="date" value={formStart} onChange={(e) => setFormStart(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-end">Testing end (UTC)</Label>
                    <Input id="bt-end" type="date" value={formEnd} onChange={(e) => setFormEnd(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-deposit">Initial deposit</Label>
                    <Input id="bt-deposit" value={formDeposit} onChange={(e) => setFormDeposit(e.target.value)} inputMode="decimal" placeholder="e.g. 10000" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bt-currency">Account currency</Label>
                    <Input id="bt-currency" value={formCurrency} onChange={(e) => setFormCurrency(e.target.value.toUpperCase())} placeholder="USD" maxLength={3} />
                  </div>
                </div>
                {!metaLoading && strategies.length === 0 ? (
                  <div className="rounded-md border border-warning/25 bg-warning/[0.06] px-3.5 py-2.5 text-xs text-warning">
                    You need a strategy before importing. <Link href="/strategies" className="underline underline-offset-4">Create one on Strategy Intelligence</Link>.
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" disabled={importing || strategies.length === 0}>
                    {importing ? "Importing…" : "Confirm import"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => { setParsed(null); setSource(null); setFileInputKey((k) => k + 1); }}>
                    Clear file
                  </Button>
                </div>
              </form>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {listLoading && backtests.length === 0 ? (
        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
          <Skeleton className="h-[420px]" />
          <Skeleton className="h-[420px]" />
        </div>
      ) : backtests.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No backtests imported yet"
          description="Import an MT5 Strategy Tester HTML report or CSV export to compare EA versions against objective, stored backtest metrics. Missing report fields stay marked as Not available."
          action={<Button onClick={() => setShowImport(true)}><Upload className="h-4 w-4" />Import first report</Button>}
        />
      ) : (
        <>
          <section className="grid gap-4 xl:grid-cols-[1.05fr_1.4fr]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Imported reports</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">{backtests.length} stored {backtests.length === 1 ? "report" : "reports"} · newest first</p>
                </div>
                <Badge variant="muted">Private</Badge>
              </CardHeader>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Report</TableHead>
                    <TableHead>Version</TableHead>
                    <TableHead className="text-right">Net profit</TableHead>
                    <TableHead className="text-right">PF</TableHead>
                    <TableHead className="text-right">Max DD</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {backtests.map((b) => {
                    const active = b.id === selectedId;
                    const strategy = strategies.find((s) => s.id === b.strategy_id);
                    const version = versions.find((v) => v.id === b.strategy_version_id);
                    const curr = b.currency || "USD";
                    return (
                      <TableRow key={b.id} className={cn("cursor-pointer", active && "bg-white/[0.045] hover:bg-white/[0.055]")} onClick={() => setSelectedId(b.id)}>
                        <TableCell className="max-w-[230px]">
                          <div className="truncate text-xs font-medium text-foreground" title={b.name}>{b.name}</div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{strategy?.name ?? "Strategy"} · {b.symbol ?? "—"} {b.timeframe ?? ""}</div>
                          <div className="mt-0.5 text-[10px] text-muted-foreground">{sourceLabel(b.source_format)} · {fmtDate(b.imported_at, false)}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={version ? "default" : "muted"}>{version?.version ?? "Unversioned"}</Badge>
                        </TableCell>
                        <TableCell className={cn("tabular text-right font-mono text-xs font-medium", numOrNull(b.net_profit) === null ? "text-muted-foreground" : num(b.net_profit) > 0 ? "text-positive" : num(b.net_profit) < 0 ? "text-negative" : "text-foreground")}>
                          {b.net_profit === null ? "Not available" : fmtSignedMoney(num(b.net_profit), curr)}
                        </TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{b.profit_factor === null ? "—" : fmtRatio(num(b.profit_factor))}</TableCell>
                        <TableCell className="tabular text-right font-mono text-xs">{b.max_drawdown_pct === null ? (b.max_drawdown_abs === null ? "—" : fmtMoney(num(b.max_drawdown_abs), curr)) : fmtPct(num(b.max_drawdown_pct), 2)}</TableCell>
                        <TableCell className="pr-3 text-right">
                          <Button variant="ghost" size="icon-sm" onClick={(e) => { e.stopPropagation(); void handleDelete(b); }} title="Delete backtest">
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>

            {selected ? (
              <Card>
                <CardHeader className="flex-col gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{selected.name}</CardTitle>
                      <Badge variant="muted">{sourceLabel(selected.source_format)}</Badge>
                      {selected.strategy_version_id ? <Badge>{versions.find((v) => v.id === selected.strategy_version_id)?.version ?? "Version"}</Badge> : <Badge variant="muted">Unversioned</Badge>}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      <span>Strategy: <span className="text-foreground">{strategies.find((s) => s.id === selected.strategy_id)?.name ?? "—"}</span></span>
                      <span>Symbol: <span className="font-mono text-foreground">{selected.symbol ?? "Not available"}</span></span>
                      <span>Timeframe: <span className="font-mono text-foreground">{selected.timeframe ?? "Not available"}</span></span>
                      <span>Period: <span className="font-mono text-foreground">{selected.period_start ? fmtDate(selected.period_start, false) : "—"} → {selected.period_end ? fmtDate(selected.period_end, false) : "—"}</span></span>
                      <span>Deposit: <span className="font-mono text-foreground">{selected.initial_deposit === null ? "Not available" : fmtMoney(num(selected.initial_deposit), selectedCurrency)}</span></span>
                      <span>Currency: <span className="font-mono text-foreground">{selected.currency ?? "Not available"}</span></span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {signedUrl ? (
                      <Button asChild variant="secondary" size="sm">
                        <a href={signedUrl} target="_blank" rel="noreferrer">
                          <Download className="h-3.5 w-3.5" />
                          Original report
                        </a>
                      </Button>
                    ) : null}
                    <Button asChild variant="ghost" size="sm">
                      <Link href="/versions"><ExternalLink className="h-3.5 w-3.5" />Compare versions</Link>
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                    <Kpi label="Net profit" value={selected.net_profit === null ? "Not available" : fmtSignedMoney(num(selected.net_profit), selectedCurrency)} tone={selected.net_profit === null ? "neutral" : num(selected.net_profit) > 0 ? "positive" : num(selected.net_profit) < 0 ? "negative" : "neutral"} valueClassName="text-lg" />
                    <Kpi label="Gross profit" value={selected.gross_profit === null ? "Not available" : fmtMoney(num(selected.gross_profit), selectedCurrency)} valueClassName="text-lg" />
                    <Kpi label="Gross loss" value={selected.gross_loss === null ? "Not available" : `−${fmtMoney(Math.abs(num(selected.gross_loss)), selectedCurrency)}`} valueClassName="text-lg" />
                    <Kpi label="Profit factor" value={metric(numOrNull(selected.profit_factor), (v) => fmtRatio(v))} valueClassName="text-lg" />
                    <Kpi label="Expected payoff" value={selected.expected_payoff === null ? "Not available" : fmtSignedMoney(num(selected.expected_payoff), selectedCurrency)} valueClassName="text-lg" />
                    <Kpi label="Win rate" value={selected.win_rate === null ? "Not available" : fmtPct(num(selected.win_rate), 2)} valueClassName="text-lg" />
                    <Kpi label="Max drawdown" value={selected.max_drawdown_pct === null ? (selected.max_drawdown_abs === null ? "Not available" : fmtMoney(num(selected.max_drawdown_abs), selectedCurrency)) : fmtPct(num(selected.max_drawdown_pct), 2)} sub={selected.max_drawdown_abs === null ? undefined : fmtMoney(num(selected.max_drawdown_abs), selectedCurrency)} valueClassName="text-lg" />
                    <Kpi label="Recovery factor" value={selected.recovery_factor === null ? "Not available" : fmtRatio(num(selected.recovery_factor))} valueClassName="text-lg" />
                    <Kpi label="Sharpe ratio" value={selected.sharpe_ratio === null ? "Not available" : fmtRatio(num(selected.sharpe_ratio))} valueClassName="text-lg" />
                    <Kpi label="Total trades" value={selected.total_trades === null ? "Not available" : String(selected.total_trades)} sub={`${trades.length} parsed trade rows`} valueClassName="text-lg" />
                  </div>

                  {warningsFromSelected.length > 0 || derivedFromSelected.length > 0 ? (
                    <div className="rounded-md border border-warning/25 bg-warning/[0.06] px-3.5 py-2.5 text-[11px] leading-relaxed text-warning">
                      {derivedFromSelected.length > 0 ? <div>Derived from parsed trade rows (not in report summary): {derivedFromSelected.join(", ")}.</div> : null}
                      {warningsFromSelected.map((w) => <div key={w}>{w}</div>)}
                    </div>
                  ) : null}

                  <div>
                    <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                      {selected.initial_deposit !== null ? "Balance curve from initial deposit" : "Cumulative net P/L from parsed trades"}
                    </div>
                    {curve.length > 0 ? (
                      <TimeSeriesChart
                        height={240}
                        series={[{
                          id: "equity",
                          label: selected.initial_deposit !== null ? "Account balance" : "Cumulative net P/L",
                          color: "#34d399",
                          type: "area",
                          data: curve,
                          topColor: "rgba(52,211,153,0.20)",
                          bottomColor: "rgba(52,211,153,0.01)",
                        }]}
                        valueFormatter={(v) => fmtMoney(v, selectedCurrency)}
                      />
                    ) : (
                      <div className="flex h-[120px] items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
                        No equity curve is available from this report. The trade rows may lack close timestamps.
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Trade distribution</div>
                      {trades.length > 0 ? (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                          <span><span className="text-positive">{tradeStats.wins}W</span> · <span className="text-negative">{tradeStats.losses}L</span> · {tradeStats.be}BE</span>
                          <span>Largest win <span className="font-mono text-foreground">{tradeStats.largestWin === null ? "—" : fmtSignedMoney(tradeStats.largestWin, selectedCurrency)}</span></span>
                          <span>Largest loss <span className="font-mono text-foreground">{tradeStats.largestLoss === null ? "—" : fmtSignedMoney(tradeStats.largestLoss, selectedCurrency)}</span></span>
                          <span>Avg win <span className="font-mono text-foreground">{tradeStats.avgWin === null ? "—" : fmtSignedMoney(tradeStats.avgWin, selectedCurrency)}</span></span>
                          <span>Avg loss <span className="font-mono text-foreground">{tradeStats.avgLoss === null ? "—" : `−${fmtMoney(tradeStats.avgLoss, selectedCurrency)}`}</span></span>
                        </div>
                      ) : null}
                    </div>
                    {tradesLoading ? (
                      <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
                    ) : trades.length === 0 ? (
                      <div className="flex items-start gap-2.5 rounded-md border border-dashed border-border px-4 py-4 text-xs leading-relaxed text-muted-foreground">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        No trade rows were stored for this report. Summary metrics above come from the report&apos;s summary section and are not replaced with estimates.
                      </div>
                    ) : (
                      <div className="max-h-[360px] overflow-y-auto rounded-md border border-border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>#</TableHead>
                              <TableHead>Close (UTC)</TableHead>
                              <TableHead>Symbol</TableHead>
                              <TableHead>Side</TableHead>
                              <TableHead className="text-right">Volume</TableHead>
                              <TableHead className="text-right">Profit</TableHead>
                              <TableHead className="text-right">Commission</TableHead>
                              <TableHead className="text-right">Swap</TableHead>
                              <TableHead className="text-right">Net</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {trades.slice(0, 300).map((t) => (
                              <TableRow key={t.id}>
                                <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{t.trade_index + 1}</TableCell>
                                <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(t.close_time)}</TableCell>
                                <TableCell className="font-mono text-xs">{t.symbol ?? "—"}</TableCell>
                                <TableCell className="text-xs capitalize text-muted-foreground">{t.side ?? "—"}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{t.volume === null ? "—" : fmtNumber(num(t.volume), 2)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs">{fmtSignedMoney(num(t.profit), selectedCurrency)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{fmtNumber(num(t.commission), 2)}</TableCell>
                                <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{fmtNumber(num(t.swap), 2)}</TableCell>
                                <TableCell className={cn("tabular text-right font-mono text-xs font-medium", num(t.net_profit) > 0 ? "text-positive" : num(t.net_profit) < 0 ? "text-negative" : "text-muted-foreground")}>{fmtSignedMoney(num(t.net_profit), selectedCurrency)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                    {trades.length > 300 ? <p className="mt-1.5 text-[11px] text-muted-foreground">Showing the first 300 of {trades.length} parsed trade rows.</p> : null}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    Backtest results come from the imported report and its parsed deals. They are not live trading performance. Compare versions only when test conditions match; Version Comparison lists the differences.
                  </p>
                </CardContent>
              </Card>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
