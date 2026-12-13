import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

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
  // Stay on the host that owns the browser's PKCE verifier and session cookies.
  const origin = request.nextUrl.origin;
  const nextPath = safeNextPath(request.nextUrl.searchParams.get("next"), origin);
  const code = request.nextUrl.searchParams.get("code");
  const loginUrl = new URL("/login", origin);
  loginUrl.searchParams.set("next", nextPath);
  if (!code && !request.nextUrl.searchParams.has("error")) return redirect(loginUrl);

  let failure = "oauth_callback";
  let stage = "provider";

  try {
    if (request.nextUrl.searchParams.has("error")) {
      throw {
        name: "OAuthProviderError",
        code: request.nextUrl.searchParams.get("error_code") ?? request.nextUrl.searchParams.get("error"),
        message: request.nextUrl.searchParams.get("error_description") ?? "Google authorization failed.",
      };
    }
    stage = "code_validation";
    if (!code || code.length > 4096) throw new Error("Missing or invalid OAuth authorization code.");
    stage = "client_configuration";
    const supabase = await createClient();
    stage = "code_exchange";
    const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
    if (exchangeError) throw exchangeError;

    stage = "user_lookup";
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!user) throw new Error("No authenticated user after OAuth code exchange.");

    failure = "profile_setup";
    stage = "profile_setup";
    // Concurrent first callbacks are safe, and later sign-ins never reset
    // the athlete's profile preferences or manually edited display name.
    const { error: profileError } = await supabase.from("profiles").upsert({
      user_id: user.id,
      display_name: metadataText(user.user_metadata?.full_name, 200)
        ?? metadataText(user.user_metadata?.name, 200)
        ?? "Athlete",
      avatar_url: avatarUrl(user.user_metadata?.avatar_url ?? user.user_metadata?.picture),
    }, { onConflict: "user_id", ignoreDuplicates: true });
    if (profileError) throw profileError;

    stage = "profile_lookup";
    const { data: profile, error: profileReadError } = await supabase.from("profiles").select("preferences")
      .eq("user_id", user.id).maybeSingle();
    if (profileReadError) throw profileReadError;
    if (!profile) throw new Error("The authenticated user's profile could not be loaded.");
    const completed = profile.preferences?.onboarding_completed === true;
    return redirect(new URL(completed ? nextPath : "/onboarding", origin));
  } catch (error) {
    // Log diagnostic fields only, never the callback URL, code, tokens or user data.
    const details = error && typeof error === "object" ? error as Record<string, unknown> : {};
    console.error("[auth/callback] Google sign-in failed", {
      stage,
      name: metadataText(details.name, 100),
      message: metadataText(details.message, 500) ?? "Unknown OAuth callback error.",
      code: metadataText(details.code, 100),
      status: typeof details.status === "number" ? details.status : undefined,
    });
  }

  const attempt = crypto.randomUUID();
  loginUrl.searchParams.set("error", failure);
  loginUrl.searchParams.set("attempt", attempt);
  const response = redirect(loginUrl);
  response.cookies.set("ironpulse-oauth-error", attempt, {
    httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "lax", path: "/login", maxAge: 60,
  });
  return response;
}
