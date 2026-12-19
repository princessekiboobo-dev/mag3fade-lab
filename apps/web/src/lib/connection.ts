import type { Account, Collector, ConnectionState } from "@mag3lab/shared-types";

export interface ConnectionView {
  state: ConnectionState;
  label: string;
  detail: string;
  stale: boolean;
  heartbeatAgeSeconds: number | null;
  snapshotAgeSeconds: number | null;
  collector: Collector | null;
}

export function findAccountCollector(account: Account | null | undefined, collectors: Collector[]): Collector | null {
  if (!account) return null;
  const active = collectors.filter((c) => !c.revoked_at);
  if (account.collector_id) {
    const direct = active.find((c) => c.id === account.collector_id);
    if (direct) return direct;
  }
  return null;
}

/**
 * Derive a truthful connection state from collector heartbeat age and the
 * latest snapshot timestamp. Old data is never labelled as connected.
 */
export function computeConnectionState(input: {
  collector: Collector | null;
  lastSnapshotAt: string | null | undefined;
  nowMs?: number;
}): ConnectionView {
  const now = input.nowMs ?? Date.now();
  const collector = input.collector;
  const lastSnapshotAt = input.lastSnapshotAt ?? null;
  const heartbeatAgeSeconds =
    collector?.last_seen_at && Number.isFinite(Date.parse(collector.last_seen_at))
      ? Math.max(0, (now - Date.parse(collector.last_seen_at)) / 1000)
      : null;
  const snapshotAgeSeconds =
    lastSnapshotAt && Number.isFinite(Date.parse(lastSnapshotAt))
      ? Math.max(0, (now - Date.parse(lastSnapshotAt)) / 1000)
      : null;

  if (!collector) {
    return {
      state: "offline",
      label: "Not connected",
      detail: "No active collector is paired with this account.",
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector: null,
    };
  }

  if (collector.status === "syncing" && heartbeatAgeSeconds !== null && heartbeatAgeSeconds <= 30) {
    return {
      state: "synchronising",
      label: "Synchronising",
      detail: "Collector is connected and synchronising history.",
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (heartbeatAgeSeconds === null) {
    const pairedAge = (now - Date.parse(collector.paired_at)) / 1000;
    if (pairedAge <= 90) {
      return {
        state: "synchronising",
        label: "Awaiting first data",
        detail: "Collector is paired. Waiting for its first heartbeat and snapshot.",
        stale: true,
        heartbeatAgeSeconds,
        snapshotAgeSeconds,
        collector,
      };
    }
    return {
      state: "offline",
      label: "Offline",
      detail: "This collector has never sent a heartbeat.",
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (heartbeatAgeSeconds > 60) {
    return {
      state: "offline",
      label: "Offline",
      detail: `Last heartbeat was ${Math.round(heartbeatAgeSeconds)} seconds ago.`,
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (collector.status === "error") {
    return {
      state: "offline",
      label: "MT5 disconnected",
      detail: collector.last_error || "The collector is running but the MT5 terminal is not connected.",
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (heartbeatAgeSeconds > 25) {
    return {
      state: "delayed",
      label: "Delayed",
      detail: `Heartbeat is ${Math.round(heartbeatAgeSeconds)} seconds old.`,
      stale: snapshotAgeSeconds === null || snapshotAgeSeconds > 15,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (snapshotAgeSeconds === null) {
    return {
      state: "synchronising",
      label: "Awaiting first snapshot",
      detail: "Heartbeat is live. Waiting for the first account snapshot.",
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  if (snapshotAgeSeconds > 20) {
    return {
      state: "delayed",
      label: "Delayed",
      detail: `Latest account snapshot is ${Math.round(snapshotAgeSeconds)} seconds old.`,
      stale: true,
      heartbeatAgeSeconds,
      snapshotAgeSeconds,
      collector,
    };
  }

  return {
    state: "connected",
    label: "Connected",
    detail: "Collector heartbeat and account snapshot are current.",
    stale: false,
    heartbeatAgeSeconds,
    snapshotAgeSeconds,
    collector,
  };
}

export const connectionTone: Record<ConnectionState, "positive" | "warning" | "negative" | "muted"> = {
  connected: "positive",
  delayed: "warning",
  offline: "negative",
  synchronising: "muted",
};
