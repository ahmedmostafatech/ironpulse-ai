import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/server-ai";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
    readonly diagnostic?: { stage: string; httpStatus?: number; upstreamStatus?: unknown; databaseCode?: unknown },
  ) {
    super(message);
  }
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit) {
  const response = NextResponse.json(body, { status, headers: extraHeaders });
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  response.headers.set("Vary", "Cookie");
  return response;
}

export function errorResponse(error: unknown, stage?: string, route?: "coach" | "generate-plan") {
  const known = error instanceof ApiError;
  const status = known ? error.status : 500;
  if (stage || (known && error.diagnostic)) {
    const diagnostic = known ? error.diagnostic : undefined;
    // Never log error messages, bodies, prompts, validation values or user IDs.
    const upstreamStatuses = ["OK", "CANCELLED", "UNKNOWN", "INVALID_ARGUMENT", "DEADLINE_EXCEEDED", "NOT_FOUND", "ALREADY_EXISTS",
      "PERMISSION_DENIED", "UNAUTHENTICATED", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE", "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS"];
    console.error(route === "coach" ? "[ai-coach] failed" : "[ai] request failed", {
      stage: diagnostic?.stage ?? stage,
      code: known ? error.code : "internal_error",
      ...(route === "coach" && { status }),
      httpStatus: diagnostic?.httpStatus,
      upstreamStatus: typeof diagnostic?.upstreamStatus === "string" && upstreamStatuses.includes(diagnostic.upstreamStatus) ? diagnostic.upstreamStatus : undefined,
      databaseCode: typeof diagnostic?.databaseCode === "string" && /^(?:[A-Z0-9]{5}|PGRST\d{3})$/.test(diagnostic.databaseCode) ? diagnostic.databaseCode : undefined,
    });
  }
  return jsonResponse({
    error: {
      code: known ? error.code : "internal_error",
      message: known ? error.message : "The request could not be completed. Please try again.",
    },
  }, status, known && error.retryAfter !== undefined
    ? { "Retry-After": String(error.retryAfter) }
    : undefined);
}

/** Cookie-authenticated mutations only accept same-origin JSON requests. */
export function validateRequestOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site" || (origin && origin !== new URL(request.url).origin)) {
    throw new ApiError(403, "origin_not_allowed", "This request origin is not allowed.");
  }
}

export async function readJsonBody(request: Request, maxBytes = 16_384): Promise<unknown> {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new ApiError(415, "unsupported_media_type", "Send the request as application/json.");
  }
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) {
    throw new ApiError(413, "request_too_large", "The request body is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "invalid_json", "A JSON request body is required.");
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, "request_too_large", "The request body is too large.");
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body) as unknown;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalid_json", "The request body must contain valid JSON.");
  } finally {
    reader.releaseLock();
  }
}

export async function authenticatedContext(scope: "generate-plan" | "coach", signal?: AbortSignal) {
  let supabase: Awaited<ReturnType<typeof createClient>>;
  let admin: ReturnType<typeof createAdminClient>;
  try {
    supabase = await createClient();
  } catch {
    throw new ApiError(503, "service_unavailable", "Authentication is not configured.");
  }
  let userId: string;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw new ApiError(401, "unauthorized", "Sign in to use AI coaching.");
    userId = data.user.id;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "authentication_unavailable", "Authentication is temporarily unavailable.");
  }
  try {
    admin = createAdminClient();
  } catch {
    const code = !(process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim())
      ? "supabase_url_missing" : !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
        ? "supabase_service_key_missing" : "supabase_config_invalid";
    throw new ApiError(503, code, "AI coaching is not configured.", undefined, { stage: "supabase_configuration" });
  }
  const { data, error } = await admin.rpc("consume_ai_rate_limit", {
    p_user_id: userId,
    p_scope: scope,
    p_limit: scope === "generate-plan" ? 5 : 30,
    p_window_seconds: 3600,
  }).abortSignal(AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]));
  const limit = Array.isArray(data) ? data[0] : null;
  if (error || !limit || typeof limit.allowed !== "boolean"
    || !Number.isFinite(limit.retry_after_seconds)) {
    throw new ApiError(503, "rate_limit_unavailable", "AI coaching is temporarily unavailable.", undefined,
      { stage: "rate_limit_query", databaseCode: error?.code });
  }
  if (!limit.allowed) {
    throw new ApiError(429, "rate_limited", "Too many requests. Please try again later.",
      Math.max(1, Math.ceil(limit.retry_after_seconds)));
  }
  return { supabase, admin, userId };
}
