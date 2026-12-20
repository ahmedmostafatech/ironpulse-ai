import { z } from "zod";

// UUIDs cross a boundary once; lower case provides one stable textual representation.
// These brands are compile-time distinctions, not authorization evidence.
const uuidSchema = z.uuid().transform((value) => value.toLowerCase());

export const userIdSchema = uuidSchema.brand<"UserId">();
export const entityIdSchema = uuidSchema.brand<"EntityId">();
export const planIdSchema = uuidSchema.brand<"PlanId">();
export const sessionIdSchema = uuidSchema.brand<"SessionId">();
export const mutationIdSchema = uuidSchema.brand<"MutationId">();

/** Canonical bundled-catalog key. A remote exercise UUID is an adapter mapping, not this ID. */
export const exerciseIdSchema = z.string()
  .max(200)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .brand<"ExerciseId">();

export type UserId = z.infer<typeof userIdSchema>;
export type EntityId = z.infer<typeof entityIdSchema>;
export type PlanId = z.infer<typeof planIdSchema>;
export type ExerciseId = z.infer<typeof exerciseIdSchema>;
export type SessionId = z.infer<typeof sessionIdSchema>;
export type MutationId = z.infer<typeof mutationIdSchema>;
