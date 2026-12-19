"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, Plus, Power, RefreshCw, ShieldAlert, Target, Trash2, X } from "lucide-react";
import type { Account, StrategyAssignment, StrategyVersion } from "@mag3lab/shared-types";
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
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  buildClosedTrades,
  filterTrades,
  normalizeDealRows,
  resolveStrategyAssignment,
  sessionOf,
  summarizeTrades,
  type AssignmentLike,
  type Trade,
} from "@/lib/analytics";
import { createClient } from "@/lib/supabase/client";
import { fetchAccountDeals, fetchOpenPositions } from "@/lib/queries";
import { cn, errorMessage, fmtDate, fmtMoney, fmtNumber, fmtPct, fmtRatio, fmtSignedMoney, num, slugify } from "@/lib/utils";

const SESSIONS = ["Asia", "London", "London / New York", "New York", "Late"] as const;
const UNASSIGNED = "__unassigned__";

export default function StrategyIntelligencePage() {
  const {
    user,
    accounts,
    selectedAccountId,
    strategies,
    versions,
    assignments,
    revision,
    refreshMeta,
    metaLoading,
  } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [deals, setDeals] = React.useState<Array<Record<string, unknown>>>([]);
  const [openTickets, setOpenTickets] = React.useState<Set<number>>(new Set());
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [selectedStrategyId, setSelectedStrategyId] = React.useState<string>("");
  const [fromDate, setFromDate] = React.useState("");
  const [toDate, setToDate] = React.useState("");
  const [sessionFilter, setSessionFilter] = React.useState("all");
  const [symbolFilter, setSymbolFilter] = React.useState("all");
  const [versionFilter, setVersionFilter] = React.useState("all");

  const [showStrategyForm, setShowStrategyForm] = React.useState(false);
  const [showVersionForm, setShowVersionForm] = React.useState(false);
  const [showAssignmentForm, setShowAssignmentForm] = React.useState(false);
  const [showManage, setShowManage] = React.useState(true);

  // New strategy form
  const [newName, setNewName] = React.useState("");
  const [newDescription, setNewDescription] = React.useState("");

  // Version form
  const [versionName, setVersionName] = React.useState("");
  const [versionNotes, setVersionNotes] = React.useState("");

  // Assignment form
  const [magicInput, setMagicInput] = React.useState("");
  const [assignSymbol, setAssignSymbol] = React.useState("");
  const [assignComment, setAssignComment] = React.useState("");
  const [assignAccount, setAssignAccount] = React.useState("all");
  const [assignVersion, setAssignVersion] = React.useState("");
  const [assignPriority, setAssignPriority] = React.useState("0");

  const load = React.useCallback(async () => {
    if (!selectedAccountId) {
      setDeals([]);
      setOpenTickets(new Set());
      return;
    }
    setLoading(true);
    try {
      const [dealRows, positions] = await Promise.all([
        fetchAccountDeals(supabase, selectedAccountId, 20_000),
        fetchOpenPositions(supabase, selectedAccountId),
      ]);
      setDeals(dealRows);
      setOpenTickets(new Set(positions.map((p) => Math.trunc(num(p.ticket)))));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, supabase]);

  React.useEffect(() => {
    void load();
  }, [load, revision]);

  React.useEffect(() => {
    if (strategies.length === 0) {
      setSelectedStrategyId(UNASSIGNED);
      return;
    }
    setSelectedStrategyId((prev) => {
      if (prev === UNASSIGNED || strategies.some((s) => s.id === prev)) return prev;
      return strategies[0]!.id;
    });
  }, [strategies]);

  React.useEffect(() => {
    setVersionFilter("all");
    setSymbolFilter("all");
    setSessionFilter("all");
    setFromDate("");
    setToDate("");
    setAssignVersion("");
    setAssignAccount("all");
  }, [selectedStrategyId, selectedAccountId]);

  const selectedStrategy = React.useMemo(
    () => strategies.find((s) => s.id === selectedStrategyId) ?? null,
    [selectedStrategyId, strategies],
  );
  const strategyVersions = React.useMemo(
    () => versions.filter((v) => v.strategy_id === selectedStrategyId),
    [selectedStrategyId, versions],
  );
  const strategyAssignments = React.useMemo(
    () => assignments.filter((a) => a.strategy_id === selectedStrategyId),
    [assignments, selectedStrategyId],
  );

  const allTrades = React.useMemo(
    () => buildClosedTrades(normalizeDealRows(deals), openTickets),
    [deals, openTickets],
  );

  const strategyTrades = React.useMemo(() => {
    return allTrades.filter((t) => {
      const a = resolveStrategyAssignment(t, assignments);
      if (selectedStrategyId === UNASSIGNED) return !a;
      return a?.strategy_id === selectedStrategyId;
    });
  }, [allTrades, assignments, selectedStrategyId]);

  const fromIso = fromDate ? new Date(`${fromDate}T00:00:00.000Z`).toISOString() : null;
  const toIso = toDate ? new Date(`${toDate}T23:59:59.999Z`).toISOString() : null;

  const symbolOptions = React.useMemo(
    () => Array.from(new Set(strategyTrades.map((t) => t.symbol).filter(Boolean))).sort(),
    [strategyTrades],
  );

  const filteredTrades = React.useMemo(() => {
    const ranged = filterTrades(strategyTrades, { from: fromIso, to: toIso });
    return ranged.filter((t) => {
      if (symbolFilter !== "all" && t.symbol !== symbolFilter) return false;
      if (sessionFilter !== "all" && sessionOf(t.closeTime) !== sessionFilter) return false;
      if (versionFilter !== "all") {
        const a = resolveStrategyAssignment(t, assignments);
        if (versionFilter === "__none__") return !a?.strategy_version_id;
        return a?.strategy_version_id === versionFilter;
      }
      return true;
    });
  }, [assignments, fromIso, sessionFilter, strategyTrades, symbolFilter, toIso, versionFilter]);

  const summary = React.useMemo(() => summarizeTrades(filteredTrades), [filteredTrades]);
  const currency = accounts.find((a) => a.id === selectedAccountId)?.currency ?? "USD";
  const unassignedCount = React.useMemo(
    () => allTrades.filter((t) => !resolveStrategyAssignment(t, assignments)).length,
    [allTrades, assignments],
  );

  const curve = React.useMemo(() => {
    const sorted = [...filteredTrades].sort((a, b) => Date.parse(a.closeTime) - Date.parse(b.closeTime));
    let cumulative = 0;
    return sorted.map((t) => {
      cumulative += t.netProfit;
      return { time: t.closeTime, value: cumulative };
    });
  }, [filteredTrades]);

  const bySymbol = React.useMemo(() => {
    const groups = new Map<string, Trade[]>();
    for (const t of filteredTrades) {
      const key = t.symbol || "—";
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    return [...groups.entries()]
      .map(([symbol, trades]) => ({ symbol, summary: summarizeTrades(trades) }))
      .sort((a, b) => b.summary.netProfit - a.summary.netProfit);
  }, [filteredTrades]);

  const bySession = React.useMemo(() => {
    return SESSIONS.map((session) => ({
      session,
      summary: summarizeTrades(filteredTrades.filter((t) => sessionOf(t.closeTime) === session)),
    }));
  }, [filteredTrades]);

  const recentTrades = React.useMemo(
    () => [...filteredTrades].sort((a, b) => Date.parse(b.closeTime) - Date.parse(a.closeTime)).slice(0, 60),
    [filteredTrades],
  );

  const versionLabel = React.useCallback(
    (id: string | null) => versions.find((v) => v.id === id)?.version ?? "Unversioned",
    [versions],
  );

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      await refreshMeta();
      await load();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function createStrategy(event: React.FormEvent) {
    event.preventDefault();
    if (!user) return;
    const name = newName.trim();
    const slug = slugify(name);
    if (name.length < 2 || !slug) {
      setActionError("Enter a strategy name with at least 2 characters.");
      return;
    }
    await runAction(async () => {
      const { data, error: insertError } = await supabase
        .from("strategies")
        .insert({ owner_id: user.id, name, slug, description: newDescription.trim() || null })
        .select("id")
        .single();
      if (insertError) throw insertError;
      setNewName("");
      setNewDescription("");
      setShowStrategyForm(false);
      if (data?.id) setSelectedStrategyId(String(data.id));
    });
  }

  async function createVersion(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !selectedStrategy) return;
    const value = versionName.trim();
    if (!value) {
      setActionError("Enter a version name, for example V1.");
      return;
    }
    await runAction(async () => {
      const { error: insertError } = await supabase.from("strategy_versions").insert({
        owner_id: user.id,
        strategy_id: selectedStrategy.id,
        version: value,
        notes: versionNotes.trim() || null,
      });
      if (insertError) throw insertError;
      setVersionName("");
      setVersionNotes("");
      setShowVersionForm(false);
    });
  }

  async function createAssignment(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !selectedStrategy) return;
    const magicText = magicInput.trim();
    const comment = assignComment.trim();
    let magic: number | null = null;
    if (magicText !== "") {
      if (!/^\d+$/.test(magicText) || !Number.isSafeInteger(Number(magicText))) {
        setActionError("Magic number must be a non-negative whole number from your EA. Do not guess it.");
        return;
      }
      magic = Number(magicText);
    }
    if (magic === null && comment.length < 3) {
      setActionError("Provide a magic number, or a comment pattern with at least 3 characters.");
      return;
    }
    if (assignComment.trim() && assignComment.trim().length < 3) {
      setActionError("Comment pattern must contain at least 3 characters when set.");
      return;
    }
    const priority = Math.max(0, Math.trunc(Number(assignPriority) || 0));
    await runAction(async () => {
      const { error: insertError } = await supabase.from("strategy_assignments").insert({
        owner_id: user.id,
        strategy_id: selectedStrategy.id,
        strategy_version_id: assignVersion || null,
        account_id: assignAccount === "all" ? null : assignAccount,
        magic_number: magic,
        symbol: assignSymbol.trim() ? assignSymbol.trim().toUpperCase() : null,
        comment_pattern: comment || null,
        priority,
        is_active: true,
      });
      if (insertError) throw insertError;
      setMagicInput("");
      setAssignSymbol("");
      setAssignComment("");
      setAssignPriority("0");
      setShowAssignmentForm(false);
    });
  }

  async function toggleAssignment(a: StrategyAssignment) {
    await runAction(async () => {
      const { error: updateError } = await supabase.from("strategy_assignments").update({ is_active: !a.is_active }).eq("id", a.id);
      if (updateError) throw updateError;
    });
  }

  async function deleteAssignment(a: StrategyAssignment) {
    if (!window.confirm("Delete this strategy mapping? Historical trades stay stored and become Unassigned where no other mapping matches.")) return;
    await runAction(async () => {
      const { error: deleteError } = await supabase.from("strategy_assignments").delete().eq("id", a.id);
      if (deleteError) throw deleteError;
    });
  }

  async function deleteVersion(v: StrategyVersion) {
    if (!window.confirm(`Delete version "${v.version}"? Assignments and backtests that reference it will lose the version link.`)) return;
    await runAction(async () => {
      const { error: deleteError } = await supabase.from("strategy_versions").delete().eq("id", v.id);
      if (deleteError) throw deleteError;
    });
  }

  async function toggleStrategy() {
    if (!selectedStrategy) return;
    await runAction(async () => {
      const { error: updateError } = await supabase.from("strategies").update({ is_active: !selectedStrategy.is_active }).eq("id", selectedStrategy.id);
      if (updateError) throw updateError;
    });
  }

  const dealBasisCapped = deals.length >= 20_000;
  const hasFilters = fromDate || toDate || sessionFilter !== "all" || symbolFilter !== "all" || versionFilter !== "all";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="Strategy Intelligence"
        description="Map MT5 magic numbers to strategies, then measure live closed-trade performance. Only explicitly mapped trades are attributed; everything else stays Unassigned."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setShowStrategyForm((v) => !v)}>
              {showStrategyForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {showStrategyForm ? "Close" : "New strategy"}
            </Button>
          </>
        }
      />

      {actionError || error ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{actionError ?? error}</span>
          </div>
          <button type="button" onClick={() => { setActionError(null); setError(null); }} aria-label="Dismiss error">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {showStrategyForm ? (
        <Card>
          <CardHeader>
            <CardTitle>Create a strategy</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={createStrategy} className="grid gap-4 md:grid-cols-[1fr_1.5fr_auto] md:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="strategy-name">Name</Label>
                <Input id="strategy-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Mag3Fade" maxLength={100} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="strategy-description">Description (optional)</Label>
                <Input id="strategy-description" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder="What this strategy does" maxLength={240} />
              </div>
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Create strategy"}</Button>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {strategies.length === 0 && !metaLoading ? (
        <EmptyState
          icon={Target}
          title="No strategies exist yet"
          description="Create your first strategy. Map a magic number before expecting any live trades to be assigned."
          action={<Button onClick={() => setShowStrategyForm(true)}><Plus className="h-4 w-4" />New strategy</Button>}
        />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label="Strategy"
                    value={selectedStrategyId}
                    onChange={(e) => setSelectedStrategyId(e.target.value)}
                    className="h-9 w-full font-medium sm:w-[260px]"
                  >
                    {strategies.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                    <option value={UNASSIGNED}>Unassigned trades ({unassignedCount})</option>
                  </Select>
                  {selectedStrategy ? (
                    <Badge variant={selectedStrategy.is_active ? "positive" : "muted"}>{selectedStrategy.is_active ? "Active" : "Paused"}</Badge>
                  ) : (
                    <Badge variant="muted">No strategy attribution</Badge>
                  )}
                  {selectedStrategy ? (
                    <Button variant="ghost" size="sm" onClick={() => void toggleStrategy()} disabled={busy}>
                      <Power className="h-3.5 w-3.5" />
                      {selectedStrategy.is_active ? "Pause" : "Activate"}
                    </Button>
                  ) : null}
                </div>
                <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted-foreground">
                  {selectedStrategy
                    ? selectedStrategy.description || "No description. Add magic-number mappings below to assign live trades to this strategy."
                    : "Trades that match no active mapping. They are never silently attributed to Mag3Fade or any other strategy."}
                </p>
              </div>
              {selectedStrategy ? (
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setShowVersionForm((v) => !v)}>
                    <Plus className="h-3.5 w-3.5" />
                    Add version
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setShowAssignmentForm((v) => !v)}>
                    <Plus className="h-3.5 w-3.5" />
                    Map magic number
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {selectedStrategy && strategyAssignments.filter((a) => a.is_active && a.magic_number !== null).length === 0 ? (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/25 bg-warning/[0.06] px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
              <span>
                <span className="font-medium text-warning">No active magic number is mapped to {selectedStrategy.name}.</span> Live trades will stay Unassigned until you add the exact magic number used by your EA.
              </span>
              <Button size="sm" variant="secondary" onClick={() => setShowAssignmentForm(true)}>Map magic number</Button>
            </div>
          ) : null}

          {showVersionForm && selectedStrategy ? (
            <Card>
              <CardHeader><CardTitle>Add a version to {selectedStrategy.name}</CardTitle></CardHeader>
              <CardContent>
                <form onSubmit={createVersion} className="grid gap-4 md:grid-cols-[200px_1fr_auto] md:items-end">
                  <div className="space-y-1.5">
                    <Label htmlFor="version-name">Version name</Label>
                    <Input id="version-name" value={versionName} onChange={(e) => setVersionName(e.target.value)} placeholder="V1" maxLength={80} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="version-notes">Notes (optional)</Label>
                    <Input id="version-notes" value={versionNotes} onChange={(e) => setVersionNotes(e.target.value)} placeholder="What changed in this EA version" maxLength={240} />
                  </div>
                  <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Add version"}</Button>
                </form>
              </CardContent>
            </Card>
          ) : null}

          {showAssignmentForm && selectedStrategy ? (
            <Card>
              <CardHeader>
                <CardTitle>Map MT5 trades to {selectedStrategy.name}</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">All configured conditions must match. Higher priority wins if several mappings match. Use the exact magic number from your EA — Mag3Lab never invents one.</p>
              </CardHeader>
              <CardContent>
                <form onSubmit={createAssignment} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-magic">Magic number (or leave empty for comment-only)</Label>
                    <Input id="assign-magic" value={magicInput} onChange={(e) => setMagicInput(e.target.value)} inputMode="numeric" placeholder="Exact magic number" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-symbol">Symbol constraint (optional)</Label>
                    <Input id="assign-symbol" value={assignSymbol} onChange={(e) => setAssignSymbol(e.target.value.toUpperCase())} placeholder="Any symbol, e.g. EURUSD" maxLength={32} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-comment">Comment pattern (optional, regex or text; min 3 chars)</Label>
                    <Input id="assign-comment" value={assignComment} onChange={(e) => setAssignComment(e.target.value)} placeholder="e.g. Mag3Fade" maxLength={120} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-account">MT5 account</Label>
                    <Select id="assign-account" value={assignAccount} onChange={(e) => setAssignAccount(e.target.value)}>
                      <option value="all">All accounts</option>
                      {accounts.map((a: Account) => (
                        <option key={a.id} value={a.id}>{a.login} · {a.broker_server || "MT5"}</option>
                      ))}
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-version">Strategy version (optional)</Label>
                    <Select id="assign-version" value={assignVersion} onChange={(e) => setAssignVersion(e.target.value)}>
                      <option value="">Unversioned</option>
                      {strategyVersions.map((v) => (
                        <option key={v.id} value={v.id}>{v.version}</option>
                      ))}
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="assign-priority">Priority (higher wins)</Label>
                    <Input id="assign-priority" type="number" min={0} max={10000} value={assignPriority} onChange={(e) => setAssignPriority(e.target.value)} />
                  </div>
                  <div className="flex items-end gap-2 sm:col-span-2 xl:col-span-3">
                    <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save mapping"}</Button>
                    <Button type="button" variant="ghost" onClick={() => setShowAssignmentForm(false)}>Cancel</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Research filters</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {selectedAccountId ? "Closed trades for the selected account in the top bar." : "No account selected. Metrics are empty until an account is connected."}
                </p>
              </div>
              {hasFilters ? (
                <Button variant="ghost" size="sm" onClick={() => { setFromDate(""); setToDate(""); setSessionFilter("all"); setSymbolFilter("all"); setVersionFilter("all"); }}>
                  Reset filters
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div className="space-y-1.5">
                <Label htmlFor="filter-from">From (UTC close date)</Label>
                <Input id="filter-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-8 text-xs" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="filter-to">To (UTC close date)</Label>
                <Input id="filter-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="h-8 text-xs" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="filter-session">Trading session</Label>
                <Select id="filter-session" value={sessionFilter} onChange={(e) => setSessionFilter(e.target.value)} className="h-8 text-xs">
                  <option value="all">All sessions</option>
                  {SESSIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="filter-symbol">Symbol</Label>
                <Select id="filter-symbol" value={symbolFilter} onChange={(e) => setSymbolFilter(e.target.value)} className="h-8 text-xs">
                  <option value="all">All symbols</option>
                  {symbolOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="filter-version">Strategy version</Label>
                <Select id="filter-version" value={versionFilter} onChange={(e) => setVersionFilter(e.target.value)} className="h-8 text-xs" disabled={!selectedStrategy}>
                  <option value="all">All versions</option>
                  <option value="__none__">Unversioned</option>
                  {strategyVersions.map((v) => <option key={v.id} value={v.id}>{v.version}</option>)}
                </Select>
              </div>
            </CardContent>
          </Card>

          {loading && deals.length === 0 ? (
            <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
              {Array.from({ length: 12 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}
            </div>
          ) : (
            <>
              <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                <Kpi label="Total trades" value={String(summary.totalTrades)} sub={`${summary.winningTrades}W · ${summary.losingTrades}L · ${summary.breakEvenTrades}BE`} />
                <Kpi label="Net P/L" value={fmtSignedMoney(summary.netProfit, currency)} tone={summary.netProfit > 0 ? "positive" : summary.netProfit < 0 ? "negative" : "neutral"} sub={`Commission ${fmtSignedMoney(summary.totalCommission, currency)} · swap ${fmtSignedMoney(summary.totalSwap, currency)}`} />
                <Kpi label="Win rate" value={summary.winRate === null ? "—" : fmtPct(summary.winRate, 1)} sub={`${summary.winningTrades} of ${summary.totalTrades} closed trades`} />
                <Kpi label="Profit factor" value={summary.profitFactor === null ? (summary.grossProfit > 0 ? "∞" : "—") : fmtRatio(summary.profitFactor)} sub={`Gross +${fmtMoney(summary.grossProfit, currency)} / −${fmtMoney(summary.grossLoss, currency)}`} />
                <Kpi label="Expectancy" value={fmtSignedMoney(summary.expectancy, currency)} tone={summary.expectancy !== null && summary.expectancy > 0 ? "positive" : summary.expectancy !== null && summary.expectancy < 0 ? "negative" : "neutral"} sub="Net P/L per closed trade" />
                <Kpi label="Max trade drawdown" value={fmtMoney(summary.maxDrawdownAbs, currency)} sub="Peak-to-trough of cumulative net P/L" />
                <Kpi label="Average win" value={summary.averageWin === null ? "—" : fmtSignedMoney(summary.averageWin, currency)} tone="positive" sub="Gross profit / winning trades" />
                <Kpi label="Average loss" value={summary.averageLoss === null ? "—" : `−${fmtMoney(summary.averageLoss, currency)}`} tone="negative" sub="Gross loss / losing trades" />
                <Kpi label="Recovery factor" value={fmtRatio(summary.recoveryFactor)} sub="Net P/L / max trade drawdown" />
                <Kpi label="Consecutive wins / losses" value={`${summary.maxConsecutiveWins} / ${summary.maxConsecutiveLosses}`} sub="Longest streaks in filtered trades" />
                <Kpi label="Avg holding time" value={summary.averageHoldingMinutes === null ? "—" : `${fmtNumber(summary.averageHoldingMinutes, 1)} min`} sub="Open to final close" />
                <Kpi label="Trading frequency" value={summary.tradesPerWeek === null ? "—" : `${fmtNumber(summary.tradesPerWeek, 1)} / wk`} sub="Closed trades per week in span" />
              </section>

              {filteredTrades.length === 0 ? (
                <EmptyState
                  icon={Target}
                  title={selectedAccountId ? "No closed trades match this view" : "No account selected"}
                  description={
                    selectedAccountId
                      ? selectedStrategy
                        ? "Either no closed trades are assigned to this strategy yet, or the filters exclude them. Map the exact magic number and check the filters."
                        : "No Unassigned closed trades match the filters."
                      : "Connect a collector and choose an account to measure live strategy performance."
                  }
                  action={!selectedAccountId ? <Button asChild variant="secondary"><Link href="/settings">Connections & Settings</Link></Button> : undefined}
                />
              ) : (
                <>
                  <Card>
                    <CardHeader className="flex-row items-center justify-between space-y-0">
                      <div>
                        <CardTitle>Cumulative net P/L · filtered trades</CardTitle>
                        <p className="mt-1 text-xs text-muted-foreground">Realised closed-trade net P/L, ordered by close time</p>
                      </div>
                      <Badge variant="muted">{filteredTrades.length} trades</Badge>
                    </CardHeader>
                    <CardContent className="pt-4">
                      <TimeSeriesChart
                        height={260}
                        series={[{
                          id: "cumulative",
                          label: "Cumulative net P/L",
                          color: "#34d399",
                          type: "area",
                          data: curve,
                          topColor: "rgba(52,211,153,0.20)",
                          bottomColor: "rgba(52,211,153,0.01)",
                        }]}
                        valueFormatter={(v) => fmtSignedMoney(v, currency)}
                      />
                    </CardContent>
                  </Card>

                  <section className="grid gap-4 xl:grid-cols-2">
                    <Card>
                      <CardHeader><CardTitle>Performance by symbol</CardTitle></CardHeader>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Symbol</TableHead>
                            <TableHead className="text-right">Trades</TableHead>
                            <TableHead className="text-right">Win rate</TableHead>
                            <TableHead className="text-right">Profit factor</TableHead>
                            <TableHead className="text-right">Expectancy</TableHead>
                            <TableHead className="text-right">Net P/L</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {bySymbol.map((row) => (
                            <TableRow key={row.symbol}>
                              <TableCell className="font-mono text-xs font-medium">{row.symbol}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{row.summary.totalTrades}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtPct(row.summary.winRate, 1)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{row.summary.profitFactor === null ? (row.summary.grossProfit > 0 ? "∞" : "—") : fmtRatio(row.summary.profitFactor)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtSignedMoney(row.summary.expectancy, currency)}</TableCell>
                              <TableCell className={cn("tabular text-right font-mono text-xs font-medium", row.summary.netProfit > 0 ? "text-positive" : row.summary.netProfit < 0 ? "text-negative" : "")}>{fmtSignedMoney(row.summary.netProfit, currency)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </Card>

                    <Card>
                      <CardHeader><CardTitle>Performance by UTC session</CardTitle></CardHeader>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Session (UTC)</TableHead>
                            <TableHead className="text-right">Trades</TableHead>
                            <TableHead className="text-right">Win rate</TableHead>
                            <TableHead className="text-right">Profit factor</TableHead>
                            <TableHead className="text-right">Expectancy</TableHead>
                            <TableHead className="text-right">Net P/L</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {bySession.map((row) => (
                            <TableRow key={row.session}>
                              <TableCell className="text-xs font-medium">{row.session}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{row.summary.totalTrades}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtPct(row.summary.winRate, 1)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{row.summary.profitFactor === null ? (row.summary.grossProfit > 0 ? "∞" : "—") : fmtRatio(row.summary.profitFactor)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtSignedMoney(row.summary.expectancy, currency)}</TableCell>
                              <TableCell className={cn("tabular text-right font-mono text-xs font-medium", row.summary.netProfit > 0 ? "text-positive" : row.summary.netProfit < 0 ? "text-negative" : "text-muted-foreground")}>{row.summary.totalTrades > 0 ? fmtSignedMoney(row.summary.netProfit, currency) : "—"}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </Card>
                  </section>

                  <Card>
                    <CardHeader className="flex-row items-center justify-between space-y-0">
                      <div>
                        <CardTitle>Closed trades</CardTitle>
                        <p className="mt-1 text-xs text-muted-foreground">Newest {recentTrades.length} matching closed trades · grouped by MT5 position ID</p>
                      </div>
                      <Badge variant="muted">{filteredTrades.length} total</Badge>
                    </CardHeader>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Closed (UTC)</TableHead>
                          <TableHead>Position</TableHead>
                          <TableHead>Symbol</TableHead>
                          <TableHead>Side</TableHead>
                          <TableHead className="text-right">Volume</TableHead>
                          <TableHead className="text-right">Magic</TableHead>
                          <TableHead>Version</TableHead>
                          <TableHead>Session</TableHead>
                          <TableHead className="text-right">Holding</TableHead>
                          <TableHead className="text-right">Net P/L</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {recentTrades.map((t) => {
                          const a = resolveStrategyAssignment(t, assignments);
                          const holdingMin = Math.max(0, (Date.parse(t.closeTime) - Date.parse(t.openTime)) / 60000);
                          return (
                            <TableRow key={t.key}>
                              <TableCell className="tabular font-mono text-[11px] text-muted-foreground">{fmtDate(t.closeTime)}</TableCell>
                              <TableCell className="tabular font-mono text-xs text-muted-foreground">{t.positionId}</TableCell>
                              <TableCell className="font-mono text-xs font-medium">{t.symbol || "—"}</TableCell>
                              <TableCell><Badge variant={t.side === "buy" ? "positive" : t.side === "sell" ? "negative" : "muted"} className="capitalize">{t.side}</Badge></TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(t.volume, 2)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs text-muted-foreground">{t.magic}</TableCell>
                              <TableCell className="text-xs text-muted-foreground">{a ? (a.strategy_version_id ? versionLabel(a.strategy_version_id) : "Unversioned") : "—"}</TableCell>
                              <TableCell className="text-xs text-muted-foreground">{sessionOf(t.closeTime)}</TableCell>
                              <TableCell className="tabular text-right font-mono text-xs">{fmtNumber(holdingMin, 1)}m</TableCell>
                              <TableCell className={cn("tabular text-right font-mono text-xs font-medium", t.netProfit > 0 ? "text-positive" : t.netProfit < 0 ? "text-negative" : "text-muted-foreground")}>{fmtSignedMoney(t.netProfit, currency)}</TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </Card>
                </>
              )}
            </>
          )}

          {selectedStrategy ? (
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Mappings & versions</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">Active mappings are evaluated by priority, then account, symbol, magic and optional comment pattern.</p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setShowManage((v) => !v)}>
                  {showManage ? "Hide" : "Show"}
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showManage && "rotate-180")} />
                </Button>
              </CardHeader>
              {showManage ? (
                <CardContent className="space-y-5">
                  {strategyAssignments.length === 0 ? (
                    <EmptyState compact icon={Target} title="No mappings yet" description="Add the exact magic number used by your EA so live trades are assigned to this strategy." action={<Button size="sm" onClick={() => setShowAssignmentForm(true)}><Plus className="h-3.5 w-3.5" />Map magic number</Button>} />
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Magic</TableHead>
                          <TableHead>Symbol</TableHead>
                          <TableHead>Comment pattern</TableHead>
                          <TableHead>Account</TableHead>
                          <TableHead>Version</TableHead>
                          <TableHead className="text-right">Priority</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {strategyAssignments.map((a) => (
                          <TableRow key={a.id} className={cn(!a.is_active && "opacity-50")}>
                            <TableCell className="tabular font-mono text-xs font-medium">{a.magic_number === null ? "—" : a.magic_number}</TableCell>
                            <TableCell className="font-mono text-xs">{a.symbol ?? "Any"}</TableCell>
                            <TableCell className="max-w-[180px] truncate font-mono text-xs text-muted-foreground" title={a.comment_pattern ?? ""}>{a.comment_pattern ?? "—"}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{a.account_id ? accounts.find((acc) => acc.id === a.account_id)?.login ?? "Account" : "All accounts"}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{a.strategy_version_id ? versionLabel(a.strategy_version_id) : "Unversioned"}</TableCell>
                            <TableCell className="tabular text-right font-mono text-xs">{a.priority}</TableCell>
                            <TableCell><Badge variant={a.is_active ? "positive" : "muted"}>{a.is_active ? "Active" : "Paused"}</Badge></TableCell>
                            <TableCell className="text-right">
                              <div className="inline-flex gap-1">
                                <Button variant="ghost" size="icon-sm" onClick={() => void toggleAssignment(a)} disabled={busy} title={a.is_active ? "Pause mapping" : "Activate mapping"}>
                                  <Power className="h-3.5 w-3.5" />
                                </Button>
                                <Button variant="ghost" size="icon-sm" onClick={() => void deleteAssignment(a)} disabled={busy} title="Delete mapping">
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}

                  <div>
                    <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Registered versions</div>
                    {strategyVersions.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border px-4 py-4 text-xs text-muted-foreground">
                        No versions registered for this strategy yet. Add V1, V2 and later versions to compare backtests and live results.
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {strategyVersions.map((v) => (
                          <div key={v.id} className="flex items-center gap-2 rounded-md border border-border bg-background/40 py-1.5 pl-3 pr-1.5 text-xs">
                            <span className="font-medium text-foreground">{v.version}</span>
                            {v.notes ? <span className="max-w-[220px] truncate text-muted-foreground">{v.notes}</span> : null}
                            <Button variant="ghost" size="icon-sm" className="h-6 w-6" onClick={() => void deleteVersion(v)} disabled={busy} title="Delete version">
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              ) : null}
            </Card>
          ) : null}

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Trade grouping: all deals with the same MT5 position ID form one trade; partial closes are aggregated. Net P/L includes profit, commission, swap and fee for the whole position. Win rate is winning trades divided by all closed trades. Profit factor is undefined (shown as ∞ when there are profits) if there are no losing trades. Max trade drawdown is the peak-to-trough decline of cumulative net P/L and is not an account equity drawdown.
            Live version attribution uses the current mapping; re-map magic numbers prospectively when you deploy a new EA version.
            {dealBasisCapped ? " Statistics use the latest 20,000 deals loaded." : ""}
          </p>
        </>
      )}
    </div>
  );
}
