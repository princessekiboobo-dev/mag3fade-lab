"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Activity, BarChart3, Check, Loader2, LockKeyhole, ShieldCheck, TrendingDown } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn, errorMessage } from "@/lib/utils";

export default function LoginPage() {
  const router = useRouter();
  const supabase = React.useMemo(() => createClient(), []);
  const [needsBootstrap, setNeedsBootstrap] = React.useState(false);
  const [checking, setChecking] = React.useState(true);
  const [mode, setMode] = React.useState<"signin" | "setup">("signin");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void fetch("/api/auth/bootstrap", { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as { needsBootstrap?: boolean }) : null))
      .then((data) => {
        if (!active) return;
        if (data?.needsBootstrap) {
          setNeedsBootstrap(true);
          setMode("setup");
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (mode === "setup") {
      if (password.length < 10) {
        setError("Use at least 10 characters for the owner password.");
        return;
      }
      if (password !== confirm) {
        setError("The passwords do not match.");
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === "setup") {
        const res = await fetch("/api/auth/bootstrap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setError(body.error ?? "Could not create the owner account.");
          return;
        }
        setNeedsBootstrap(false);
      }

      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) {
        setError(signInError.message);
        return;
      }
      router.replace("/overview");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[1.05fr_0.95fr]">
      {/* Product panel */}
      <section className="hairline-grid relative hidden flex-col justify-between border-r border-border p-10 lg:flex xl:p-14">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-md border border-white/10 bg-primary text-xs font-bold text-primary-foreground">
            M3
          </span>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-[0.18em]">MAG3LAB</div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Quantitative Trading Intelligence</div>
          </div>
        </div>

        <div className="max-w-xl">
          <div className="mb-5 inline-flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-positive" />
            Private research terminal
          </div>
          <h1 className="text-4xl font-semibold leading-[1.1] tracking-tight text-foreground xl:text-5xl">
            Understand every trade.
            <br />
            Protect the account.
          </h1>
          <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-muted-foreground">
            Mag3Lab turns live MetaTrader 5 account data and backtests into a clear view of strategy performance, drawdown behaviour and version quality. One owner. One private workspace.
          </p>

          <div className="mt-9 grid gap-3 sm:grid-cols-2">
            {[
              { icon: Activity, title: "Live MT5 monitoring", text: "Account, positions and deals from your Windows collector." },
              { icon: TrendingDown, title: "Drawdown intelligence", text: "Peak-to-trough equity analysis with trade attribution." },
              { icon: BarChart3, title: "Strategy research", text: "Per-strategy statistics and EA version comparison." },
              { icon: ShieldCheck, title: "Read-only by design", text: "No order placement, modification or execution." },
            ].map((item) => (
              <div key={item.title} className="rounded-lg border border-border bg-surface/80 p-4">
                <item.icon className="mb-2.5 h-4 w-4 text-foreground" />
                <div className="text-[13px] font-medium text-foreground">{item.title}</div>
                <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.text}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <LockKeyhole className="h-3.5 w-3.5" />
          Broker passwords never enter Mag3Lab. The collector only reads an already logged-in standard MT5 terminal.
        </div>
      </section>

      {/* Auth panel */}
      <section className="flex items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-primary text-[11px] font-bold text-primary-foreground">
              M3
            </span>
            <div className="text-sm font-semibold tracking-[0.18em]">MAG3LAB</div>
          </div>

          <div className="mb-6">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
              {mode === "setup" ? "First-time owner setup" : "Owner access"}
            </div>
            <h2 className="text-2xl font-semibold tracking-tight">
              {mode === "setup" ? "Create the owner account" : "Sign in to Mag3Lab"}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {mode === "setup"
                ? "This form is available only while the database has no users. It creates the single owner account and signs you in."
                : "Use the private owner account for this workspace. All trading data is protected by row-level security."}
            </p>
          </div>

          {needsBootstrap && mode === "setup" ? (
            <div className="mb-5 flex items-start gap-2.5 rounded-md border border-positive/25 bg-positive/10 px-3.5 py-3 text-xs leading-relaxed text-positive">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              No owner account exists yet. Create it now with your email and a password of at least 10 characters.
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="owner@example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete={mode === "setup" ? "new-password" : "current-password"}
                required
                minLength={mode === "setup" ? 10 : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="••••••••••••"
              />
            </div>
            {mode === "setup" ? (
              <div className="space-y-1.5">
                <Label htmlFor="confirm">Confirm password</Label>
                <Input
                  id="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  placeholder="••••••••••••"
                />
              </div>
            ) : null}

            {error ? (
              <div role="alert" className="rounded-md border border-negative/30 bg-negative/10 px-3.5 py-2.5 text-xs leading-relaxed text-negative">
                {error}
              </div>
            ) : null}

            <Button type="submit" className="w-full" disabled={busy || checking}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {busy ? "Please wait…" : mode === "setup" ? "Create owner account & sign in" : "Sign in"}
            </Button>
          </form>

          {needsBootstrap && !checking ? (
            <button
              type="button"
              className="mt-5 w-full text-center text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              onClick={() => {
                setMode((m) => (m === "setup" ? "signin" : "setup"));
                setError(null);
              }}
            >
              {mode === "setup" ? "I already have an owner account — sign in" : "Show first-time owner setup"}
            </button>
          ) : (
            <p className={cn("mt-5 text-center text-[11px] leading-relaxed text-muted-foreground")}>
              Public self-registration is not offered by Mag3Lab. Owner accounts are created only through the first-run setup.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
