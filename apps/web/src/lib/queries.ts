import type { SupabaseClient } from "@supabase/supabase-js";
import { num, numOrNull } from "@/lib/utils";

export interface CurvePoint {
  captured_at: string;
  balance: number;
  equity: number;
  profit: number;
}

/** Load a downsample-friendly equity curve. Falls back to an empty array. */
export async function fetchEquityCurve(
  supabase: SupabaseClient,
  accountId: string,
  from: string | null,
  to: string | null,
  buckets = 300,
): Promise<CurvePoint[]> {
  const { data, error } = await supabase.rpc("get_equity_curve", {
    p_account_id: accountId,
    p_from: from,
    p_to: to,
    p_buckets: buckets,
  });
  if (error) throw error;
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    captured_at: String(r.captured_at),
    balance: num(r.balance),
    equity: num(r.equity),
    profit: num(r.profit),
  }));
}

/**
 * Fetch deals for an account newest-first, paging through PostgREST's row cap.
 * Caps at maxRows to keep browser memory bounded. The caller should state the
 * loaded deal basis in the UI when the cap could be reached.
 */
export async function fetchAccountDeals(
  supabase: SupabaseClient,
  accountId: string,
  maxRows = 10_000,
): Promise<Array<Record<string, unknown>>> {
  const pageSize = 1000;
  const all: Array<Record<string, unknown>> = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await supabase
      .from("deals")
      .select("*")
      .eq("account_id", accountId)
      .order("executed_at", { ascending: false })
      .order("ticket", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

export async function fetchOpenPositions(
  supabase: SupabaseClient,
  accountId: string,
): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await supabase
    .from("positions")
    .select("*")
    .eq("account_id", accountId)
    .eq("is_open", true)
    .order("opened_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as Array<Record<string, unknown>>;
}

export interface PendingBootstrapState {
  needsBootstrap: boolean;
}

export function safeNumber(value: unknown): number {
  return num(value);
}

export function safeNumberOrNull(value: unknown): number | null {
  return numOrNull(value);
}
