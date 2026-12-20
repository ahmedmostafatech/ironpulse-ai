import { z } from "zod";
import { revisionSchema, userIdSchema } from "../../core/contracts";
import {
  commandFailure, profileReceiptSchema,
  type ProfileCommandRepository, type ProfileCommandResult,
} from "../../application/commands/profile-command";

export type SupabaseRpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

const errorSchema = z.strictObject({
  code: z.enum(["invalid_input", "unauthenticated", "unauthorized", "conflict", "idempotency_key_reuse",
    "profile_not_found", "revision_exhausted", "constraint_failure", "persistence_failure"]),
  message: z.string().max(300),
  details: z.strictObject({ entityId: userIdSchema, expectedRevision: revisionSchema.nullable(),
    currentRevision: revisionSchema.nullable() }).optional(),
});
export const profileCommandResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), value: z.strictObject({ receipt: profileReceiptSchema }) }),
  z.strictObject({ ok: z.literal(false), error: errorSchema, receipt: profileReceiptSchema.optional() }),
]);

export function createSupabaseProfileCommandRepository(client: SupabaseRpcClient): ProfileCommandRepository {
  return {
    async executeProfileUpdate(command, authenticatedUserId): Promise<ProfileCommandResult> {
      const response = await client.rpc("apply_profile_command", {
        p_command_id: command.commandId,
        p_command_type: command.commandType,
        p_expected_revision: command.expectedRevision,
        p_created_at: command.createdAt,
        p_schema_version: command.schemaVersion,
        p_payload: command.payload,
      });
      if (response.error) throw new Error("Profile command persistence failed.");
      const result = profileCommandResultSchema.parse(response.data);
      const receipt = result.ok ? result.value.receipt : result.receipt;
      if (receipt && (receipt.userId !== authenticatedUserId || receipt.commandId !== command.commandId
        || receipt.commandType !== command.commandType || receipt.commandCreatedAt !== command.createdAt)) {
        throw new Error("Unexpected command receipt identity.");
      }
      if (!result.ok && result.error.details?.entityId && result.error.details.entityId !== authenticatedUserId) {
        throw new Error("Unexpected conflict owner.");
      }
      if (result.ok && receipt?.outcome !== "applied") return commandFailure("persistence_failure", "The command receipt is inconsistent.");
      return result;
    },
  };
}
