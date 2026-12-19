"use client";

import * as React from "react";
import {
  BellRing,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Laptop,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import type { AlertRule, AlertRuleType, Collector } from "@mag3lab/shared-types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { createClient } from "@/lib/supabase/client";
import { cn, errorMessage, fmtDate, timeAgo } from "@/lib/utils";

type RuleInfo = {
  label: string;
  description: string;
  thresholdLabel: string | null;
  placeholder: string;
  defaultThreshold: number | null;
  integer?: boolean;
};

const RULE_ORDER: AlertRuleType[] = [
  "drawdown_pct",
  "consecutive_losses",
  "collector_offline_seconds",
  "stale_data_seconds",
  "new_trade",
  "trade_closed",
];

const RULE_INFO: Record<AlertRuleType, RuleInfo> = {
  drawdown_pct: {
    label: "Equity drawdown threshold",
    description: "Alert when current equity falls below the running peak equity by this percentage.",
    thresholdLabel: "Threshold (%)",
    placeholder: "5",
    defaultThreshold: 5,
  },
  consecutive_losses: {
    label: "Consecutive losing trades",
    description: "Alert when the most recent closed trades are all losses and reach this count.",
    thresholdLabel: "Losing streak",
    placeholder: "5",
    defaultThreshold: 5,
    integer: true,
  },
  collector_offline_seconds: {
    label: "Collector offline",
    description: "Alert when the paired collector sends no heartbeat for this many seconds.",
    thresholdLabel: "Threshold (seconds)",
    placeholder: "60",
    defaultThreshold: 60,
    integer: true,
  },
  stale_data_seconds: {
    label: "Stale account data",
    description: "Alert when the newest account snapshot is older than this many seconds.",
    thresholdLabel: "Threshold (seconds)",
    placeholder: "30",
    defaultThreshold: 30,
    integer: true,
  },
  new_trade: {
    label: "New trade opened",
    description: "Server-side alert when the collector observes a newly opened position.",
    thresholdLabel: null,
    placeholder: "",
    defaultThreshold: null,
  },
  trade_closed: {
    label: "Trade closed",
    description: "Server-side alert when the collector observes a closing deal.",
    thresholdLabel: null,
    placeholder: "",
    defaultThreshold: null,
  },
};

function parseThresholdInput(info: RuleInfo, raw: string): { ok: true; value: number | null } | { ok: false; message: string } {
  if (!info.thresholdLabel) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, message: `${info.thresholdLabel} is required.` };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, message: `${info.thresholdLabel} must be a number greater than 0.` };
  if (info.integer && !Number.isInteger(value)) return { ok: false, message: `${info.thresholdLabel} must be a whole number.` };
  return { ok: true, value };
}

function collectorBadge(collector: Collector): { label: string; variant: "positive" | "warning" | "negative" | "muted" } {
  if (collector.revoked_at) return { label: "Revoked", variant: "negative" };
  switch (collector.status) {
    case "connected":
      return { label: "Connected", variant: "positive" };
    case "syncing":
      return { label: "Syncing", variant: "muted" };
    case "delayed":
      return { label: "Delayed", variant: "warning" };
    case "error":
      return { label: "Error", variant: "negative" };
    default:
      return { label: "Offline", variant: "muted" };
  }
}

