import { z } from "zod";
import { calendarDateSchema } from "../../core/contracts";

export const profileProvenanceSchema = z.strictObject({
  source: z.enum(["user_reported", "legacy_import"]),
  // The observation date must be supplied; a record update is not an observation.
  recordedOn: calendarDateSchema.nullable(),
});

export function profileFieldSchema<T extends z.ZodType>(valueSchema: T) {
  return z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("known"),
      value: valueSchema,
      provenance: profileProvenanceSchema,
    }),
    z.strictObject({
      status: z.literal("unknown"),
      reason: z.enum(["not_provided", "legacy_unconfirmed", "unusable_legacy_value"]),
    }),
  ]);
}

export type ProfileProvenance = z.infer<typeof profileProvenanceSchema>;
export type UnknownProfileField = {
  status: "unknown";
  reason: "not_provided" | "legacy_unconfirmed" | "unusable_legacy_value";
};
export type ProfileField<T> =
  | { status: "known"; value: T; provenance: ProfileProvenance }
  | UnknownProfileField;

export function unknownProfileField(reason: UnknownProfileField["reason"] = "not_provided"): UnknownProfileField {
  return { status: "unknown", reason };
}
