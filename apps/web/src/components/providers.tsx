"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import type {
  Account,
  Alert,
  AlertRule,
  Collector,
  Profile,
  RealtimeSnapshotPayload,
  Strategy,
  StrategyAssignment,
  StrategyVersion,
} from "@mag3lab/shared-types";
import { createClient } from "@/lib/supabase/client";
import { buildClosedTrades, trailingLossStreak, type DealInput } from "@/lib/analytics";
import { findAccountCollector } from "@/lib/connection";
import { num, numOrNull } from "@/lib/utils";

const SELECTED_ACCOUNT_KEY = "mag3lab.selectedAccountId";
const ALERT_POLL_MS = 15_000;

type RealtimeStatus = "connecting" | "subscribed" | "error";

interface AppContextValue {
  ready: boolean;
  user: User | null;
  profile: Profile | null;
  accounts: Account[];
  collectors: Collector[];
  strategies: Strategy[];
  versions: StrategyVersion[];
  assignments: StrategyAssignment[];
  alertRules: AlertRule[];
  alerts: Alert[];
  unreadCount: number;
  selectedAccountId: string | null;
  selectedAccount: Account | null;
  selectAccount: (id: string | null) => void;
  revision: number;
  lastEventAt: number | null;
  lastSnapshot: RealtimeSnapshotPayload | null;
  realtimeStatus: RealtimeStatus;
  nowMs: number;
  metaLoading: boolean;
  metaError: string | null;
  refreshMeta: () => Promise<void>;
  refreshAlerts: () => Promise<void>;
  markAlertRead: (id: string) => Promise<void>;
  resolveAlert: (id: string) => Promise<void>;
  markAllAlertsRead: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AppContext = React.createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = React.useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside <AppProvider>");
  return ctx;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const supabase = React.useMemo(() => createClient(), []);

  const [ready, setReady] = React.useState(false);
  const [user, setUser] = React.useState<User | null>(null);
  const [profile, setProfile] = React.useState<Profile | null>(null);
  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [collectors, setCollectors] = React.useState<Collector[]>([]);
  const [strategies, setStrategies] = React.useState<Strategy[]>([]);
  const [versions, setVersions] = React.useState<StrategyVersion[]>([]);
  const [assignments, setAssignments] = React.useState<StrategyAssignment[]>([]);
  const [alertRules, setAlertRules] = React.useState<AlertRule[]>([]);
  const [alerts, setAlerts] = React.useState<Alert[]>([]);
  const [selectedAccountId, setSelectedAccountId] = React.useState<string | null>(null);
  const [revision, setRevision] = React.useState(0);
  const [lastEventAt, setLastEventAt] = React.useState<number | null>(null);
  const [lastSnapshot, setLastSnapshot] = React.useState<RealtimeSnapshotPayload | null>(null);
  const [realtimeStatus, setRealtimeStatus] = React.useState<RealtimeStatus>("connecting");
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [metaLoading, setMetaLoading] = React.useState(true);
  const [metaError, setMetaError] = React.useState<string | null>(null);
  const evaluatingRef = React.useRef(false);

