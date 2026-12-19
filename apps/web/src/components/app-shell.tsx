"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  ChevronRight,
  FlaskConical,
  GitCompareArrows,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  PlugZap,
  ShieldCheck,
  Target,
  TrendingDown,
  X,
} from "lucide-react";
import { useApp } from "@/components/providers";
import { AlertBell } from "@/components/alert-bell";
import { StatusPill } from "@/components/status-pill";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { computeConnectionState, findAccountCollector } from "@/lib/connection";
import { cn, timeAgo } from "@/lib/utils";

const NAV_SECTIONS: Array<{
  label: string;
  items: Array<{ href: string; label: string; icon: React.ComponentType<{ className?: string }> }>;
}> = [
  {
    label: "Workspace",
    items: [
      { href: "/overview", label: "Overview", icon: LayoutDashboard },
      { href: "/live", label: "Live Monitor", icon: Activity },
      { href: "/strategies", label: "Strategy Intelligence", icon: Target },
      { href: "/drawdown", label: "Drawdown Intelligence", icon: TrendingDown },
    ],
  },
  {
    label: "Research",
    items: [
      { href: "/backtests", label: "Backtest Laboratory", icon: FlaskConical },
      { href: "/versions", label: "Version Comparison", icon: GitCompareArrows },
      { href: "/analyst", label: "AI Research Analyst", icon: Bot },
    ],
  },
  {
    label: "System",
    items: [{ href: "/settings", label: "Connections & Settings", icon: PlugZap }],
  },
];

function Brand() {
  return (
    <Link href="/overview" className="focus-ring flex items-center gap-3 rounded-md">
      <span className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-primary text-[11px] font-bold tracking-tight text-primary-foreground">
        M3
      </span>
      <span className="leading-tight">
        <span className="block text-[13px] font-semibold tracking-[0.18em] text-foreground">MAG3LAB</span>
        <span className="block text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Research Terminal</span>
      </span>
    </Link>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { profile, user, signOut } = useApp();
  const email = profile?.email ?? user?.email ?? "";
  const displayName = profile?.display_name || email.split("@")[0] || "Owner";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-16 items-center justify-between border-b border-border px-5">
        <Brand />
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label} className="mb-5">
            <div className="mb-1.5 px-3 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground/70">
              {section.label}
            </div>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      className={cn(
                        "focus-ring group relative flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors",
                        active
                          ? "bg-surface-2 font-medium text-foreground"
                          : "text-muted-foreground hover:bg-surface hover:text-foreground",
                      )}
                    >
                      {active ? (
                        <span className="absolute inset-y-1.5 left-0 w-[2px] rounded-full bg-positive" aria-hidden="true" />
                      ) : null}
                      <Icon className={cn("h-4 w-4 shrink-0", active ? "text-foreground" : "text-muted-foreground/80")} />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-border px-3 py-3">
        <div className="mb-3 flex items-start gap-2.5 rounded-md border border-border/70 bg-surface px-3 py-2.5">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" />
          <div className="text-[11px] leading-relaxed text-muted-foreground">
            <span className="block font-medium text-foreground">Read-only by design</span>
            Mag3Lab never places, modifies or closes trades.
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">{displayName}</div>
            <div className="truncate text-[11px] text-muted-foreground">{email}</div>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={() => void signOut()} aria-label="Sign out" title="Sign out">
            <LogOut className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    ready,
    user,
    accounts,
    collectors,
    selectedAccount,
    selectedAccountId,
    selectAccount,
    lastSnapshot,
    realtimeStatus,
    nowMs,
    metaLoading,
  } = useApp();
  const [sidebarOpen, setSidebarOpen] = React.useState(false);

  const collector = React.useMemo(
    () => findAccountCollector(selectedAccount, collectors),
    [collectors, selectedAccount],
  );
  const lastSnapshotAt =
    selectedAccount && lastSnapshot?.account_id === selectedAccount.id
      ? lastSnapshot.captured_at
      : selectedAccount?.last_snapshot_at ?? null;
  const connection = computeConnectionState({ collector, lastSnapshotAt, nowMs });

  if (!ready || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading terminal…
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-border bg-[#0c0c0e] lg:block">
        <SidebarContent />
      </aside>

      {/* Mobile sidebar */}
      {sidebarOpen ? (
        <div className="fixed inset-0 z-40 bg-black/70 lg:hidden" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
      ) : null}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-64 border-r border-border bg-[#0c0c0e] transition-transform duration-200 lg:hidden",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
          className="focus-ring absolute right-3 top-4 z-10 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-2 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
        <SidebarContent onNavigate={() => setSidebarOpen(false)} />
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur">
          <div className="flex h-14 items-center gap-2.5 px-3 sm:gap-3 sm:px-6 lg:px-8">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setSidebarOpen(true)}
              className="focus-ring flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground hover:bg-surface-2 hover:text-foreground lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            {accounts.length > 0 ? (
              <div className="min-w-0 w-[168px] shrink sm:w-[260px]">
                <Select
                  aria-label="Selected MT5 account"
                  value={selectedAccountId ?? ""}
                  onChange={(event) => selectAccount(event.target.value || null)}
                  className="h-8 border-border bg-surface pl-2.5 pr-8 font-mono text-xs"
                  disabled={metaLoading && accounts.length === 0}
                >
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.login} · {account.broker_server || "MT5"} · {account.currency}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <Link
                href="/settings"
                className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                No account connected
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            )}

            {selectedAccount ? (
              <StatusPill state={connection.state} label={connection.label} className="shrink-0" />
            ) : null}

            <div className="ml-auto flex items-center gap-2 sm:gap-3">
              {selectedAccount ? (
                <div className="hidden text-right text-[11px] leading-tight text-muted-foreground md:block" title={connection.detail}>
                  <div className="whitespace-nowrap">
                    Updated <span className="text-foreground">{timeAgo(lastSnapshotAt, nowMs)}</span>
                  </div>
                  <div className="whitespace-nowrap">
                    {realtimeStatus === "subscribed" ? "Realtime channel live" : "Polling fallback · 15s"}
                  </div>
                </div>
              ) : null}
              <AlertBell />
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">{children}</main>
      </div>
    </div>
  );
}
