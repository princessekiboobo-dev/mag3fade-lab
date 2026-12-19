// Mag3Lab Edge Function: collector-prices
// Stores sampled bid/ask/last observations for symbols with open positions.
// Idempotent on (account_id, symbol, observed_at). No trading actions exist.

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

type Row = Record<string, unknown>;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function iso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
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
  if (!accountId) return fail("account_not_initialized", "Send an account snapshot first.", 409);

  const body = await readJson(req, 1_048_576);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 1 MB.", 400);
  const raw = body.observations;
  if (!Array.isArray(raw) || raw.length > 500) {
    return fail("invalid_payload", "observations must be an array with at most 500 items.", 422);
  }

  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const o = raw[i] as Row | null;
    if (!o || typeof o !== "object" || Array.isArray(o)) {
      return fail("invalid_payload", `observations[${i}] must be an object.`, 422);
    }
    const symbol = typeof o.symbol === "string" ? o.symbol.trim().slice(0, 64) : "";
    const observedAt = iso(o.time);
    if (!symbol || !observedAt) {
      return fail("invalid_payload", `observations[${i}] needs symbol and ISO time.`, 422);
    }
    const key = `${symbol}|${observedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      owner_id: collector.owner_id,
      account_id: accountId,
      collector_id: collector.id,
      symbol,
      bid: num(o.bid),
      ask: num(o.ask),
      last: num(o.last),
      spread: num(o.spread),
      observed_at: observedAt,
      raw: o.raw && typeof o.raw === "object" && !Array.isArray(o.raw) ? o.raw : {},
    });
  }

  if (rows.length > 0) {
    const { error } = await admin
      .from("market_observations")
      .upsert(rows, { onConflict: "account_id,symbol,observed_at", ignoreDuplicates: true });
    if (error) {
      console.error("observations insert failed", error);
      return fail("observations_failed", "Could not store price observations.", 500);
    }
  }

  return json({ ok: true, accepted: rows.length });
});
