// Mag3Lab Edge Function: collector-positions
// Stores a full snapshot of open MT5 positions (idempotent upsert by account+ticket),
// marks missing tickets as closed, optionally stores active orders, and raises
// in-app alerts for newly opened positions.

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

function normalizePositionType(value: unknown): "buy" | "sell" | "unknown" {
  if (value === "buy" || value === 0) return "buy";
  if (value === "sell" || value === 1) return "sell";
  return "unknown";
}

async function ruleEnabled(ownerId: string, ruleType: string): Promise<boolean> {
  const { data } = await admin
    .from("alert_rules")
    .select("enabled")
    .eq("owner_id", ownerId)
    .eq("rule_type", ruleType)
    .maybeSingle();
  if (!data) return true;
  return data.enabled === true;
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

  const body = await readJson(req, 2_097_152);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 2 MB.", 400);

  const capturedAt = iso(body.captured_at) ?? new Date().toISOString();
  const rawPositions = body.positions;
  if (!Array.isArray(rawPositions) || rawPositions.length > 1000) {
    return fail("invalid_payload", "positions must be an array with at most 1000 items.", 422);
  }

  const now = new Date().toISOString();
  const positionRows: Row[] = [];
  const seen = new Set<number>();

  for (let i = 0; i < rawPositions.length; i += 1) {
    const p = rawPositions[i];
    if (!isRow(p)) return fail("invalid_payload", `positions[${i}] must be an object.`, 422);
    const ticket = int(p.ticket);
    const symbol = text(p.symbol, 64);
    const volume = num(p.volume);
    const priceOpen = num(p.price_open);
    const priceCurrent = num(p.price_current);
    const profit = num(p.profit);
    const swap = num(p.swap) ?? 0;
    const magic = int(p.magic) ?? 0;
    const openedAt = iso(p.time);
    if (ticket === null || ticket <= 0) return fail("invalid_payload", `positions[${i}].ticket is invalid.`, 422);
    if (!symbol) return fail("invalid_payload", `positions[${i}].symbol is required.`, 422);
    if (volume === null || volume < 0) return fail("invalid_payload", `positions[${i}].volume is invalid.`, 422);
    if (priceOpen === null || priceCurrent === null || profit === null) {
      return fail("invalid_payload", `positions[${i}] prices and profit must be finite numbers.`, 422);
    }
    if (!openedAt) return fail("invalid_payload", `positions[${i}].time must be an ISO timestamp.`, 422);
    if (seen.has(ticket)) continue;
    seen.add(ticket);

    positionRows.push({
      owner_id: collector.owner_id,
      account_id: accountId,
      collector_id: collector.id,
      ticket,
      symbol,
      position_type: normalizePositionType(p.type),
      volume,
      price_open: priceOpen,
      price_current: priceCurrent,
      sl: optNum(p.sl),
      tp: optNum(p.tp),
      profit,
      swap,
      commission: num(p.commission) ?? 0,
      magic,
      comment: text(p.comment, 255),
      opened_at: openedAt,
      updated_at: now,
      closed_at: null,
      is_open: true,
      raw: isRow(p.raw) ? p.raw : {},
    });
  }

  const rawOrders = body.orders;
  const orderRows: Row[] = [];
  if (rawOrders !== undefined) {
    if (!Array.isArray(rawOrders) || rawOrders.length > 1000) {
      return fail("invalid_payload", "orders must be an array with at most 1000 items.", 422);
    }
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
  }

  const { data: existing, error: existingError } = await admin
    .from("positions")
    .select("ticket")
    .eq("account_id", accountId)
    .eq("is_open", true);
  if (existingError) {
    console.error("positions lookup failed", existingError);
    return fail("positions_lookup_failed", "Could not read current positions.", 500);
  }

  const existingTickets = new Set((existing ?? []).map((r: Row) => Number(r.ticket)));
  const incomingTickets = new Set(positionRows.map((r) => Number(r.ticket)));
  const newTickets = [...incomingTickets].filter((t) => !existingTickets.has(t));
  const closedTickets = [...existingTickets].filter((t) => !incomingTickets.has(t));

  if (positionRows.length > 0) {
    const { error } = await admin
      .from("positions")
      .upsert(positionRows, { onConflict: "account_id,ticket" });
    if (error) {
      console.error("positions upsert failed", error);
      return fail("positions_upsert_failed", "Could not store positions.", 500);
    }
  }

  if (closedTickets.length > 0) {
    const { error } = await admin
      .from("positions")
      .update({ is_open: false, closed_at: now, updated_at: now })
      .eq("account_id", accountId)
      .eq("is_open", true)
      .in("ticket", closedTickets);
    if (error) {
      console.error("positions close update failed", error);
      return fail("positions_update_failed", "Could not close missing positions.", 500);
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
  if (newTickets.length > 0 && (await ruleEnabled(collector.owner_id, "new_trade"))) {
    const candidates = positionRows
      .filter((r) => newTickets.includes(Number(r.ticket)))
      .slice(0, 50)
      .map((r) => ({
        owner_id: collector.owner_id,
        account_id: accountId,
        collector_id: collector.id,
        alert_type: "trade_opened",
        severity: "info",
        title: "New position opened",
        message: `${String(r.symbol)} ${String(r.position_type)} ${String(r.volume)} lots opened (ticket ${String(r.ticket)}).`,
        data: { ticket: r.ticket, symbol: r.symbol, type: r.position_type, volume: r.volume, magic: r.magic },
        status: "unread",
        dedupe_key: `trade_opened:${String(r.ticket)}`,
        triggered_at: now,
      }));
    if (candidates.length > 0) {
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
        if (alertError) console.error("trade alert insert failed", alertError);
        alertIds = (insertedAlerts ?? []).map((a: Row) => String(a.id));
      }
    }
  }

  await broadcast(`account:${accountId}`, "positions", {
    account_id: accountId,
    captured_at: capturedAt,
    open_count: positionRows.length,
    new_positions: newTickets.length,
    closed_positions: closedTickets.length,
  });

  if (alertIds.length > 0) {
    await broadcast(`account:${accountId}`, "alert", { account_id: accountId, alert_ids: alertIds });
  }

  return json({
    ok: true,
    open: positionRows.length,
    closed: closedTickets.length,
    opened: newTickets.length,
    orders: orderRows.length,
  });
});
