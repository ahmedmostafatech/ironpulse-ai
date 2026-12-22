import "server-only";

import { createClient } from "@supabase/supabase-js";

/** Trusted server operations only: RAG, rate limits, and validated workout
 * commits. Callers must authenticate and enforce ownership before user writes. */
export function createAdminClient() {
  const url = process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) {
    throw new Error("Server-side Supabase credentials are not configured.");
  }

  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init,
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(15_000),
    }) },
  });
}
