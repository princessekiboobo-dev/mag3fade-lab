// Mag3Lab Edge Function: collector-deals
// Idempotent deal ingestion (unique account+ticket, duplicates ignored) and
// order upsert. Historical deals are never rewritten. Alerts for trade closure
// are skipped when is_backfill=true.

import { createClient } from "npm:@supabase/supabase-js@2";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": Deno.env.get("APP_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-collector-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function fail(code: string, message: string, status = 400): Response {
  return json({ ok: false, error: code, message }, status);
}

async function readJson(req: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return null;
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authenticateCollector(req: Request) {
  const token = (req.headers.get("x-collector-token") ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return { error: fail("invalid_collector_token", "Collector token is missing or invalid.", 401) };
  }
  const hash = await sha256Hex(token);
  const { data, error } = await admin
    .from("collectors")
    .select("id, owner_id, revoked_at")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) return { error: fail("collector_lookup_failed", "Could not authenticate collector.", 500) };
  if (!data) return { error: fail("invalid_collector_token", "Collector token is missing or invalid.", 401) };
  if (data.revoked_at) return { error: fail("collector_revoked", "Collector has been revoked.", 401) };
  return { collector: data };
}

async function broadcast(topic: string, event: string, payload: unknown): Promise<void> {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ messages: [{ topic, event, payload, private: true }] }),
    });
    if (!res.ok) console.error("broadcast failed", res.status, await res.text());
  } catch (err) {
    console.error("broadcast error", err);
  }
}

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function optNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return num(value);
}

function int(value: unknown): number | null {
  const n = num(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  return Number.isSafeInteger(i) ? i : null;
}

function iso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t ? t.slice(0, max) : null;
}

