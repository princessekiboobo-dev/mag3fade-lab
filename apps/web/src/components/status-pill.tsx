import type { ConnectionState } from "@mag3lab/shared-types";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const toneByState: Record<ConnectionState, "positive" | "warning" | "negative" | "muted"> = {
  connected: "positive",
  delayed: "warning",
  offline: "negative",
  synchronising: "muted",
};

const dotByState: Record<ConnectionState, string> = {
  connected: "bg-positive",
  delayed: "bg-warning",
  offline: "bg-negative",
  synchronising: "bg-muted-foreground",
};

export function StatusPill({
  state,
  label,
  className,
  animate = true,
}: {
  state: ConnectionState;
  label: string;
  className?: string;
  animate?: boolean;
}) {
  return (
    <Badge variant={toneByState[state]} className={cn("gap-1.5 px-2.5 py-1 text-[11px]", className)}>
      <span
        className={cn(
          "inline-block h-1.5 w-1.5 rounded-full",
          dotByState[state],
          animate && state === "connected" ? "animate-pulse-dot" : "",
        )}
      />
      {label}
    </Badge>
  );
}
