import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/** Create one client per request; never share an authenticated SSR client globally. */
export async function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to enable sign-in.");
  }

  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    auth: { flowType: "pkce" },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch (error) {
          // Only Server Components have a read-only cookie store. Middleware
          // refreshes their session; failures in writable routes must propagate.
          if (!(error instanceof Error) || !error.message.includes("Cookies can only be modified")) {
            throw error;
          }
        }
      },
    },
  });
}
