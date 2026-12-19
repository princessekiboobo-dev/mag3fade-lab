"use client";

import * as React from "react";
import { Bell, CheckCheck, ShieldAlert } from "lucide-react";
import { useApp } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn, fmtDate, timeAgo } from "@/lib/utils";

const severityDot: Record<string, string> = {
  info: "bg-muted-foreground",
  warning: "bg-warning",
  error: "bg-negative",
  critical: "bg-negative",
};

export function AlertBell() {
  const { alerts, unreadCount, nowMs, markAlertRead, resolveAlert, markAllAlertsRead } = useApp();
  const [open, setOpen] = React.useState(false);
  const panelRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        aria-label={`Alerts${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="focus-ring relative inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 ? (
          <span className="tabular absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-negative px-1 text-[10px] font-semibold leading-none text-[#180606]">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute right-0 top-11 z-50 w-[min(92vw,390px)] overflow-hidden rounded-lg border border-border bg-surface shadow-popover animate-fade-in">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">Alerts</span>
              {unreadCount > 0 ? <Badge variant="negative">{unreadCount} unread</Badge> : null}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void markAllAlertsRead()}
              disabled={unreadCount === 0}
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Mark all read
            </Button>
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            {alerts.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-10 text-center">
                <ShieldAlert className="mb-3 h-5 w-5 text-muted-foreground" />
                <p className="text-sm text-foreground">No alerts yet</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Threshold, collector and trade alerts appear here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-border/70">
                {alerts.map((alert) => {
                  const resolved = alert.status === "resolved" || !!alert.resolved_at;
                  return (
                    <li key={alert.id} className={cn("px-4 py-3", alert.status === "unread" ? "bg-white/[0.02]" : "")}>
                      <div className="flex items-start gap-3">
                        <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", severityDot[alert.severity] ?? "bg-muted-foreground", resolved && "opacity-40")} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <p className={cn("text-[13px] font-medium leading-5", resolved ? "text-muted-foreground" : "text-foreground")}>
                              {alert.title}
                            </p>
                            {resolved ? <Badge variant="muted" className="shrink-0">Resolved</Badge> : null}
                          </div>
                          {alert.message ? (
                            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{alert.message}</p>
                          ) : null}
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                            <span title={fmtDate(alert.triggered_at)}>{timeAgo(alert.triggered_at, nowMs)}</span>
                            {alert.status === "unread" ? (
                              <button
                                type="button"
                                className="text-foreground underline-offset-4 hover:underline"
                                onClick={() => void markAlertRead(alert.id)}
                              >
                                Mark read
                              </button>
                            ) : null}
                            {!resolved ? (
                              <button
                                type="button"
                                className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                                onClick={() => void resolveAlert(alert.id)}
                              >
                                Resolve
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
