import {
  applyNutritionOperation, equalNutritionJson, normalizeNutritionDocument, NutritionError,
  nutritionOperationSchema, nutritionStateSchema, nutritionOperationAcceptedResultSchema, nutritionConflictResultSchema,
  type NutritionOperation, type NutritionState,
} from "../../domains/nutrition";
import type { NutritionCommandRepository } from "../../infrastructure/supabase/nutrition-command-repository";

const failed = (code: string) => ({ ok: false as const, error: { code } });

function confirmedResult(result: unknown, operation: NutritionOperation): unknown {
  if (!result || typeof result !== "object") throw new Error("Unconfirmed nutrition result.");
  const response = result as { ok?: unknown; error?: { code?: unknown } };
  if (response.ok === true) {
    const checked = nutritionOperationAcceptedResultSchema.safeParse(result);
    if (!checked.success || !equalNutritionJson(checked.data.operation, operation)
      || !equalNutritionJson(checked.data.state.document, normalizeNutritionDocument(operation.payload.document))) {
      throw new Error("Unconfirmed nutrition receipt.");
    }
    return checked.data;
  }
  if (response.ok !== false || typeof response.error?.code !== "string") throw new Error("Unconfirmed nutrition rejection.");
  if (response.error.code === "conflict") {
    const checked = nutritionConflictResultSchema.safeParse(result);
    if (!checked.success || (checked.data.state && (checked.data.state.id !== operation.entityId
      || checked.data.state.owner_user_id !== operation.ownerUserId || checked.data.state.entity_type !== operation.entityType))) {
      throw new Error("Invalid nutrition conflict.");
    }
  }
  return result;
}

/** Authenticated server orchestration. Client totals never become authoritative.
 * A locked SQL commit rechecks the read revision and command identity, closing
 * the race between this deterministic calculation and another device's write. */
export async function executeNutritionOperation(input: unknown, ownerUserId: string, repository: NutritionCommandRepository): Promise<unknown> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerUserId)) return failed("unauthenticated");
  if (input && typeof input === "object" && "ownerUserId" in input && input.ownerUserId !== ownerUserId) return failed("unauthorized");
  const parsed = nutritionOperationSchema.safeParse(input);
  if (!parsed.success) return failed("invalid_input");
  const operation = parsed.data;
  const previous = await repository.readReceipt(ownerUserId, operation.operationId);
  if (previous) {
    if (!equalNutritionJson(previous.operation, operation)) return failed("idempotency_key_reuse");
    return confirmedResult(previous.result, operation);
  }
  const raw = await repository.readRecord(ownerUserId, operation.entityId);
  let current: NutritionState | null = null;
  if (raw) {
    const checked = nutritionStateSchema.safeParse(raw);
    if (!checked.success || checked.data.owner_user_id !== ownerUserId || checked.data.id !== operation.entityId
      || !equalNutritionJson(checked.data.document, normalizeNutritionDocument(checked.data.document))) {
      throw new Error("Invalid canonical nutrition record.");
    }
    current = checked.data;
    if (current.entity_type !== operation.entityType) return failed("entity_not_found");
  }
  if ((current?.revision ?? null) !== operation.expectedRevision) {
    return confirmedResult(await repository.commit(ownerUserId, operation, null, { code: "conflict" }), operation);
  }
  let next: NutritionState;
  try {
    next = applyNutritionOperation(current, operation);
  } catch (error) {
    if (!(error instanceof NutritionError)) throw error;
    return confirmedResult(await repository.commit(ownerUserId, operation, null, { code: error.code }), operation);
  }
  return confirmedResult(await repository.commit(ownerUserId, operation, next), operation);
}