export default function SettingsPage() {
  const { user, accounts, collectors, alertRules, refreshMeta, metaLoading, nowMs } = useApp();
  const supabase = React.useMemo(() => createClient(), []);

  const [notice, setNotice] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  // Pairing
  const [pairLabel, setPairLabel] = React.useState("");
  const [pairing, setPairing] = React.useState(false);
  const [pair, setPair] = React.useState<{ code: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = React.useState(false);

  // Collectors
  const [collectorBusyId, setCollectorBusyId] = React.useState<string | null>(null);

  // Add rule
  const availableTypes = React.useMemo(
    () => RULE_ORDER.filter((type) => !alertRules.some((r) => r.rule_type === type)),
    [alertRules],
  );
  const [newType, setNewType] = React.useState<AlertRuleType | "">("");
  const [newThreshold, setNewThreshold] = React.useState("");
  const [addingRule, setAddingRule] = React.useState(false);

  React.useEffect(() => {
    if (availableTypes.length === 0) {
      setNewType("");
      setNewThreshold("");
      return;
    }
    setNewType((prev) => {
      if (prev && availableTypes.includes(prev)) return prev;
      const first = availableTypes[0]!;
      if (!prev) setNewThreshold(RULE_INFO[first].defaultThreshold === null ? "" : String(RULE_INFO[first].defaultThreshold));
      return first;
    });
  }, [availableTypes]);

  const downloadUrl = process.env.NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL || "/downloads/mag3lab-collector.zip";
  const repoUrl = process.env.NEXT_PUBLIC_GITHUB_REPO_URL || "https://github.com/princessekiboobo-dev/mag3fade-lab";
  const setupDocsUrl = `${repoUrl.replace(/\/+$/, "")}/blob/main/docs/COLLECTOR_SETUP.md`;

  const secondsLeft = pair ? Math.max(0, Math.floor((Date.parse(pair.expiresAt) - nowMs) / 1000)) : 0;
  const pairExpired = pair ? secondsLeft <= 0 : false;
  const countdown = `${String(Math.floor(secondsLeft / 60)).padStart(2, "0")}:${String(secondsLeft % 60).padStart(2, "0")}`;

  async function callFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
    const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!base || !anon) throw new Error("Supabase public environment variables are not configured.");
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Your session has expired. Sign in again.");
    let response: Response;
    try {
      response = await fetch(`${base}/functions/v1/${name}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: anon,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("Could not reach the Edge Function. Check your connection and that the function is deployed.");
    }
    const payload = (await response.json().catch(() => null)) as (T & { ok?: boolean; message?: string; error?: string }) | null;
    if (!response.ok || !payload || payload.ok === false) {
      throw new Error(payload?.message ?? `Request failed (HTTP ${response.status}). Is the Edge Function deployed?`);
    }
    return payload as T;
  }

  async function generatePairingCode(event: React.FormEvent) {
    event.preventDefault();
    setPairing(true);
    setActionError(null);
    setNotice(null);
    setCopied(false);
    try {
      const result = await callFunction<{ pairing_code: string; expires_at: string }>("collector-pair", {
        action: "create",
        label: pairLabel.trim() || undefined,
      });
      setPair({ code: result.pairing_code, expiresAt: result.expires_at });
      refreshMeta().catch(() => undefined);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setPairing(false);
    }
  }

  async function copyPairingCode() {
    if (!pair) return;
    try {
      await navigator.clipboard.writeText(pair.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionError("Could not copy automatically. Select the code and copy it manually.");
    }
  }

  async function renameCollector(collector: Collector) {
    if (collector.revoked_at) return;
    const next = window.prompt("Collector name", collector.name);
    if (next === null) return;
    const name = next.trim();
    if (!name || name === collector.name) return;
    if (name.length > 100) {
      setActionError("Collector name must be 100 characters or fewer.");
      return;
    }
    setCollectorBusyId(collector.id);
    setActionError(null);
    try {
      const { error } = await supabase.from("collectors").update({ name }).eq("id", collector.id);
      if (error) throw error;
      await refreshMeta();
      setNotice(`Renamed collector to "${name}".`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setCollectorBusyId(null);
    }
  }

  async function revokeCollector(collector: Collector) {
    if (collector.revoked_at) return;
    if (!window.confirm(`Revoke collector "${collector.name}"? Its token stops working immediately. Re-pairing creates a new collector.`)) return;
    setCollectorBusyId(collector.id);
    setActionError(null);
    setNotice(null);
    try {
      await callFunction("revoke-collector", { collector_id: collector.id });
      await refreshMeta();
      setNotice(`Revoked collector "${collector.name}".`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setCollectorBusyId(null);
    }
  }

  async function saveRule(id: string, patch: { enabled: boolean; threshold: number | null }) {
    const { error } = await supabase.from("alert_rules").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
    await refreshMeta();
  }

  async function deleteRule(rule: AlertRule) {
    const info = RULE_INFO[rule.rule_type];
    if (!window.confirm(`Delete the "${info.label}" alert rule? You can restore defaults or add it again later.`)) return;
    setActionError(null);
    try {
      const { error } = await supabase.from("alert_rules").delete().eq("id", rule.id);
      if (error) throw error;
      await refreshMeta();
      setNotice(`Deleted alert rule "${info.label}".`);
    } catch (err) {
      setActionError(errorMessage(err));
    }
  }

  async function addRule(event: React.FormEvent) {
    event.preventDefault();
    if (!user || !newType) return;
    const info = RULE_INFO[newType];
    const parsed = parseThresholdInput(info, newThreshold);
    if (!parsed.ok) {
      setActionError(parsed.message);
      return;
    }
    setAddingRule(true);
    setActionError(null);
    try {
      const { error } = await supabase.from("alert_rules").insert({
        owner_id: user.id,
        rule_type: newType,
        enabled: true,
        threshold: parsed.value,
        params: {},
      });
      if (error) throw error;
      await refreshMeta();
      setNotice(`Added alert rule "${info.label}".`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setAddingRule(false);
    }
  }

  async function restoreDefaults() {
    if (!user) return;
    const rows = availableTypes.map((type) => ({
      owner_id: user.id,
      rule_type: type,
      enabled: true,
      threshold: RULE_INFO[type].defaultThreshold,
      params: {},
    }));
    if (rows.length === 0) return;
    setActionError(null);
    try {
      const { error } = await supabase.from("alert_rules").upsert(rows, { onConflict: "owner_id,rule_type", ignoreDuplicates: true });
      if (error) throw error;
      await refreshMeta();
      setNotice(`Restored ${rows.length} default alert rule${rows.length === 1 ? "" : "s"}.`);
    } catch (err) {
      setActionError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="System"
        title="Connections & Settings"
        description="Pair a read-only Windows collector, manage alert thresholds and review connected accounts. The collector never receives a service-role key and cannot place, modify or close trades."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void refreshMeta()} disabled={metaLoading}>
            <RefreshCw className={cn("h-3.5 w-3.5", metaLoading && "animate-spin")} />
            Refresh
          </Button>
        }
      />

      {actionError ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <div className="flex items-start gap-2.5"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{actionError}</span></div>
          <button type="button" onClick={() => setActionError(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-positive/25 bg-positive/10 px-4 py-3 text-xs leading-relaxed text-positive">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}

      <section className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-positive" />
              <CardTitle>Pair a collector</CardTitle>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Create a one-time pairing code, then enter it in the collector on the Windows VPS. The code expires after 10 minutes, works for one collector, and is shown only once. A new code cancels any older unused code.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={generatePairingCode} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="pair-label">Collector label (optional)</Label>
                <Input id="pair-label" value={pairLabel} onChange={(e) => setPairLabel(e.target.value)} placeholder="Exness VPS collector" maxLength={100} />
              </div>
              <Button type="submit" disabled={pairing} className="shrink-0">
                {pairing ? "Creating…" : "Generate pairing code"}
              </Button>
            </form>

            {pair ? (
              <div className={cn("rounded-lg border p-4", pairExpired ? "border-warning/30 bg-warning/[0.06]" : "border-positive/25 bg-positive/[0.06]")}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">One-time pairing code</div>
                    <div className="mt-1.5 select-all font-mono text-2xl font-semibold tracking-[0.18em] text-foreground sm:text-3xl">{pair.code}</div>
                    <div className="mt-2 text-[11px] text-muted-foreground">
                      {pairExpired ? "This code has expired. Generate a new one." : `Expires in ${countdown} · at ${fmtDate(pair.expiresAt)} UTC`}
                    </div>
                  </div>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void copyPairingCode()} disabled={pairExpired}>
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? "Copied" : "Copy code"}
                  </Button>
                </div>
                <p className="mt-3 border-t border-border/60 pt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  Enter this code in the collector setup wizard on the VPS. Only a hash is stored in the database; Mag3Lab cannot show this code again.
                </p>
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-border px-4 py-4 text-xs leading-relaxed text-muted-foreground">
                No active pairing code in this view. Generate one when you are ready to run the collector installer on the VPS.
              </div>
            )}
            <div className="flex items-start gap-2.5 rounded-md border border-border/70 bg-background/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" />
              <span>Read-only: the collector reads account, position and deal history from the logged-in MT5 terminal. It never opens or changes trades, never logs in to your broker, and never asks for your broker password.</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Laptop className="h-4 w-4 text-positive" />
              <CardTitle>Collector for Windows VPS</CardTitle>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Download the Mag3Lab Collector package and run it on the same Windows VPS as the standard MetaTrader 5 terminal, with your Exness account already logged in.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <a href={downloadUrl} target="_blank" rel="noreferrer">
                  <Download className="h-4 w-4" />
                  Download collector ZIP
                </a>
              </Button>
              <Button asChild variant="secondary">
                <a href={setupDocsUrl} target="_blank" rel="noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" />
                  Setup guide
                </a>
              </Button>
            </div>
            <div className="break-all rounded-md border border-border/70 bg-background/40 px-3 py-2 font-mono text-[10px] text-muted-foreground">{downloadUrl}</div>
            <ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-muted-foreground marker:text-muted-foreground/70">
              <li>Generate a pairing code in the card on the left. You have 10 minutes to use it.</li>
              <li>On the Windows VPS, download and extract the ZIP to a temporary folder. The VPS needs Python 3.10+ (64-bit) and the standard MT5 terminal running and logged in to your Exness account.</li>
              <li>Open PowerShell in the extracted folder and run <span className="font-mono text-foreground">powershell -ExecutionPolicy Bypass -File .\install-collector.ps1</span>. Enter the Supabase URL, public anon key and pairing code when prompted. Full commands are in the setup guide.</li>
              <li>The collector stores its own token locally, sends its first connection test, and registers the MT5 account automatically. Refresh this page to see it.</li>
            </ol>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              The package contains no service-role key. It uses only the public anon key for one-time pairing and its own collector token afterwards. Never paste a service-role key or broker password into the collector.
            </p>
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>Collectors</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">{collectors.length} paired {collectors.length === 1 ? "collector" : "collectors"} · tokens are stored hashed and shown only as a prefix</p>
          </div>
          <Badge variant="muted">{collectors.filter((c) => !c.revoked_at).length} active</Badge>
        </CardHeader>
        {collectors.length === 0 ? (
          <div className="px-5 py-4">
            <EmptyState
              icon={Laptop}
              title="No collector paired yet"
              description="Generate a pairing code above and follow the Windows installer steps. Paired collectors appear here with heartbeat, version and last error."
            />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Collector</TableHead>
                <TableHead>Linked account</TableHead>
                <TableHead>Token</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last heartbeat</TableHead>
                <TableHead>Paired</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {collectors.map((c) => {
                const badge = collectorBadge(c);
                const linked = accounts.find((a) => a.collector_id === c.id);
                const busy = collectorBusyId === c.id;
                return (
                  <TableRow key={c.id} className={cn(c.revoked_at && "opacity-60")}>
                    <TableCell className="max-w-[240px]">
                      <div className="truncate text-xs font-medium text-foreground">{c.name}</div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                        {c.hostname ?? "unknown host"}{c.platform ? ` · ${c.platform}` : ""}{c.version ? ` · v${c.version}` : ""}
                      </div>
                      {c.last_error ? <div className="mt-0.5 truncate text-[10px] text-negative" title={c.last_error}>{c.last_error}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      {linked ? (
                        <span className="font-mono text-foreground">{linked.login}<span className="text-muted-foreground"> · {linked.broker_server || "MT5"}</span></span>
                      ) : (
                        <span className="text-muted-foreground">Not linked</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-[11px] text-muted-foreground">{c.token_prefix}…</TableCell>
                    <TableCell><Badge variant={badge.variant}>{badge.label}</Badge></TableCell>
                    <TableCell className="text-[11px] text-muted-foreground" title={c.last_seen_at ?? undefined}>
                      {c.last_seen_at ? `${timeAgo(c.last_seen_at, nowMs)} · ${fmtDate(c.last_seen_at)}` : "Never"}
                    </TableCell>
                    <TableCell className="text-[11px] text-muted-foreground">{fmtDate(c.paired_at, false)}</TableCell>
                    <TableCell className="text-right">
                      {!c.revoked_at ? (
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon-sm" onClick={() => void renameCollector(c)} disabled={busy} title="Rename collector">
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button variant="ghost" size="icon-sm" onClick={() => void revokeCollector(c)} disabled={busy} title="Revoke collector token" className="hover:text-negative">
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Revoked {fmtDate(c.revoked_at, false)}</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <div className="flex items-center gap-2">
                <BellRing className="h-4 w-4 text-positive" />
                <CardTitle>Alert rules</CardTitle>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Threshold rules are evaluated against live account and trade data. New-trade and trade-closed alerts are raised server-side when the collector ingests them. Alerts appear in the bell menu.
              </p>
            </div>
            {availableTypes.length > 0 ? (
              <Button variant="secondary" size="sm" onClick={() => void restoreDefaults()} className="shrink-0">
                <RotateCcw className="h-3.5 w-3.5" />
                Restore defaults
              </Button>
            ) : null}
          </CardHeader>
          {alertRules.length === 0 ? (
            <CardContent>
              <div className="rounded-md border border-dashed border-border px-4 py-5 text-xs leading-relaxed text-muted-foreground">
                No alert rules are configured. Add a rule below or restore the defaults.
              </div>
            </CardContent>
          ) : (
            <div className="divide-y divide-border">
              {RULE_ORDER.filter((type) => alertRules.some((r) => r.rule_type === type)).map((type) => {
                const rule = alertRules.find((r) => r.rule_type === type);
                if (!rule) return null;
                return <AlertRuleRow key={`${rule.id}:${rule.enabled}:${rule.threshold ?? "none"}`} rule={rule} onSave={saveRule} onDelete={deleteRule} />;
              })}
              {alertRules.some((r) => !RULE_ORDER.includes(r.rule_type)) ? (
                <div className="px-5 py-3 text-[11px] text-muted-foreground">This table contains rule types that this version of the web app does not recognise; they were left unchanged.</div>
              ) : null}
            </div>
          )}
          <div className="border-t border-border px-5 py-4">
            {availableTypes.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">All six rule types are configured. Delete a rule to add it again.</p>
            ) : (
              <form onSubmit={addRule} className="flex flex-col gap-3 lg:flex-row lg:items-end">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Label htmlFor="new-rule-type">Add alert rule</Label>
                  <Select
                    id="new-rule-type"
                    value={newType}
                    onChange={(e) => {
                      const next = e.target.value as AlertRuleType;
                      setNewType(next);
                      setNewThreshold(RULE_INFO[next].defaultThreshold === null ? "" : String(RULE_INFO[next].defaultThreshold));
                    }}
                  >
                    {availableTypes.map((type) => <option key={type} value={type}>{RULE_INFO[type].label}</option>)}
                  </Select>
                </div>
                {newType && RULE_INFO[newType].thresholdLabel ? (
                  <div className="w-full space-y-1.5 sm:w-[190px]">
                    <Label htmlFor="new-rule-threshold">{RULE_INFO[newType].thresholdLabel}</Label>
                    <Input
                      id="new-rule-threshold"
                      type="number"
                      min="0"
                      step={RULE_INFO[newType].integer ? "1" : "any"}
                      value={newThreshold}
                      onChange={(e) => setNewThreshold(e.target.value)}
                      placeholder={RULE_INFO[newType].placeholder}
                    />
                  </div>
                ) : null}
                <Button type="submit" variant="secondary" disabled={addingRule || !newType} className="shrink-0">
                  <Plus className="h-3.5 w-3.5" />
                  {addingRule ? "Adding…" : "Add rule"}
                </Button>
              </form>
            )}
          </div>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-positive" />
              <CardTitle>Connected MT5 accounts</CardTitle>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Accounts are registered automatically by the collector from the terminal it reads. One collector maps to one MT5 account.</p>
          </CardHeader>
          {accounts.length === 0 ? (
            <CardContent>
              <div className="rounded-md border border-dashed border-border px-4 py-5 text-xs leading-relaxed text-muted-foreground">
                No account registered yet. Pair a collector with a valid pairing code and start it while the MT5 terminal is logged in to your Exness account. The first heartbeat/snapshot creates the account here.
              </div>
            </CardContent>
          ) : (
            <div className="divide-y divide-border">
              {accounts.map((a) => {
                const collector = collectors.find((c) => c.id === a.collector_id);
                return (
                  <div key={a.id} className="px-5 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-foreground">{a.login}</span>
                        <Badge variant={a.is_active ? "positive" : "muted"}>{a.is_active ? "Active" : "Inactive"}</Badge>
                      </div>
                      <span className="font-mono text-[11px] text-muted-foreground">{a.currency} · leverage {a.leverage ?? "—"}</span>
                    </div>
                    <div className="mt-1.5 grid gap-x-4 gap-y-1 text-[11px] text-muted-foreground sm:grid-cols-2">
                      <div>Broker server: <span className="font-mono text-foreground">{a.broker_server || "—"}</span></div>
                      <div>Broker: <span className="text-foreground">{a.broker_name ?? "—"}</span></div>
                      <div>Collector: <span className="text-foreground">{collector ? `${collector.name}${collector.revoked_at ? " (revoked)" : ""}` : "Not linked"}</span></div>
                      <div>Last snapshot: <span className="text-foreground">{a.last_snapshot_at ? `${timeAgo(a.last_snapshot_at, nowMs)} · ${fmtDate(a.last_snapshot_at)}` : "Never"}</span></div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="border-t border-border px-5 py-3 text-[11px] leading-relaxed text-muted-foreground">
            To move to a different account, pair a new collector while the MT5 terminal is logged in to that account. Historical data for each account stays separate.
          </div>
        </Card>
      </div>
    </div>
  );
}

function AlertRuleRow({
  rule,
  onSave,
  onDelete,
}: {
  rule: AlertRule;
  onSave: (id: string, patch: { enabled: boolean; threshold: number | null }) => Promise<void>;
  onDelete: (rule: AlertRule) => Promise<void>;
}) {
  const info = RULE_INFO[rule.rule_type];
  const initialThreshold = rule.threshold === null || rule.threshold === undefined ? "" : String(rule.threshold);
  const [enabled, setEnabled] = React.useState(rule.enabled);
  const [threshold, setThreshold] = React.useState(initialThreshold);
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [rowError, setRowError] = React.useState<string | null>(null);

  const dirty = enabled !== rule.enabled || (info.thresholdLabel !== null && threshold.trim() !== initialThreshold);

  async function save() {
    const parsed = parseThresholdInput(info, threshold);
    if (!parsed.ok) {
      setRowError(parsed.message);
      return;
    }
    setSaving(true);
    setRowError(null);
    setSaved(false);
    try {
      await onSave(rule.id, { enabled, threshold: parsed.value });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setRowError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <label className="flex min-w-0 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border bg-background accent-emerald-400"
            aria-label={`Enable ${info.label}`}
          />
          <span className="min-w-0">
            <span className="block text-xs font-medium text-foreground">{info.label}</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">{info.description}</span>
          </span>
        </label>
        <div className="flex shrink-0 items-center gap-2 sm:pl-3">
          {info.thresholdLabel ? (
            <div className="flex items-center gap-2">
              <Label htmlFor={`rule-threshold-${rule.id}`} className="sr-only">{info.thresholdLabel}</Label>
              <Input
                id={`rule-threshold-${rule.id}`}
                type="number"
                min="0"
                step={info.integer ? "1" : "any"}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                placeholder={info.placeholder}
                className="h-8 w-[112px] text-right font-mono text-xs"
              />
              <span className="w-[128px] text-[11px] text-muted-foreground">{info.thresholdLabel}</span>
            </div>
          ) : (
            <span className="text-[11px] text-muted-foreground">No threshold</span>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={() => void save()} disabled={saving || !dirty}>
            {saved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            {saving ? "Saving…" : saved ? "Saved" : "Save"}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => void onDelete(rule)} title={`Delete ${info.label}`} className="hover:text-negative">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {rowError ? (
        <p role="alert" className="mt-2 text-[11px] text-negative">{rowError}</p>
      ) : (
        <div className="mt-1.5 flex items-center gap-2 text-[10px] text-muted-foreground sm:pl-7">
          <span>{enabled ? "Enabled" : "Disabled"}</span>
          {info.thresholdLabel && rule.threshold !== null ? <span>· current saved threshold: <span className="font-mono text-foreground">{String(rule.threshold)}</span></span> : null}
        </div>
      )}
    </div>
  );
}
