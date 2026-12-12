"use client";

import { createBrowserClient } from "@supabase/ssr";

/** The SSR browser client shares its PKCE verifier and session through cookies. */
export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to enable sign-in.");
  }

  return createBrowserClient(url, anonKey, {
    auth: { flowType: "pkce" },
  });
}
