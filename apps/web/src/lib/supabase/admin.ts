import { createClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase admin client. Used exclusively by the first-run owner
 * bootstrap route to check whether an owner already exists and to create the
 * first owner account. Never import this module from a client component.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error("Server-side Supabase environment variables are not configured.");
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
