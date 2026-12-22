import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/server-ai";
import { executeNutritionOperation } from "@/application/nutrition/command-service";
import { createSupabaseNutritionCommandRepository, type NutritionCommandClient } from "@/infrastructure/supabase/nutrition-command-repository";
import { ApiError, jsonResponse, readJsonBody, validateRequestOrigin } from "../../ai/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    validateRequestOrigin(request);
    const body = await readJsonBody(request, 512 * 1024);
    const client = await createClient();
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) throw new ApiError(401, "unauthenticated", "Sign in to synchronize nutrition.");
    const result = await executeNutritionOperation(body, data.user.id,
      createSupabaseNutritionCommandRepository(createAdminClient() as unknown as NutritionCommandClient));
    const response = result as { ok: boolean; error?: { code: string } };
    const code = response.error?.code;
    const status = response.ok ? 200 : code === "unauthenticated" ? 401 : code === "unauthorized" ? 403
      : code === "entity_not_found" ? 404 : ["conflict", "idempotency_key_reuse"].includes(code ?? "") ? 409
        : ["persistence_failure", "constraint_failure"].includes(code ?? "") ? 503 : code === "invalid_input" ? 400 : 422;
    return jsonResponse(result, status);
  } catch (error) {
    if (error instanceof ApiError) return jsonResponse({ ok: false, error: { code: error.code, message: error.message } }, error.status);
    return jsonResponse({ ok: false, error: { code: "persistence_failure", message: "The nutrition result could not be confirmed. Retry the same operation." } }, 503);
  }
}
