import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  steps,
  className,
  compact = false,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  steps?: string[];
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-surface/50 text-center",
        compact ? "px-5 py-8" : "px-6 py-14",
        className,
      )}
    >
      {Icon ? (
        <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-2 text-muted-foreground">
          <Icon className="h-4.5 w-4.5" />
        </div>
      ) : null}
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      {description ? <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{description}</p> : null}
      {steps && steps.length > 0 ? (
        <ol className="mx-auto mt-5 max-w-lg space-y-1.5 text-left text-xs leading-relaxed text-muted-foreground">
          {steps.map((step, index) => (
            <li key={step} className="flex gap-2.5">
              <span className="tabular flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border border-border bg-surface-2 text-[10px] text-foreground">
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {action ? <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}