function normalizeEntry(value: unknown): "in" | "out" | "inout" | "out_by" | "unknown" {
  const map: Record<string, "in" | "out" | "inout" | "out_by"> = {
    "0": "in",
    "1": "out",
    "2": "inout",
    "3": "out_by",
    in: "in",
    out: "out",
    inout: "inout",
    out_by: "out_by",
  };
  const key = typeof value === "number" ? String(value) : typeof value === "string" ? value.toLowerCase() : "";
  return map[key] ?? "unknown";
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function existingTickets(accountId: string, tickets: number[]): Promise<{ set: Set<number>; error: unknown }> {
  const found = new Set<number>();
  for (const part of chunk(tickets, 150)) {
    const { data, error } = await admin
      .from("deals")
      .select("ticket")
      .eq("account_id", accountId)
      .in("ticket", part);
    if (error) return { set: found, error };
    for (const row of data ?? []) found.add(Number((row as Row).ticket));
  }
  return { set: found, error: null };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);

  const auth = await authenticateCollector(req);
  if (auth.error) return auth.error;
  const collector = auth.collector!;
  const { data: linkedAccount } = await admin
    .from("accounts")
    .select("id")
    .eq("collector_id", collector.id)
    .eq("owner_id", collector.owner_id)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const accountId = (linkedAccount?.id as string | undefined) ?? null;
  if (!accountId) {
    return fail("account_not_initialized", "Send an account snapshot with collector-account first.", 409);
  }

  const body = await readJson(req, 4_194_304);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 4 MB.", 400);

  const rawDeals = body.deals;
  const rawOrders = body.orders ?? [];
  const isBackfill = body.is_backfill === true;
  if (!Array.isArray(rawDeals) || rawDeals.length > 1000) {
    return fail("invalid_payload", "deals must be an array with at most 1000 items.", 422);
  }
  if (!Array.isArray(rawOrders) || rawOrders.length > 1000) {
    return fail("invalid_payload", "orders must be an array with at most 1000 items.", 422);
  }

  const now = new Date().toISOString();
  const dealMap = new Map<number, Row>();

  for (let i = 0; i < rawDeals.length; i += 1) {
    const d = rawDeals[i];
    if (!isRow(d)) return fail("invalid_payload", `deals[${i}] must be an object.`, 422);
    const ticket = int(d.ticket);
    const positionId = int(d.position_id);
    const volume = num(d.volume);
    const price = num(d.price);
    const profit = num(d.profit);
    const commission = num(d.commission) ?? 0;
    const swap = num(d.swap) ?? 0;
    const fee = num(d.fee) ?? 0;
    const magic = int(d.magic) ?? 0;
    const executedAt = iso(d.time);
    const dealType = text(d.type, 32);
    if (ticket === null || ticket <= 0) return fail("invalid_payload", `deals[${i}].ticket is invalid.`, 422);
    if (positionId === null || positionId < 0) return fail("invalid_payload", `deals[${i}].position_id is invalid.`, 422);
    if (volume === null || volume < 0 || price === null || profit === null) {
      return fail("invalid_payload", `deals[${i}] volume, price and profit must be finite numbers.`, 422);
    }
    if (!executedAt) return fail("invalid_payload", `deals[${i}].time must be an ISO timestamp.`, 422);
    if (!dealType) return fail("invalid_payload", `deals[${i}].type is required.`, 422);

    dealMap.set(ticket, {
      owner_id: collector.owner_id,
      account_id: accountId,
      ticket,
      order_ticket: d.order_ticket === undefined || d.order_ticket === null ? null : int(d.order_ticket),
      position_id: positionId,
      symbol: text(d.symbol, 64),
      deal_type: dealType,
      entry_type: normalizeEntry(d.entry),
      volume,
      price,
      profit,
      commission,
      swap,
      fee,
      magic,
      comment: text(d.comment, 255),
      executed_at: executedAt,
      raw: isRow(d.raw) ? d.raw : {},
    });
  }

  const orderRows: Row[] = [];
  for (let i = 0; i < rawOrders.length; i += 1) {
    const o = rawOrders[i];
    if (!isRow(o)) return fail("invalid_payload", `orders[${i}] must be an object.`, 422);
    const ticket = int(o.ticket);
    const symbol = text(o.symbol, 64);
    const orderType = text(o.type, 32);
    const setupAt = iso(o.setup_time);
    if (ticket === null || ticket <= 0 || !symbol || !orderType || !setupAt) {
      return fail("invalid_payload", `orders[${i}] is missing ticket, symbol, type or setup_time.`, 422);
    }
    orderRows.push({
      owner_id: collector.owner_id,
      account_id: accountId,
      ticket,
      position_id: o.position_id === undefined || o.position_id === null ? null : int(o.position_id),
      symbol,
      order_type: orderType,
      volume_initial: num(o.volume_initial) ?? 0,
      volume_current: num(o.volume_current) ?? 0,
      price_open: num(o.price_open) ?? 0,
      sl: optNum(o.sl),
      tp: optNum(o.tp),
      state: text(o.state, 32) ?? "unknown",
      magic: int(o.magic) ?? 0,
      comment: text(o.comment, 255),
      setup_at: setupAt,
      updated_at: now,
      raw: isRow(o.raw) ? o.raw : {},
    });
  }

  const deals = [...dealMap.values()];
  const tickets = deals.map((d) => Number(d.ticket));
  const existing = tickets.length > 0 ? await existingTickets(accountId, tickets) : { set: new Set<number>(), error: null };
  if (existing.error) {
    console.error("deal lookup failed", existing.error);
    return fail("deal_lookup_failed", "Could not check existing deals.", 500);
  }
  const newDeals = deals.filter((d) => !existing.set.has(Number(d.ticket)));

  if (deals.length > 0) {
    const { error } = await admin
      .from("deals")
      .upsert(deals, { onConflict: "account_id,ticket", ignoreDuplicates: true });
    if (error) {
      console.error("deals upsert failed", error);
      return fail("deals_upsert_failed", "Could not store deals.", 500);
    }
  }

  if (orderRows.length > 0) {
    const { error } = await admin.from("orders").upsert(orderRows, { onConflict: "account_id,ticket" });
    if (error) {
      console.error("orders upsert failed", error);
      return fail("orders_upsert_failed", "Could not store orders.", 500);
    }
  }

  let alertIds: string[] = [];
  const closingDeals = newDeals.filter((d) => ["out", "out_by", "inout"].includes(String(d.entry_type)));
  if (!isBackfill && closingDeals.length > 0) {
    const { data: rule } = await admin
      .from("alert_rules")
      .select("enabled")
      .eq("owner_id", collector.owner_id)
      .eq("rule_type", "trade_closed")
      .maybeSingle();
    if (!rule || rule.enabled === true) {
      const { data: account } = await admin.from("accounts").select("currency").eq("id", accountId).maybeSingle();
      const currency = String(account?.currency ?? "");
      const candidates = closingDeals.slice(0, 50).map((d) => {
        const profit = Number(d.profit) + Number(d.commission) + Number(d.swap) + Number(d.fee);
        return {
          owner_id: collector.owner_id,
          account_id: accountId,
          collector_id: collector.id,
          alert_type: "trade_closed",
          severity: profit >= 0 ? "info" : "warning",
          title: "Trade closed",
          message: `${String(d.symbol ?? "Trade")} closed with net P/L ${profit.toFixed(2)} ${currency} (deal ${String(d.ticket)}).`,
          data: { deal_ticket: d.ticket, position_id: d.position_id, symbol: d.symbol, net_profit: profit },
          status: "unread",
          dedupe_key: `trade_closed:${String(d.ticket)}`,
          triggered_at: now,
        };
      });
      const keys = candidates.map((c) => c.dedupe_key);
      const { data: openAlerts } = await admin
        .from("alerts")
        .select("dedupe_key")
        .eq("account_id", accountId)
        .is("resolved_at", null)
        .in("dedupe_key", keys);
      const already = new Set((openAlerts ?? []).map((a: Row) => String(a.dedupe_key)));
      const missing = candidates.filter((c) => !already.has(c.dedupe_key));
      if (missing.length > 0) {
        const { data: insertedAlerts, error: alertError } = await admin.from("alerts").insert(missing).select("id");
        if (alertError) console.error("deal alert insert failed", alertError);
        alertIds = (insertedAlerts ?? []).map((a: Row) => String(a.id));
      }
    }
  }

  if (newDeals.length > 0) {
    await broadcast(`account:${accountId}`, "deal", {
      account_id: accountId,
      inserted: newDeals.length,
      closing_deals: closingDeals.length,
      latest_deal_at: newDeals.reduce((max, d) => {
        const t = String(d.executed_at);
        return t > max ? t : max;
      }, ""),
    });
  }
  if (alertIds.length > 0) {
    await broadcast(`account:${accountId}`, "alert", { account_id: accountId, alert_ids: alertIds });
  }

  return json({
    ok: true,
    accepted: deals.length,
    inserted: newDeals.length,
    duplicates: deals.length - newDeals.length,
    orders: orderRows.length,
  });
});
