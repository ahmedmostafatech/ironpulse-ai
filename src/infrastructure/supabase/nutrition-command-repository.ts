import type { NutritionOperation, NutritionState } from "../../domains/nutrition";

type QueryResult = { data: unknown; error: unknown };
interface ReadQuery extends PromiseLike<QueryResult> {
  eq(column: string, value: string): ReadQuery;
  maybeSingle(): PromiseLike<QueryResult>;
}
/** Constructed only by the authenticated server API; contains no credentials. */
export interface NutritionCommandClient {
  from(table: string): { select(columns: string): ReadQuery };
  rpc(name: string, args: Record<string, unknown>): PromiseLike<QueryResult>;
}
export function createSupabaseNutritionCommandRepository(client: NutritionCommandClient) {
  return {
    async readReceipt(ownerUserId: string, operationId: string): Promise<{ operation: unknown; result: unknown } | undefined> {
      const response = await client.from("nutrition_operations").select("operation,result")
        .eq("owner_user_id", ownerUserId).eq("operation_id", operationId).maybeSingle();
      if (response.error) throw new Error("Nutrition receipt read failed.");
      return response.data ? response.data as { operation: unknown; result: unknown } : undefined;
    },
    async readRecord(ownerUserId: string, entityId: string): Promise<unknown | undefined> {
      const response = await client.from("nutrition_records").select("id,owner_user_id,entity_type,revision,document,updated_at")
        .eq("owner_user_id", ownerUserId).eq("id", entityId).maybeSingle();
      if (response.error) throw new Error("Nutrition record read failed.");
      if (!response.data) return undefined;
      const value = response.data as NutritionState;
      // PostgREST timestamptz output may use +00:00 rather than the canonical
      // UTC instant in the document; preserve the actual instant, not its spelling.
      return { ...value, updated_at: new Date(value.updated_at).toISOString() };
    },
    async commit(ownerUserId: string, operation: NutritionOperation, state: NutritionState | null, error: { code: string } | null = null): Promise<unknown> {
      const response = await client.rpc("commit_nutrition_operation", {
        p_owner: ownerUserId, p_operation: operation, p_state: state, p_error: error,
      });
      if (response.error) throw new Error("Nutrition operation persistence failed.");
      return response.data;
    },
  };
}
export type NutritionCommandRepository = ReturnType<typeof createSupabaseNutritionCommandRepository>;
