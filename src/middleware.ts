import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const protectedPrefixes = ["/dashboard", "/onboarding", "/workout", "/workouts", "/trackers", "/nutrition", "/settings"];

function contentSecurityPolicy(nonce: string, request: NextRequest, demo = false) {
  const development = process.env.NODE_ENV !== "production";
  const script = demo
    ? `script-src 'self' 'nonce-${nonce}'`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`;
  const connections = ["'self'", "https://*.supabase.co", "wss://*.supabase.co"];
  const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (projectUrl) {
    try {
      const project = new URL(projectUrl);
      if (["https:", "http:"].includes(project.protocol)) {
        connections.push(project.origin, `${project.protocol === "https:" ? "wss:" : "ws:"}//${project.host}`);
      }
    } catch {
      // Auth handles missing/invalid configuration independently of the CSP.
    }
  }
  if (development) connections.push("ws://localhost:*", "ws://127.0.0.1:*");
  return [
    "default-src 'self'",
    script,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${connections.join(" ")}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
    ...(!development && request.nextUrl.protocol === "https:" ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

function withSecurityHeaders(response: NextResponse, policy: string) {
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

function preventSessionCaching(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
  return response;
}

function redirectWithCookies(url: URL, source: NextResponse, policy: string) {
  const redirect = NextResponse.redirect(url);
  source.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return preventSessionCaching(withSecurityHeaders(redirect, policy));
}

export async function middleware(request: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const isDemo = request.nextUrl.pathname === "/demo" || request.nextUrl.pathname.startsWith("/demo/");
  const policy = contentSecurityPolicy(nonce, request, isDemo);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);

  let response = withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }), policy);
  const isProtected = protectedPrefixes.some((prefix) =>
    request.nextUrl.pathname === prefix || request.nextUrl.pathname.startsWith(`${prefix}/`),
  );

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    if (!isProtected) return response;
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    return redirectWithCookies(loginUrl, response, policy);
  }

  let authenticated = false;
  try {
    const supabase = createServerClient(url, anonKey, {
      auth: { flowType: "pkce" },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          requestHeaders.set("cookie", request.cookies.toString());
          const previousCookies = response.cookies.getAll();
          response = preventSessionCaching(withSecurityHeaders(
            NextResponse.next({ request: { headers: requestHeaders } }), policy,
          ));
          previousCookies.forEach((cookie) => response.cookies.set(cookie));
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    });

    // Validate with Supabase Auth; cookie session claims alone cannot authorize
    // protected pages. Refresh public page visits as well to retain sessions.
    const { data: { user }, error } = await supabase.auth.getUser();
    authenticated = !error && Boolean(user);
  } catch {
    // Public pages remain reachable during an Auth outage. Protected pages
    // fail closed and never expose cached private content.
  }

  if (isProtected && !authenticated) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    return redirectWithCookies(loginUrl, response, policy);
  }

  if (authenticated || isProtected || request.nextUrl.pathname.startsWith("/auth/") || request.nextUrl.pathname.startsWith("/api/")) {
    preventSessionCaching(response);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|images/|exercises/|anatomy/|favicon.ico|icon.svg|manifest.json|sw.js).*)"],
};
