import { z } from "zod";
import {
  entityIdSchema, instantSchema, mutationIdSchema, revisionSchema, userIdSchema,
  type Instant, type MutationId, type Revision, type UserId,
} from "../../core/contracts";
import { createUserProfile } from "../../domains/profile";

/** Deliberately one operation: patch the canonical display name, preserving other fields. */
export const profileUpdateCommandSchema = z.strictObject({
  schemaVersion: z.literal(1),
  commandId: mutationIdSchema,
  commandType: z.literal("profile.update-display-name"),
  userId: userIdSchema.optional(),
  expectedRevision: revisionSchema.nullable(),
  createdAt: instantSchema,
  payload: z.strictObject({ displayName: z.string() }),
});
export type ProfileUpdateCommand = z.infer<typeof profileUpdateCommandSchema>;

export const profileReceiptSchema = z.strictObject({
  receiptId: entityIdSchema,
  commandId: mutationIdSchema,
  userId: userIdSchema,
  commandType: z.literal("profile.update-display-name"),
  outcome: z.enum(["applied", "conflict", "rejected"]),
  resultingRevision: revisionSchema.nullable(),
  commandCreatedAt: instantSchema,
  processedAt: instantSchema,
});
export type ProfileUpdateReceipt = z.infer<typeof profileReceiptSchema>;

export type CommandErrorCode =
  | "invalid_input" | "unauthenticated" | "unauthorized" | "conflict"
  | "idempotency_key_reuse" | "profile_not_found" | "revision_exhausted"
  | "constraint_failure" | "persistence_failure";

export interface CommandError {
  readonly code: CommandErrorCode;
  readonly message: string;
  readonly details?: {
    readonly entityId: UserId;
    readonly expectedRevision: Revision | null;
    readonly currentRevision: Revision | null;
  };
}

export type ProfileCommandResult =
  | { readonly ok: true; readonly value: { readonly receipt: ProfileUpdateReceipt } }
  | { readonly ok: false; readonly error: CommandError; readonly receipt?: ProfileUpdateReceipt };

/** The adapter implements the complete database transaction, never read-then-write. */
export interface ProfileCommandRepository {
  executeProfileUpdate(command: ProfileUpdateCommand, authenticatedUserId: UserId): Promise<ProfileCommandResult>;
}

export function commandFailure(code: CommandErrorCode, message: string): ProfileCommandResult {
  return { ok: false, error: { code, message } };
}

export async function executeProfileUpdateCommand(
  input: unknown,
  auth: { readonly authenticatedUserId: UserId | null },
  repository: ProfileCommandRepository,
): Promise<ProfileCommandResult> {
  if (!auth.authenticatedUserId) return commandFailure("unauthenticated", "Sign in to update your profile.");
  const parsed = profileUpdateCommandSchema.safeParse(input);
  if (!parsed.success) return commandFailure("invalid_input", "Supply a supported command with a UUID, timestamp, explicit expectedRevision, and displayName.");
  const command = parsed.data;
  if (command.userId && command.userId !== auth.authenticatedUserId) {
    return commandFailure("unauthorized", "The supplied owner does not match the authenticated account.");
  }

  // Reuse Phase 1 validation and normalization; no separate display-name rule.
  // The observation date remains unknown instead of becoming a record timestamp.
  const profile = createUserProfile({
    userId: auth.authenticatedUserId,
    personal: { displayName: { status: "known", value: command.payload.displayName,
      provenance: { source: "user_reported", recordedOn: null } } },
  });
  if (!profile.ok || profile.value.personal.displayName.status !== "known") {
    return commandFailure("invalid_input", "Supply a nonempty display name of at most 200 characters.");
  }
  const normalized: ProfileUpdateCommand = {
    ...command, userId: auth.authenticatedUserId,
    payload: { displayName: profile.value.personal.displayName.value },
  };
  try {
    return await repository.executeProfileUpdate(normalized, auth.authenticatedUserId);
  } catch {
    // Commit may have succeeded when a response was lost. Reuse the same ID to
    // establish the outcome; never claim rollback or auto-retry here.
    return commandFailure("persistence_failure", "The outcome could not be confirmed. Retry the same command ID and command data.");
  }
}

export type { Instant, MutationId };
