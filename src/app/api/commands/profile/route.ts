import { createClient } from "@/lib/supabase/server";
import { executeProfileUpdateCommand } from "@/application/commands";
import { createSupabaseProfileCommandRepository } from "@/infrastructure/supabase/profile-command-repository";
import { readCanonicalProfile, readProfileCommandReceipt } from "@/infrastructure/supabase/profile-command-reads";
import { mutationIdSchema, userIdSchema } from "@/core/contracts";
import { jsonResponse, readJsonBody, validateRequestOrigin, ApiError } from "../../ai/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authenticatedClient() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new ApiError(401, "unauthenticated", "Sign in to access your profile commands.");
  const owner = userIdSchema.parse(data.user.id);
  return { supabase, owner };
}

function failedResponse(error: unknown) {
  if (error instanceof ApiError) return jsonResponse({ ok: false, error: { code: error.code, message: error.message } }, error.status);
  return jsonResponse({ ok: false, error: { code: "persistence_failure", message: "The command outcome could not be confirmed. Retry using the same command ID and data." } }, 503);
}

function statusFor(code: string): number {
  switch (code) {
    case "invalid_input": return 400;
    case "unauthenticated": return 401;
    case "unauthorized": return 403;
    case "conflict":
    case "idempotency_key_reuse": return 409;
    case "revision_exhausted": return 409;
    case "profile_not_found": return 404;
    case "constraint_failure": return 422;
    case "persistence_failure": return 503;
    default: return 500;
  }
}

export async function POST(request: Request) {
  try {
    validateRequestOrigin(request);
    const body = await readJsonBody(request, 128 * 1024);
    const { supabase, owner } = await authenticatedClient();

    const result = await executeProfileUpdateCommand(
      body,
      { authenticatedUserId: owner },
      createSupabaseProfileCommandRepository(supabase),
    );
    return jsonResponse(result, result.ok ? 200 : statusFor(result.error.code));
  } catch (error) {
    return failedResponse(error);
  }
}

/** Read the canonical baseline, or recover the exact outcome of one command. */
export async function GET(request: Request) {
  try {
    const { supabase, owner } = await authenticatedClient();
    const query = new URL(request.url).searchParams;
    if (query.has("commandId")) {
      const id = mutationIdSchema.safeParse(query.get("commandId"));
      if (!id.success) throw new ApiError(400, "invalid_input", "Supply a command UUID.");
      const result = await readProfileCommandReceipt(supabase, owner, id.data);
      if (!result) throw new ApiError(404, "receipt_not_found", "The command receipt was not found.");
      return jsonResponse(result, result.ok ? 200 : statusFor(result.error.code));
    }
    const state = await readCanonicalProfile(supabase, owner);
    if (!state) throw new ApiError(404, "profile_not_found", "The profile does not exist.");
    return jsonResponse({ ok: true, value: state });
  } catch (error) {
    return failedResponse(error);
  }
}
