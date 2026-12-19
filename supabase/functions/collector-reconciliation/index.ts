// Mag3Lab Edge Function: collector-reconciliation
// Returns the authoritative server state for the collector's bound account so
// the collector can detect drift and recover after downtime.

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

type Row = Record<string, unknown>;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);

  const auth = await authenticateCollector(req);
  if (auth.error) return auth.error;
  const collector = auth.collector!;
  const body = (await readJson(req, 131_072)) ?? {};
  const now = new Date().toISOString();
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
    return json({
      ok: true,
      server_time: now,
      account_id: null,
      state: null,
      message: "Collector is paired but no account has been ingested yet.",
    });
  }

  const [positionsResult, dealsResult, snapshotResult, accountResult, rulesResult, alertsResult] = await Promise.all([
    admin.from("positions").select("ticket").eq("account_id", accountId).eq("is_open", true).order("ticket"),
    admin
      .from("deals")
      .select("ticket, executed_at")
      .eq("account_id", accountId)
      .order("executed_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("account_snapshots")
      .select("captured_at")
      .eq("account_id", accountId)
      .order("captured_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from("accounts").select("login, broker_server, currency, last_snapshot_at").eq("id", accountId).maybeSingle(),
    admin.from("alert_rules").select("rule_type, enabled, threshold, params").eq("owner_id", collector.owner_id),
    admin
      .from("alerts")
      .select("id", { count: "exact", head: true })
      .eq("account_id", accountId)
      .is("resolved_at", null),
  ]);

  const openTickets = ((positionsResult.data ?? []) as Row[]).map((r) => Number(r.ticket)).sort((a, b) => a - b);
  const latestDeal = dealsResult.data as Row | null;
  const latestSnapshot = snapshotResult.data as Row | null;
  const account = accountResult.data as Row | null;

  const rules: Record<string, { enabled: boolean; threshold: number | null; params: Record<string, unknown> }> = {};
  for (const rule of (rulesResult.data ?? []) as Row[]) {
    rules[String(rule.rule_type)] = {
      enabled: rule.enabled === true,
      threshold: rule.threshold === null || rule.threshold === undefined ? null : Number(rule.threshold),
      params: (rule.params as Record<string, unknown>) ?? {},
    };
  }

  let drift: Record<string, unknown> | null = null;
  if (Array.isArray(body.open_position_tickets)) {
    const clientTickets = body.open_position_tickets
      .map((v) => Number(v))
      .filter((v) => Number.isSafeInteger(v) && v > 0)
      .sort((a, b) => a - b);
    const serverSet = new Set(openTickets);
    const clientSet = new Set(clientTickets);
    const missingOnServer = clientTickets.filter((t) => !serverSet.has(t));
    const missingOnClient = openTickets.filter((t) => !clientSet.has(t));
    drift = {
      positions_match: missingOnServer.length === 0 && missingOnClient.length === 0,
      missing_on_server: missingOnServer,
      missing_on_client: missingOnClient,
    };
  }

  return json({
    ok: true,
    server_time: now,
    collector_id: collector.id,
    account_id: accountId,
    state: {
      account: account
        ? { login: Number(account.login), server: account.broker_server, currency: account.currency }
        : null,
      open_position_tickets: openTickets,
      latest_deal_at: latestDeal?.executed_at ?? null,
      latest_deal_ticket: latestDeal?.ticket ?? null,
      latest_snapshot_at: latestSnapshot?.captured_at ?? null,
      open_alerts: alertsResult.count ?? 0,
      alert_rules: rules,
    },
    drift,
  });
});
