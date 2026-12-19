// Mag3Lab Edge Function: collector-events
// Stores structured collector logs/health events idempotently (collector_id+event_id)
// and converts critical connection events into in-app alerts.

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

function iso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SEVERITIES = ["info", "warning", "error", "critical"];

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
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

  const body = await readJson(req, 1_048_576);
  if (!body) return fail("invalid_payload", "Request body must be valid JSON and under 1 MB.", 400);

  const rawEvents = body.events;
  if (!Array.isArray(rawEvents) || rawEvents.length > 200) {
    return fail("invalid_payload", "events must be an array with at most 200 items.", 422);
  }

  const now = new Date().toISOString();
  const eventMap = new Map<string, Row>();

  for (let i = 0; i < rawEvents.length; i += 1) {
    const e = rawEvents[i];
    if (!isRow(e)) return fail("invalid_payload", `events[${i}] must be an object.`, 422);
    const eventId = typeof e.event_id === "string" ? e.event_id.toLowerCase() : "";
    const eventType = typeof e.event_type === "string" ? e.event_type.trim().slice(0, 64) : "";
    const severity = typeof e.severity === "string" && SEVERITIES.includes(e.severity) ? e.severity : "info";
    const occurredAt = iso(e.occurred_at);
    const message = typeof e.message === "string" ? e.message.slice(0, 1000) : "";
    const payload = isRow(e.payload) ? e.payload : {};
    if (!UUID_RE.test(eventId)) return fail("invalid_payload", `events[${i}].event_id must be a UUID.`, 422);
    if (!/^[a-z0-9_:-]{1,64}$/.test(eventType)) return fail("invalid_payload", `events[${i}].event_type is invalid.`, 422);
    if (!occurredAt) return fail("invalid_payload", `events[${i}].occurred_at must be an ISO timestamp.`, 422);
    if (JSON.stringify(payload).length > 16_000) return fail("invalid_payload", `events[${i}].payload is too large.`, 422);
    eventMap.set(eventId, {
      owner_id: collector.owner_id,
      collector_id: collector.id,
      account_id: accountId,
      event_id: eventId,
      event_type: eventType,
      severity,
      message,
      payload,
      occurred_at: occurredAt,
    });
  }

  const events = [...eventMap.values()];
  const existing = new Set<string>();
  for (const part of chunk(events.map((e) => String(e.event_id)), 80)) {
    const { data, error } = await admin
      .from("collector_events")
      .select("event_id")
      .eq("collector_id", collector.id)
      .in("event_id", part);
    if (error) {
      console.error("event lookup failed", error);
      return fail("event_lookup_failed", "Could not check existing events.", 500);
    }
    for (const row of data ?? []) existing.add(String((row as Row).event_id));
  }
  const newEvents = events.filter((e) => !existing.has(String(e.event_id)));

  if (newEvents.length > 0) {
    const { error } = await admin
      .from("collector_events")
      .upsert(newEvents, { onConflict: "collector_id,event_id", ignoreDuplicates: true });
    if (error) {
      console.error("event insert failed", error);
      return fail("event_insert_failed", "Could not store collector events.", 500);
    }
  }

  let alertIds: string[] = [];
  let alertsChanged = false;
  const eventTypes = new Set(newEvents.map((e) => String(e.event_type)));

  // Critical connection events become open alerts (deduplicated while open).
  const alertSpecs: Record<string, { title: string; severity: string }> = {
    mt5_disconnected: { title: "MT5 terminal disconnected", severity: "error" },
    sync_failure: { title: "Collector synchronisation failure", severity: "error" },
    collector_error: { title: "Collector error", severity: "warning" },
  };
  if (accountId) {
    for (const [eventType, spec] of Object.entries(alertSpecs)) {
      if (!eventTypes.has(eventType)) continue;
      const dedupeKey = `collector_event:${eventType}`;
      const { data: open } = await admin
        .from("alerts")
        .select("id")
        .eq("account_id", accountId)
        .eq("dedupe_key", dedupeKey)
        .is("resolved_at", null)
        .maybeSingle();
      if (open) continue;
      const ev = [...newEvents].reverse().find((e) => e.event_type === eventType)!;
      const { data: inserted, error } = await admin
        .from("alerts")
        .insert({
          owner_id: collector.owner_id,
          account_id: accountId,
          collector_id: collector.id,
          alert_type: eventType,
          severity: spec.severity,
          title: spec.title,
          message: String(ev.message || spec.title).slice(0, 500),
          data: { event_id: ev.event_id, event_type: eventType },
          status: "unread",
          dedupe_key: dedupeKey,
          triggered_at: String(ev.occurred_at),
        })
        .select("id")
        .maybeSingle();
      if (error) console.error("event alert insert failed", error);
      if (inserted?.id) {
        alertIds.push(String(inserted.id));
        alertsChanged = true;
      }
    }

    if (eventTypes.has("mt5_reconnected") && accountId) {
      const { data: resolved } = await admin
        .from("alerts")
        .update({ status: "resolved", resolved_at: now })
        .eq("account_id", accountId)
        .is("resolved_at", null)
        .in("dedupe_key", ["collector_event:mt5_disconnected", "collector_event:collector_error", "collector_offline"])
        .select("id");
      if ((resolved ?? []).length > 0) alertsChanged = true;
    }

    const collectorUpdate: Record<string, unknown> = { updated_at: now };
    if (eventTypes.has("mt5_disconnected")) {
      collectorUpdate.status = "error";
      collectorUpdate.last_error = "MT5 terminal disconnected.";
    } else if (eventTypes.has("mt5_reconnected")) {
      collectorUpdate.last_error = null;
    }
    if (Object.keys(collectorUpdate).length > 1) {
      await admin.from("collectors").update(collectorUpdate).eq("id", collector.id);
    }
  }

  if (accountId) {
    await broadcast(`account:${accountId}`, "collector_event", {
      account_id: accountId,
      events: newEvents.slice(-20).map((e) => ({
        event_type: e.event_type,
        severity: e.severity,
        message: e.message,
        occurred_at: e.occurred_at,
      })),
    });
    if (alertsChanged) {
      await broadcast(`account:${accountId}`, "alert", { account_id: accountId, alert_ids: alertIds });
    }
  }

  return json({
    ok: true,
    accepted: events.length,
    inserted: newEvents.length,
    duplicates: events.length - newEvents.length,
    alerts_changed: alertsChanged,
  });
});
