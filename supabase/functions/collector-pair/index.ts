// Mag3Lab Edge Function: collector-pair
// Owner action "create": creates a one-time pairing code (10 minute expiry).
// Collector action "exchange": exchanges the code for a collector token.
// Only SHA-256 hashes of codes and tokens are stored.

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

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PAIRING_TTL_SECONDS = 600;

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

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomPairingCode(): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  const raw = Array.from(arr).map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizePairingCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cleanText(value: unknown, max: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, max);
}

async function requireOwner(req: Request) {
  const header = req.headers.get("authorization") ?? "";
  const jwt = header.replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt.split(".").length !== 3) return null;
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) return null;
  return data.user;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);

  const body = await readJson(req, 65_536);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 64 KB.", 400);

  const action = cleanText(body.action, 20, "exchange");

  // -------------------------------------------------------------------------
  // Owner creates a one-time pairing code.
  // -------------------------------------------------------------------------
  if (action === "create") {
    const user = await requireOwner(req);
    if (!user) return fail("unauthorized", "A valid owner session is required.", 401);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_SECONDS * 1000).toISOString();
    const label = cleanText(body.label, 100, "") || null;

    // A new code invalidates older unused codes for this owner.
    await admin
      .from("collector_pairing_codes")
      .update({ revoked_at: now.toISOString() })
      .eq("owner_id", user.id)
      .is("used_at", null)
      .is("revoked_at", null);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pairingCode = randomPairingCode();
      const normalized = normalizePairingCode(pairingCode);
      const codeHash = await sha256Hex(normalized);
      const { error } = await admin.from("collector_pairing_codes").insert({
        owner_id: user.id,
        code_hash: codeHash,
        code_prefix: normalized.slice(0, 4),
        label,
        expires_at: expiresAt,
      });
      if (!error) {
        return json({
          ok: true,
          pairing_code: pairingCode,
          expires_at: expiresAt,
          expires_in_seconds: PAIRING_TTL_SECONDS,
          note: "This code is shown once. It works for one collector and expires in 10 minutes.",
        });
      }
      if (error.code !== "23505") {
        console.error("pairing code insert failed", error);
        return fail("pairing_code_failed", "Could not create a pairing code.", 500);
      }
    }
    return fail("pairing_code_failed", "Could not create a unique pairing code.", 500);
  }

  // -------------------------------------------------------------------------
  // Collector exchanges a pairing code for its own long-lived token.
  // -------------------------------------------------------------------------
  const pairingCodeRaw = cleanText(body.pairing_code, 32, "");
  const normalized = normalizePairingCode(pairingCodeRaw);
  if (!/^[A-Z0-9]{8}$/.test(normalized)) {
    return fail("invalid_or_expired_code", "Pairing code is invalid or has expired.", 400);
  }

  const collectorName = cleanText(body.collector_name, 100, "Mag3Lab Collector") || "Mag3Lab Collector";
  const hostname = cleanText(body.hostname, 200, "") || null;
  const platform = cleanText(body.platform, 80, "windows") || null;
  const version = cleanText(body.version, 40, "") || null;
  const metadata =
    body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
      ? (body.metadata as Record<string, unknown>)
      : {};

  const codeHash = await sha256Hex(normalized);
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const tokenPrefix = token.slice(0, 8);

  const { data, error } = await admin.rpc("exchange_pairing_code", {
    p_code_hash: codeHash,
    p_name: collectorName,
    p_hostname: hostname,
    p_platform: platform,
    p_version: version,
    p_token_hash: tokenHash,
    p_token_prefix: tokenPrefix,
    p_metadata: metadata,
  });

  if (error) {
    const message = String(error.message ?? "");
    if (message.includes("invalid_or_expired_code")) {
      return fail("invalid_or_expired_code", "Pairing code is invalid, used, revoked or expired.", 400);
    }
    console.error("pairing exchange failed", error);
    return fail("pairing_failed", "Could not pair the collector.", 500);
  }

  const row = Array.isArray(data) ? data[0] : data;
  const collectorId = row?.collector_id as string | undefined;
  if (!collectorId) {
    console.error("pairing exchange returned no collector id", data);
    return fail("pairing_failed", "Could not pair the collector.", 500);
  }

  return json({
    ok: true,
    collector_id: collectorId,
    collector_token: token,
    token_prefix: tokenPrefix,
    note: "Store collector_token securely on the VPS. It is shown only once.",
  });
});
