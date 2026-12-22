import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/server-ai";
import { executeWorkoutSessionOperation } from "@/application/workout-sessions/command-service";
import { createSupabaseWorkoutCommandRepository, type WorkoutCommandClient } from "@/infrastructure/supabase/workout-command-repository";
import { ApiError, jsonResponse, readJsonBody, validateRequestOrigin } from "../../ai/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    validateRequestOrigin(request);
    const body = await readJsonBody(request, 256 * 1024);
    const client = await createClient();
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) throw new ApiError(401, "unauthenticated", "Sign in to synchronize workouts.");
    // The existing server-only factory reads an unprefixed service credential.
    // Construct it only after verifying the caller; identity comes from getUser.
    const result = await executeWorkoutSessionOperation(body, data.user.id,
      createSupabaseWorkoutCommandRepository(createAdminClient() as unknown as WorkoutCommandClient));
    const response = result as { ok: boolean; error?: { code: string } };
    const code = response.error?.code;
    const status = response.ok ? 200 : code === "unauthenticated" ? 401 : code === "unauthorized" ? 403
      : code === "session_not_found" ? 404 : ["conflict", "idempotency_key_reuse", "revision_conflict"].includes(code ?? "") ? 409
        : ["persistence_failure", "constraint_failure"].includes(code ?? "") ? 503 : 422;
    return jsonResponse(result, code === "invalid_input" ? 400 : status);
  } catch (error) {
    if (error instanceof ApiError) return jsonResponse({ ok: false, error: { code: error.code, message: error.message } }, error.status);
    return jsonResponse({ ok: false, error: { code: "persistence_failure", message: "The workout result could not be confirmed. Retry the same operation." } }, 503);
  }
}
