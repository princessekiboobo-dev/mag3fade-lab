"use client";

import * as React from "react";
import Link from "next/link";
import { Bot, CircleAlert, Info, Send, ShieldAlert, Sparkles } from "lucide-react";
import type { AnalysisResult, AnalystConfig } from "@/lib/ai/types";
import { useApp } from "@/components/providers";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, fmtDate } from "@/lib/utils";

const SUGGESTED_QUESTIONS = [
  "Summarise current live performance and flag the weakest evidence.",
  "How does the latest backtest compare with live results, and what conditions differ?",
  "Review the current drawdown picture: depth, duration and recovery.",
  "Which risks should I check before increasing size?",
];

const MAX_QUESTION_CHARS = 1500;

function formatSummaryValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  return String(value);
}

export default function AnalystPage() {
  const { accounts, strategies, selectedAccountId } = useApp();

  const [config, setConfig] = React.useState<AnalystConfig | null>(null);
  const [configLoading, setConfigLoading] = React.useState(true);
  const [configError, setConfigError] = React.useState<string | null>(null);

  const [accountChoice, setAccountChoice] = React.useState("");
  const [strategyChoice, setStrategyChoice] = React.useState("");
  const [question, setQuestion] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const [askError, setAskError] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<Array<{ id: string; question: string; result: AnalysisResult }>>([]);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      setConfigLoading(true);
      try {
        const res = await fetch("/api/analyst", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as (AnalystConfig & { message?: string }) | null;
        if (cancelled) return;
        if (!res.ok || !data) throw new Error(data?.message ?? "Could not read the analyst configuration.");
        setConfig(data);
        setConfigError(null);
      } catch (err) {
        if (!cancelled) setConfigError(errorMessage(err));
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (selectedAccountId) {
      setAccountChoice((prev) => prev || selectedAccountId);
    }
  }, [selectedAccountId]);

  async function ask(event?: React.FormEvent) {
    event?.preventDefault();
    const trimmed = question.trim();
    if (trimmed.length < 3) {
      setAskError("Ask a question with at least 3 characters.");
      return;
    }
    if (trimmed.length > MAX_QUESTION_CHARS) {
      setAskError(`Keep the question under ${MAX_QUESTION_CHARS} characters.`);
      return;
    }
    setAsking(true);
    setAskError(null);
    try {
      const res = await fetch("/api/analyst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          accountId: accountChoice || undefined,
          strategyId: strategyChoice || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | (AnalysisResult & { ok?: boolean; message?: string; error?: string; config?: AnalystConfig })
        | null;
      if (!res.ok || !data || data.ok !== true) {
        if (data?.error === "ai_not_configured" && data.config) {
          setConfig({ ...data.config, configured: false, missing: data.config.missing ?? [], issue: data.config.issue ?? null, base_url_set: data.config.base_url_set ?? false });
        }
        const code = data?.error ? `[${data.error}] ` : "";
        throw new Error(`${code}${data?.message ?? `The analyst request failed (HTTP ${res.status}).`}`);
      }
      setResults((prev) => [{ id: crypto.randomUUID(), question: trimmed, result: data }, ...prev].slice(0, 8));
      setQuestion("");
    } catch (err) {
      setAskError(errorMessage(err));
    } finally {
      setAsking(false);
    }
  }

  const configured = config?.configured === true;
  const missing = config?.missing ?? [];
  const noAccounts = accounts.length === 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Research"
        title="AI Research Analyst"
        description="Ask questions about stored live performance, drawdown and backtests. The analyst is provider-independent and only receives computed data from your account; it cannot trade or change records."
        actions={
          config ? (
            <Badge variant={configured ? "positive" : "warning"}>
              {configured ? `Configured · ${config.provider_label ?? config.provider ?? "AI"}` : "ai_not_configured"}
            </Badge>
          ) : null
        }
      />

      {configLoading ? (
        <div className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
          <Skeleton className="h-[360px]" />
          <Skeleton className="h-[240px]" />
        </div>
      ) : configError ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{configError}</span>
        </div>
      ) : !configured ? (
        <section className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>AI provider is not configured</CardTitle>
                <Badge variant="warning">ai_not_configured</Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                No analysis can be generated until a provider is set on the server. No request is sent anywhere while unconfigured. The rest of Mag3Lab is unaffected.
              </p>
            </CardHeader>
            <CardContent className="space-y-4 text-xs leading-relaxed">
              <div className="rounded-lg border border-border bg-background/40 p-4">
                <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Server environment variables</div>
                <div className="space-y-2 font-mono text-[11px]">
                  <div><span className="text-foreground">AI_PROVIDER</span><span className="text-muted-foreground"> — openai, openrouter, anthropic or custom</span></div>
                  <div><span className="text-foreground">AI_API_KEY</span><span className="text-muted-foreground"> — provider API key (server-only, never exposed to the browser)</span></div>
                  <div><span className="text-foreground">AI_MODEL</span><span className="text-muted-foreground"> — exact model identifier from your provider</span></div>
                  <div><span className="text-foreground">AI_BASE_URL</span><span className="text-muted-foreground"> — optional override; required when AI_PROVIDER=custom</span></div>
                </div>
              </div>
              {missing.length > 0 || config?.issue ? (
                <div className="rounded-md border border-warning/25 bg-warning/[0.07] px-3.5 py-2.5 text-warning">
                  {missing.length > 0 ? <div>Missing: <span className="font-mono">{missing.join(", ")}</span></div> : null}
                  {config?.issue ? <div className="mt-1">{config.issue}</div> : null}
                </div>
              ) : null}
              <p className="text-muted-foreground">
                Set these in the Vercel project&apos;s server environment variables (not as <span className="font-mono">NEXT_PUBLIC_*</span>), then redeploy. Any OpenAI-compatible or Anthropic Messages API provider works. The key is never stored in Supabase, logged, or returned by the API.
              </p>
            </CardContent>
          </Card>
          <AnalystScopeCard />
        </section>
      ) : (
        <section className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
          <div className="space-y-4">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Ask the analyst</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">{config?.provider_label ?? config?.provider} · model {config?.model}</p>
                </div>
                <Sparkles className="h-4 w-4 text-positive" />
              </CardHeader>
              <CardContent>
                <form onSubmit={ask} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="analyst-account">Account data</Label>
                      <Select id="analyst-account" value={accountChoice} onChange={(e) => setAccountChoice(e.target.value)}>
                        <option value="">No account (metadata only)</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>{a.login} · {a.broker_server || "MT5"} · {a.currency}</option>
                        ))}
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="analyst-strategy">Focus (optional)</Label>
                      <Select id="analyst-strategy" value={strategyChoice} onChange={(e) => setStrategyChoice(e.target.value)}>
                        <option value="">All strategies</option>
                        {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="analyst-question">Research question</Label>
                      <span className="text-[11px] text-muted-foreground">{question.length}/{MAX_QUESTION_CHARS}</span>
                    </div>
                    <Textarea
                      id="analyst-question"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      maxLength={MAX_QUESTION_CHARS}
                      rows={4}
                      placeholder="e.g. What does the latest drawdown episode tell me about risk, and which evidence is weak?"
                      required
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setQuestion(q)}
                        className="focus-ring rounded-full border border-border bg-surface px-3 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                  {noAccounts && accountChoice === "" ? (
                    <div className="flex items-start gap-2.5 rounded-md border border-border/70 bg-background/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      No MT5 account is connected yet, so the analyst can see strategies, mappings and imported backtests only. <Link href="/settings" className="text-foreground underline underline-offset-4">Connections &amp; Settings</Link>
                    </div>
                  ) : null}
                  {askError ? (
                    <div role="alert" className="flex items-start gap-2.5 rounded-md border border-negative/30 bg-negative/10 px-3.5 py-2.5 text-xs leading-relaxed text-negative">
                      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{askError}</span>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[11px] leading-relaxed text-muted-foreground">Your question and a computed data summary are sent to the configured provider. Raw credentials are never sent.</p>
                    <Button type="submit" disabled={asking || question.trim().length < 3} className="shrink-0">
                      <Send className="h-3.5 w-3.5" />
                      {asking ? "Analysing…" : "Ask analyst"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {results.length === 0 && !asking ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center px-6 py-10 text-center">
                  <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-2 text-muted-foreground">
                    <Bot className="h-5 w-5" />
                  </span>
                  <div className="text-sm font-medium text-foreground">No analysis yet</div>
                  <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                    Ask a question above. The analyst receives computed live trade summaries, account drawdown, strategy mappings, recent backtest metrics and alerts — not raw account credentials.
                  </p>
                </CardContent>
              </Card>
            ) : null}

            {asking ? (
              <Card>
                <CardContent className="space-y-3 p-5">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><Bot className="h-3.5 w-3.5 animate-pulse" />Analysing stored data…</div>
                  <Skeleton className="h-3.5 w-11/12" />
                  <Skeleton className="h-3.5 w-4/5" />
                  <Skeleton className="h-3.5 w-2/3" />
                </CardContent>
              </Card>
            ) : null}

            {results.map((entry) => (
              <Card key={entry.id}>
                <CardHeader className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default">Question</Badge>
                    <span className="text-xs font-medium text-foreground">{entry.question}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{entry.result.provider} · {entry.result.model}</span>
                    <span>{fmtDate(entry.result.generated_at)} UTC</span>
                    <span>{entry.result.context_summary.closed_trades_analyzed} closed trades analysed</span>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground/90">{entry.result.analysis}</div>
                  <div className="rounded-md border border-border/70 bg-background/40 px-3.5 py-3">
                    <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Data basis for this answer</div>
                    <dl className="grid gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
                      {Object.entries(entry.result.context_summary).map(([key, value]) => (
                        <div key={key} className="flex gap-2">
                          <dt className="shrink-0 text-muted-foreground">{key.replaceAll("_", " ")}:</dt>
                          <dd className="min-w-0 break-words text-foreground">{formatSummaryValue(value)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{entry.result.disclaimer}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <AnalystScopeCard />
        </section>
      )}
    </div>
  );
}

function AnalystScopeCard() {
  return (
    <Card className="self-start">
      <CardHeader>
        <CardTitle>What the analyst receives</CardTitle>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Computed server-side with your user session and Row Level Security. Nothing is shared with other users.</p>
      </CardHeader>
      <CardContent className="space-y-3 text-xs leading-relaxed">
        <ul className="space-y-2.5 text-muted-foreground">
          <li><span className="font-medium text-foreground">Live trade summary:</span> up to 5,000 recent deal rows for the selected account, grouped into closed trades and split by current magic mapping. Unassigned trades stay separate.</li>
          <li><span className="font-medium text-foreground">Account drawdown:</span> peak-to-trough summary and largest episodes from up to 5,000 recent equity snapshots.</li>
          <li><span className="font-medium text-foreground">Open positions:</span> current ticket, symbol, side, volume, floating P/L and magic number.</li>
          <li><span className="font-medium text-foreground">Research context:</span> strategy versions, magic mappings, the latest imported backtests, alert rules and recent alerts.</li>
        </ul>
        <div className="rounded-md border border-border/70 bg-background/40 p-3 text-[11px] text-muted-foreground">
          <div className="mb-1 font-medium text-foreground">Guardrails</div>
          The system prompt instructs the model to use only the supplied data, label missing evidence, never attribute unassigned trades, never mix backtest and live results, and never propose trade execution. Output is research commentary, not financial advice.
        </div>
      </CardContent>
    </Card>
  );
}
