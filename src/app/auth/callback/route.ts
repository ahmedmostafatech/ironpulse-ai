import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function appOrigin(request: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    const url = new URL(configured);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("NEXT_PUBLIC_APP_URL must be an HTTP(S) origin.");
    }
    return url.origin;
  }
  return request.nextUrl.origin;
}

function safeNextPath(path: string | null, origin: string): string {
  if (!path?.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path)) {
    return "/dashboard";
  }
  try {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.pathname === "/auth/callback") return "/dashboard";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/dashboard";
  }
}

function redirect(url: URL): NextResponse {
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Frame-Options", "DENY");
  return response;
}

function metadataText(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : null;
}

function avatarUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  let origin = request.nextUrl.origin;
  let nextPath = "/dashboard";
  let failure = "oauth_callback";

  try {
    origin = appOrigin(request);
    nextPath = safeNextPath(request.nextUrl.searchParams.get("next"), origin);
    const code = request.nextUrl.searchParams.get("code");
    if (code && code.length <= 4096 && !request.nextUrl.searchParams.has("error")) {
      const supabase = await createClient();
      const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
      if (!exchangeError) {
        const { data: { user }, error: userError } = await supabase.auth.getUser();
        if (!userError && user) {
          // Concurrent first callbacks are safe, and later sign-ins never reset
          // the athlete's profile preferences or manually edited display name.
          const { error: profileError } = await supabase.from("profiles").upsert({
            user_id: user.id,
            display_name: metadataText(user.user_metadata?.full_name, 200)
              ?? metadataText(user.user_metadata?.name, 200)
              ?? "Athlete",
            avatar_url: avatarUrl(user.user_metadata?.avatar_url ?? user.user_metadata?.picture),
          }, { onConflict: "user_id", ignoreDuplicates: true });

          if (!profileError) {
            const { data: profile } = await supabase.from("profiles").select("preferences")
              .eq("user_id", user.id).maybeSingle();
            const completed = profile?.preferences?.onboarding_completed === true;
            return redirect(new URL(completed ? nextPath : "/onboarding", origin));
          }
          failure = "profile_setup";
        }
      }
    }
  } catch {
    // Avoid exposing provider responses, tokens, SQL details, or configuration.
  }

  const loginUrl = new URL("/login", origin);
  loginUrl.searchParams.set("error", failure);
  loginUrl.searchParams.set("next", nextPath);
  return redirect(loginUrl);
}