  // -------------------------------------------------------------------------
  // Session
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data }) => {
      if (!active) return;
      setUser(data.user ?? null);
      setReady(true);
      if (!data.user) router.replace("/login");
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      if (!session?.user) router.replace("/login");
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [router, supabase]);

  React.useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // -------------------------------------------------------------------------
  // Metadata
  // -------------------------------------------------------------------------
  const refreshAlerts = React.useCallback(async () => {
    const { data, error } = await supabase
      .from("alerts")
      .select("*")
      .order("triggered_at", { ascending: false })
      .limit(60);
    if (!error) setAlerts((data ?? []) as Alert[]);
  }, [supabase]);

  const refreshMeta = React.useCallback(async () => {
    if (!user?.id) return;
    const [p, a, c, s, v, asg, r, al] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
      supabase.from("accounts").select("*").order("created_at", { ascending: true }),
      supabase.from("collectors").select("*").order("paired_at", { ascending: false }),
      supabase.from("strategies").select("*").order("name", { ascending: true }),
      supabase.from("strategy_versions").select("*").order("created_at", { ascending: true }),
      supabase.from("strategy_assignments").select("*").order("priority", { ascending: false }),
      supabase.from("alert_rules").select("*").order("rule_type", { ascending: true }),
      supabase.from("alerts").select("*").order("triggered_at", { ascending: false }).limit(60),
    ]);
    const firstError = [p, a, c, s, v, asg, r, al].find((res) => res.error)?.error;
    setMetaError(firstError ? firstError.message : null);
    setProfile((p.data as Profile | null) ?? null);
    setAccounts((a.data ?? []) as Account[]);
    setCollectors((c.data ?? []) as Collector[]);
    setStrategies((s.data ?? []) as Strategy[]);
    setVersions((v.data ?? []) as StrategyVersion[]);
    setAssignments((asg.data ?? []) as StrategyAssignment[]);
    setAlertRules((r.data ?? []) as AlertRule[]);
    setAlerts((al.data ?? []) as Alert[]);
    setMetaLoading(false);
  }, [supabase, user?.id]);

  React.useEffect(() => {
    if (ready && user?.id) void refreshMeta();
  }, [ready, user?.id, refreshMeta]);

  // Keep a valid account selected and persist the choice.
  React.useEffect(() => {
    if (accounts.length === 0) return;
    setSelectedAccountId((prev) => {
      if (prev && accounts.some((a) => a.id === prev)) return prev;
      let stored: string | null = null;
      try {
        stored = window.localStorage.getItem(SELECTED_ACCOUNT_KEY);
      } catch {
        stored = null;
      }
      if (stored && accounts.some((a) => a.id === stored)) return stored;
      return accounts.find((a) => a.is_active)?.id ?? accounts[0]!.id;
    });
  }, [accounts]);

  const selectAccount = React.useCallback((id: string | null) => {
    setSelectedAccountId(id);
    try {
      if (id) window.localStorage.setItem(SELECTED_ACCOUNT_KEY, id);
      else window.localStorage.removeItem(SELECTED_ACCOUNT_KEY);
    } catch {
      // localStorage may be unavailable; selection still works in memory.
    }
  }, []);

  const selectedAccount = React.useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  );

  // -------------------------------------------------------------------------
  // Realtime broadcast subscription (private, account-scoped)
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    if (!user || !selectedAccountId) {
      setRealtimeStatus("connecting");
      return;
    }
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const bump = (event: string, message?: unknown) => {
      if (cancelled) return;
      setLastEventAt(Date.now());
      setRevision((r) => r + 1);
      const payload =
        message && typeof message === "object" && "payload" in message
          ? (message as { payload?: unknown }).payload
          : undefined;
      if (event === "snapshot" && payload) {
        const snapshotPayload = payload as Partial<RealtimeSnapshotPayload>;
        if (snapshotPayload.account_id === selectedAccountId) {
          setLastSnapshot(snapshotPayload as RealtimeSnapshotPayload);
        }
      }
      if (event === "collector" || event === "collector_event") void refreshMeta();
      if (event === "alert") void refreshAlerts();
    };

    void (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          await supabase.realtime.setAuth(session.access_token);
        }
      } catch {
        // The client library still attempts auth; polling remains active.
      }
      if (cancelled) return;

      channel = supabase.channel(`account:${selectedAccountId}`, { config: { private: true } });
      channel
        .on("broadcast", { event: "snapshot" }, (msg) => bump("snapshot", msg))
        .on("broadcast", { event: "positions" }, (msg) => bump("positions", msg))
        .on("broadcast", { event: "deal" }, (msg) => bump("deal", msg))
        .on("broadcast", { event: "collector" }, (msg) => bump("collector", msg))
        .on("broadcast", { event: "collector_event" }, (msg) => bump("collector_event", msg))
        .on("broadcast", { event: "alert" }, (msg) => bump("alert", msg))
        .subscribe((status) => {
          if (cancelled) return;
          if (status === "SUBSCRIBED") {
            setRealtimeStatus("subscribed");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setRealtimeStatus("error");
          } else {
            setRealtimeStatus("connecting");
          }
        });
    })();

    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [refreshAlerts, refreshMeta, selectedAccountId, supabase, user]);

  // -------------------------------------------------------------------------
  // Polling fallback (also runs while realtime is connected)
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    if (!user || !selectedAccountId) return;
    const timer = window.setInterval(() => {
      setRevision((r) => r + 1);
      void refreshAlerts();
    }, ALERT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshAlerts, selectedAccountId, user]);

  // -------------------------------------------------------------------------
  // In-app alert evaluation for thresholds that depend on equity/trade state.
  // Server-side alerts handle new/closed trades and collector critical events.
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    if (!user?.id || accounts.length === 0 || metaLoading) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        if (evaluatingRef.current) return;
        evaluatingRef.current = true;
        try {
          const now = new Date();
          const nowIso = now.toISOString();
          let changed = false;
          const rule = (type: string) => alertRules.find((r) => r.rule_type === type);
          const enabled = (type: string, fallback: boolean) => rule(type)?.enabled ?? fallback;
          const threshold = (type: string, fallback: number) => {
            const value = numOrNull(rule(type)?.threshold);
            return value === null ? fallback : value;
          };
          const managedKeys = ["drawdown_threshold", "consecutive_losses", "collector_offline", "stale_data"];
          const defaults = {
            drawdown: threshold("drawdown_pct", 5),
            losses: threshold("consecutive_losses", 5),
            offline: threshold("collector_offline_seconds", 60),
            stale: threshold("stale_data_seconds", 30),
          };

          for (const account of accounts) {
            const [latestRes, peakRes, openAlertsRes, dealsRes, openPosRes] = await Promise.all([
              supabase
                .from("account_snapshots")
                .select("equity,captured_at")
                .eq("account_id", account.id)
                .order("captured_at", { ascending: false })
                .limit(1)
                .maybeSingle(),
              supabase
                .from("account_snapshots")
                .select("equity")
                .eq("account_id", account.id)
                .order("equity", { ascending: false })
                .limit(1)
                .maybeSingle(),
              supabase
                .from("alerts")
                .select("id,dedupe_key")
                .eq("account_id", account.id)
                .is("resolved_at", null)
                .in("dedupe_key", managedKeys),
              supabase
                .from("deals")
                .select("account_id,ticket,position_id,symbol,deal_type,entry_type,volume,profit,commission,swap,fee,magic,comment,executed_at")
                .eq("account_id", account.id)
                .order("executed_at", { ascending: false })
                .limit(500),
              supabase.from("positions").select("ticket").eq("account_id", account.id).eq("is_open", true),
            ]);

            const latest = latestRes.data as { equity: number | string; captured_at: string } | null;
            const peak = peakRes.data as { equity: number | string } | null;
            const openAlerts = (openAlertsRes.data ?? []) as Array<{ id: string; dedupe_key: string }>;
            const openMap = new Map(openAlerts.map((a) => [a.dedupe_key, a.id]));

            type Desired = {
              dedupe_key: string;
              alert_type: string;
              severity: "info" | "warning" | "error" | "critical";
              title: string;
              message: string;
              data: Record<string, unknown>;
            };
            const desired: Desired[] = [];

            const snapshotAge = latest ? (now.getTime() - Date.parse(latest.captured_at)) / 1000 : null;

            if (enabled("drawdown_pct", true) && latest && peak) {
              const currentEq = num(latest.equity);
              const peakEq = num(peak.equity);
              const ddPct = peakEq > 0 ? (Math.max(0, peakEq - currentEq) / peakEq) * 100 : 0;
              if (ddPct >= defaults.drawdown && defaults.drawdown > 0) {
                desired.push({
                  dedupe_key: "drawdown_threshold",
                  alert_type: "drawdown_threshold",
                  severity: ddPct >= defaults.drawdown * 2 ? "critical" : "warning",
                  title: `Drawdown reached ${ddPct.toFixed(2)}%`,
                  message: `Current equity is ${ddPct.toFixed(2)}% below the peak equity (${peakEq.toFixed(2)}). Configured threshold: ${defaults.drawdown}%.`,
                  data: { drawdown_pct: ddPct, peak_equity: peakEq, current_equity: currentEq, threshold: defaults.drawdown },
                });
              }
            }

            if (enabled("consecutive_losses", true) && defaults.losses >= 1) {
              const openTickets = new Set(
                ((openPosRes.data ?? []) as Array<{ ticket: number | string }>).map((p) => Math.trunc(num(p.ticket))),
              );
              const trades = buildClosedTrades((dealsRes.data ?? []) as unknown as DealInput[], openTickets);
              const streak = trailingLossStreak(trades);
              if (streak >= defaults.losses) {
                desired.push({
                  dedupe_key: "consecutive_losses",
                  alert_type: "consecutive_losses",
                  severity: streak >= defaults.losses * 2 ? "error" : "warning",
                  title: `${streak} consecutive losing trades`,
                  message: `The last ${streak} closed trades all have negative net P/L. Configured threshold: ${defaults.losses}.`,
                  data: { streak, threshold: defaults.losses },
                });
              }
            }

            const collector = findAccountCollector(account, collectors);
            const pairedCollector = collectors.find((c) => c.id === account.collector_id && !c.revoked_at) ?? collector;
            if (enabled("collector_offline_seconds", true) && defaults.offline > 0) {
              if (account.collector_id && !pairedCollector) {
                desired.push({
                  dedupe_key: "collector_offline",
                  alert_type: "collector_offline",
                  severity: "error",
                  title: "Collector is not connected",
                  message: "The collector paired with this account has been revoked or removed. Re-pair a collector in Connections & Settings.",
                  data: { threshold: defaults.offline, reason: "no_active_collector" },
                });
              } else if (pairedCollector) {
                const heartbeatAge = pairedCollector.last_seen_at
                  ? (now.getTime() - Date.parse(pairedCollector.last_seen_at)) / 1000
                  : (now.getTime() - Date.parse(pairedCollector.paired_at)) / 1000;
                if (heartbeatAge > defaults.offline) {
                  desired.push({
                    dedupe_key: "collector_offline",
                    alert_type: "collector_offline",
                    severity: "error",
                    title: "Collector heartbeat is stale",
                    message: `No heartbeat from "${pairedCollector.name}" for ${Math.round(heartbeatAge)} seconds. Configured threshold: ${defaults.offline}s.`,
                    data: { heartbeat_age_seconds: heartbeatAge, threshold: defaults.offline, collector_id: pairedCollector.id },
                  });
                }
              }
            }

            if (enabled("stale_data_seconds", true) && defaults.stale > 0 && snapshotAge !== null && snapshotAge > defaults.stale) {
              desired.push({
                dedupe_key: "stale_data",
                alert_type: "stale_data",
                severity: "warning",
                title: "Account data is stale",
                message: `The latest account snapshot is ${Math.round(snapshotAge)} seconds old. Configured threshold: ${defaults.stale}s.`,
                data: { snapshot_age_seconds: snapshotAge, threshold: defaults.stale },
              });
            }

            const desiredKeys = new Set(desired.map((d) => d.dedupe_key));

            // Resolve managed alerts whose condition has cleared.
            const toResolve = openAlerts.filter((a) => !desiredKeys.has(a.dedupe_key));
            if (toResolve.length > 0) {
              const { error } = await supabase
                .from("alerts")
                .update({ status: "resolved", resolved_at: nowIso })
                .in("id", toResolve.map((a) => a.id));
              if (!error) changed = true;
            }

            // Create alerts that are not already open.
            const toCreate = desired.filter((d) => !openMap.has(d.dedupe_key));
            if (toCreate.length > 0) {
              const { error } = await supabase.from("alerts").insert(
                toCreate.map((d) => ({
                  owner_id: user.id,
                  account_id: account.id,
                  collector_id: pairedCollector?.id ?? null,
                  alert_type: d.alert_type,
                  severity: d.severity,
                  title: d.title,
                  message: d.message,
                  data: d.data,
                  status: "unread",
                  dedupe_key: d.dedupe_key,
                  triggered_at: nowIso,
                })),
              );
              if (!error) changed = true;
            }
          }

          if (changed && !cancelled) await refreshAlerts();
        } catch (error) {
          console.error("alert evaluation failed", error);
        } finally {
          evaluatingRef.current = false;
        }
      })();
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accounts, alertRules, collectors, metaLoading, refreshAlerts, revision, supabase, user?.id]);

  // -------------------------------------------------------------------------
  // Alert actions
  // -------------------------------------------------------------------------
  const markAlertRead = React.useCallback(
    async (id: string) => {
      const nowIso = new Date().toISOString();
      setAlerts((prev) => prev.map((a) => (a.id === id && a.status === "unread" ? { ...a, status: "read", read_at: nowIso } : a)));
      await supabase.from("alerts").update({ status: "read", read_at: nowIso }).eq("id", id).eq("status", "unread");
    },
    [supabase],
  );

  const resolveAlert = React.useCallback(
    async (id: string) => {
      const nowIso = new Date().toISOString();
      setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, status: "resolved", resolved_at: nowIso } : a)));
      await supabase.from("alerts").update({ status: "resolved", resolved_at: nowIso }).eq("id", id).neq("status", "resolved");
    },
    [supabase],
  );

  const markAllAlertsRead = React.useCallback(async () => {
    const unread = alerts.filter((a) => a.status === "unread").map((a) => a.id);
    if (unread.length === 0) return;
    const nowIso = new Date().toISOString();
    setAlerts((prev) => prev.map((a) => (a.status === "unread" ? { ...a, status: "read", read_at: nowIso } : a)));
    await supabase.from("alerts").update({ status: "read", read_at: nowIso }).in("id", unread).eq("status", "unread");
  }, [alerts, supabase]);

  const signOut = React.useCallback(async () => {
    await supabase.auth.signOut();
    router.replace("/login");
  }, [router, supabase]);

  const unreadCount = React.useMemo(() => alerts.filter((a) => a.status === "unread").length, [alerts]);

  const value = React.useMemo<AppContextValue>(
    () => ({
      ready,
      user,
      profile,
      accounts,
      collectors,
      strategies,
      versions,
      assignments,
      alertRules,
      alerts,
      unreadCount,
      selectedAccountId,
      selectedAccount,
      selectAccount,
      revision,
      lastEventAt,
      lastSnapshot,
      realtimeStatus,
      nowMs,
      metaLoading,
      metaError,
      refreshMeta,
      refreshAlerts,
      markAlertRead,
      resolveAlert,
      markAllAlertsRead,
      signOut,
    }),
    [
      accounts,
      alertRules,
      alerts,
      assignments,
      collectors,
      lastEventAt,
      lastSnapshot,
      markAlertRead,
      markAllAlertsRead,
      metaError,
      metaLoading,
      nowMs,
      profile,
      ready,
      realtimeStatus,
      refreshAlerts,
      refreshMeta,
      resolveAlert,
      revision,
      selectAccount,
      selectedAccount,
      selectedAccountId,
      signOut,
      strategies,
      unreadCount,
      user,
      versions,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
