// Mag3Lab Edge Function: collector-heartbeat
// Authenticates a paired collector and records its health. The collector token
// is sent in X-Collector-Token and is only stored as a SHA-256 hash.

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
    .select("id, owner_id, name, revoked_at, version")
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

function readInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const n = Math.trunc(value);
  return n >= min && n <= max ? n : null;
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

  const body = await readJson(req, 65_536);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 64 KB.", 400);

  const terminalConnected = body.terminal_connected === true;
  const requestedStatus = typeof body.status === "string" ? body.status : "";
  const allowedStatuses = ["offline", "connected", "delayed", "syncing", "error"];
  let status = allowedStatuses.includes(requestedStatus) ? requestedStatus : "connected";
  if (!terminalConnected) status = "error";

  const latencyMs = readInt(body.latency_ms, 0, 600_000);
  const queueDepth = readInt(body.local_queue_depth, 0, 10_000_000);
  const errorText =
    typeof body.last_error === "string" ? body.last_error.trim().slice(0, 1000) : null;
  const collectorVersion =
    typeof body.collector_version === "string" ? body.collector_version.trim().slice(0, 40) : null;
  const now = new Date().toISOString();

  const update: Record<string, unknown> = {
    status,
    last_seen_at: now,
    last_latency_ms: latencyMs,
    last_error: terminalConnected ? errorText : errorText || "MT5 terminal is not connected.",
    updated_at: now,
  };
  if (collectorVersion) update.version = collectorVersion;
  if (queueDepth !== null) update.metadata = { local_queue_depth: queueDepth };

  const { error } = await admin.from("collectors").update(update).eq("id", collector.id).is("revoked_at", null);
  if (error) {
    console.error("heartbeat update failed", error);
    return fail("heartbeat_failed", "Could not record heartbeat.", 500);
  }

  if (accountId) {
    await broadcast(`account:${accountId}`, "collector", {
      collector_id: collector.id,
      status,
      last_seen_at: now,
      latency_ms: latencyMs,
      last_error: update.last_error,
    });
  }

  return json({
    ok: true,
    collector_id: collector.id,
    account_id: accountId,
    server_time: now,
    status,
  });
});
