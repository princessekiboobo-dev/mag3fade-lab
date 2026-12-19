import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

export function Kpi({
  label,
  value,
  sub,
  tone = "neutral",
  icon: Icon,
  loading = false,
  className,
  valueClassName,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "neutral" | "positive" | "negative" | "warning";
  icon?: LucideIcon;
  loading?: boolean;
  className?: string;
  valueClassName?: string;
}) {
  const toneClass =
    tone === "positive"
      ? "text-positive"
      : tone === "negative"
        ? "text-negative"
        : tone === "warning"
          ? "text-warning"
          : "text-foreground";

  return (
    <div className={cn("panel px-4 py-3.5 sm:px-5", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{label}</span>
        {Icon ? <Icon className="h-3.5 w-3.5 text-muted-foreground/70" /> : null}
      </div>
      {loading ? (
        <Skeleton className="mt-2.5 h-7 w-28" />
      ) : (
        <div className={cn("tabular mt-1.5 text-[22px] font-semibold leading-tight tracking-tight sm:text-2xl", toneClass, valueClassName)}>
          {value}
        </div>
      )}
      {sub ? <div className="mt-1.5 text-xs leading-5 text-muted-foreground">{sub}</div> : null}
    </div>
  );
}
