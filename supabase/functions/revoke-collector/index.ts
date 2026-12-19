// Mag3Lab Edge Function: revoke-collector
// Owner-only. Immediately revokes a collector token. Revocation is permanent
// for that collector; re-pairing creates a new collector with a new token.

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

async function requireOwner(req: Request) {
  const header = req.headers.get("authorization") ?? "";
  const jwt = header.replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt.split(".").length !== 3) return null;
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) return null;
  return data.user;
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);

  const user = await requireOwner(req);
  if (!user) return fail("unauthorized", "A valid owner session is required.", 401);

  const body = await readJson(req, 16_384);
  const collectorId = typeof body?.collector_id === "string" ? body.collector_id : "";
  if (!UUID_RE.test(collectorId)) return fail("invalid_payload", "collector_id must be a UUID.", 422);

  const { data: existing, error: lookupError } = await admin
    .from("collectors")
    .select("id, revoked_at")
    .eq("id", collectorId)
    .eq("owner_id", user.id)
    .maybeSingle();
  if (lookupError) {
    console.error("collector lookup failed", lookupError);
    return fail("lookup_failed", "Could not revoke the collector.", 500);
  }
  if (!existing) return fail("collector_not_found", "Collector not found.", 404);
  if (existing.revoked_at) return json({ ok: true, collector_id: collectorId, already_revoked: true });

  const now = new Date().toISOString();
  const { error } = await admin
    .from("collectors")
    .update({ revoked_at: now, status: "offline", updated_at: now })
    .eq("id", collectorId)
    .eq("owner_id", user.id)
    .is("revoked_at", null);
  if (error) {
    console.error("collector revoke failed", error);
    return fail("revoke_failed", "Could not revoke the collector.", 500);
  }

  const { data: linkedAccounts } = await admin
    .from("accounts")
    .select("id")
    .eq("collector_id", collectorId)
    .eq("owner_id", user.id);
  for (const account of linkedAccounts ?? []) {
    await broadcast(`account:${account.id}`, "collector", {
      account_id: account.id,
      collector_id: collectorId,
      status: "offline",
      revoked: true,
      revoked_at: now,
    });
  }

  return json({ ok: true, collector_id: collectorId, revoked_at: now, already_revoked: false });
});
