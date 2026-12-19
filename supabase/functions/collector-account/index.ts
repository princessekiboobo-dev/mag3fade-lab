// Mag3Lab Edge Function: collector-account
// Upserts the MT5 account bound to the collector and stores an idempotent
// UTC account snapshot. Duplicate (account_id, captured_at) snapshots are ignored.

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
    .select("id, owner_id, name, revoked_at")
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

function isoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function optionalInt(value: unknown, min: number, max: number): number | null {
  const n = finite(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  return i >= min && i <= max ? i : null;
}

function cleanText(value: unknown, max: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, max);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);

  const auth = await authenticateCollector(req);
  if (auth.error) return auth.error;
  const collector = auth.collector!;

  const body = await readJson(req, 262_144);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 256 KB.", 400);

  const login = optionalInt(body.login, 1, 9_000_000_000_000);
  const capturedAt = isoDate(body.collected_at);
  const balance = finite(body.balance);
  const equity = finite(body.equity);
  const server = cleanText(body.server, 120, "");

  if (login === null) return fail("invalid_payload", "login must be a positive integer.", 422);
  if (!capturedAt) return fail("invalid_payload", "collected_at must be an ISO-8601 timestamp.", 422);
  if (balance === null || equity === null) {
    return fail("invalid_payload", "balance and equity must be finite numbers.", 422);
  }

  const currency = (cleanText(body.currency, 12, "USD") || "USD").toUpperCase();
  const now = new Date().toISOString();

  const accountRow = {
    owner_id: collector.owner_id,
    collector_id: collector.id,
    login,
    broker_server: server,
    broker_name: cleanText(body.broker, 120, "") || null,
    currency,
    leverage: optionalInt(body.leverage, 0, 10_000),
    is_active: true,
    updated_at: now,
  };

  const { data: account, error: accountError } = await admin
    .from("accounts")
    .upsert(accountRow, { onConflict: "owner_id,login,broker_server" })
    .select("id")
    .single();

  if (accountError || !account) {
    console.error("account upsert failed", accountError);
    return fail("account_upsert_failed", "Could not store the trading account.", 500);
  }

  const profit = finite(body.profit) ?? 0;
  const credit = finite(body.credit) ?? 0;
  const margin = finite(body.margin);
  const marginFree = finite(body.margin_free);
  const marginLevel = finite(body.margin_level);

  const snapshotRow = {
    owner_id: collector.owner_id,
    account_id: account.id,
    collector_id: collector.id,
    captured_at: capturedAt,
    balance,
    equity,
    profit,
    credit,
    margin,
    margin_free: marginFree,
    margin_level: marginLevel,
    leverage: optionalInt(body.leverage, 0, 10_000),
    currency,
    raw: body.raw && typeof body.raw === "object" && !Array.isArray(body.raw) ? body.raw : {},
  };

  const { data: insertedSnapshot, error: snapshotError } = await admin
    .from("account_snapshots")
    .upsert(snapshotRow, { onConflict: "account_id,captured_at", ignoreDuplicates: true })
    .select("id")
    .maybeSingle();

  if (snapshotError) {
    console.error("snapshot insert failed", snapshotError);
    return fail("snapshot_failed", "Could not store the account snapshot.", 500);
  }

  const { data: latest } = await admin
    .from("account_snapshots")
    .select("captured_at")
    .eq("account_id", account.id)
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latest?.captured_at && latest.captured_at !== capturedAt) {
    await admin.from("accounts").update({ last_snapshot_at: latest.captured_at }).eq("id", account.id);
  }

  // One collector reads one MT5 account. Unlink any previous account from this
  // collector so the accounts.collector_id link stays unambiguous.
  await admin
    .from("accounts")
    .update({ collector_id: null, updated_at: now })
    .eq("owner_id", collector.owner_id)
    .eq("collector_id", collector.id)
    .neq("id", account.id);
  await admin
    .from("collectors")
    .update({ status: "connected", last_seen_at: now, updated_at: now })
    .eq("id", collector.id);

  if (insertedSnapshot) {
    await broadcast(`account:${account.id}`, "snapshot", {
      account_id: account.id,
      snapshot_id: insertedSnapshot.id,
      captured_at: capturedAt,
      balance,
      equity,
      profit,
      margin,
      margin_level: marginLevel,
      currency,
    });
  }

  return json({
    ok: true,
    duplicate: !insertedSnapshot,
    account_id: account.id,
    snapshot_id: insertedSnapshot?.id ?? null,
    server_time: now,
  });
});
