import { z } from "zod";
import type { WorkoutPrescriptionSnapshot, WorkoutSessionState } from "./contracts";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const instant = z.string().refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const text = z.string().min(1).max(200).refine(value => value.trim().length > 0);
const name = z.object({ en: text, ar: z.string().max(200).nullable() }).strict();
const unit = z.enum(["repetitions", "seconds"]);
const loadUnit = z.enum(["kg", "kg_per_hand", "kg_assistance"]);
const load = z.object({ value: z.number().min(0).max(1000), unit: loadUnit }).strict().nullable();
const performanceFields = { load, rpe: z.number().min(1).max(10).optional(), notes: z.string().max(2000).optional() };
export const workoutPerformanceSchema = z.discriminatedUnion("unit", [
  z.object({ unit: z.literal("repetitions"), repetitions: z.number().int().min(1).max(10000), ...performanceFields }).strict(),
  z.object({ unit: z.literal("seconds"), durationSeconds: z.number().int().min(1).max(10000), ...performanceFields }).strict(),
]);
const exerciseFields = { executionId: uuid, exerciseId: text, exerciseSlug: text.nullable(), name,
  repetitionUnit: unit, loadUnit: loadUnit.nullable(), prescribedLoadKg: z.number().min(0).max(1000).nullable() };
const slot = z.object({ id: uuid, number: z.number().int().min(1) }).strict();
export const workoutPrescriptionSnapshotSchema = z.object({
  schemaVersion: z.literal(1), sessionId: uuid, sourcePlanId: uuid.nullable(), sourcePlanUpdatedAt: instant.nullable(),
  title: text, dayNumber: z.number().int().min(1).max(7), createdAt: instant,
  exercises: z.array(z.object({ ...exerciseFields, targetMuscles: z.array(text).max(100),
    sets: z.array(slot).min(1).max(20), repetitions: z.object({ min: z.number().int().min(1).max(10000),
      max: z.number().int().min(1).max(10000), unit }).strict(),
    restSeconds: z.number().int().min(0).max(3600), notes: z.string().max(2000).nullable(),
  }).strict()).min(1).max(12),
}).strict().superRefine((value, ctx) => {
  const exercises = new Set<string>(); const sets = new Set<string>();
  for (const exercise of value.exercises) {
    if (exercises.has(exercise.executionId) || exercise.repetitions.unit !== exercise.repetitionUnit
      || exercise.repetitions.max < exercise.repetitions.min) ctx.addIssue({ code: "custom", message: "Invalid exercise prescription" });
    exercises.add(exercise.executionId);
    const numbers = new Set<number>();
    for (const set of exercise.sets) {
      if (sets.has(set.id) || numbers.has(set.number)) ctx.addIssue({ code: "custom", message: "Duplicate set identity" });
      sets.add(set.id); numbers.add(set.number);
    }
  }
});
const setState = slot.extend({ status: z.enum(["pending", "completed"]), performance: workoutPerformanceSchema.nullable(),
  completedAt: instant.nullable(), lastOperationId: uuid.nullable() }).strict();
export const workoutSessionStateSchema = z.object({
  schemaVersion: z.literal(1), sessionId: uuid, revision, status: z.enum(["active", "paused", "completed", "cancelled"]),
  startedAt: instant, updatedAt: instant, pausedAt: instant.nullable(), completedAt: instant.nullable(), cancelledAt: instant.nullable(),
  exercises: z.array(z.object({ ...exerciseFields, status: z.enum(["active", "skipped"]), skipReason: z.string().max(2000).nullable(),
    lastOperationId: uuid.nullable(), sets: z.array(setState).min(1).max(20) }).strict()).min(1).max(12),
  lastOperationByKey: z.record(z.string().min(1).max(100), uuid),
}).strict().superRefine((value, ctx) => {
  if ((value.status === "paused") !== (value.pausedAt !== null)
    || (value.status === "completed") !== (value.completedAt !== null)
    || (value.status === "cancelled") !== (value.cancelledAt !== null)) ctx.addIssue({ code: "custom", message: "Invalid lifecycle timestamps" });
  const exercises = new Set<string>(); const sets = new Set<string>();
  for (const exercise of value.exercises) {
    if (exercises.has(exercise.executionId)) ctx.addIssue({ code: "custom", message: "Duplicate exercise identity" });
    exercises.add(exercise.executionId);
    const numbers = new Set<number>();
    for (const set of exercise.sets) {
      if (sets.has(set.id) || numbers.has(set.number) || (set.status === "completed") !== (set.performance !== null)
        || (set.status === "completed") !== (set.completedAt !== null)
        || (set.performance && set.performance.unit !== exercise.repetitionUnit)) ctx.addIssue({ code: "custom", message: "Invalid set state" });
      sets.add(set.id); numbers.add(set.number);
    }
  }
});
const envelope = { schemaVersion: z.literal(1), operationId: uuid, sessionId: uuid, ownerUserId: uuid, createdAt: instant };
const measuredPayload = z.object({ exerciseExecutionId: uuid, setId: uuid, performance: workoutPerformanceSchema }).strict();
export const workoutSessionOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...envelope, expectedRevision: z.null(), type: z.literal("session.create"), payload: z.object({ snapshot: workoutPrescriptionSnapshotSchema }).strict() }).strict(),
  ...(["session.pause", "session.resume", "session.complete", "session.cancel"] as const).map(type => z.object({
    ...envelope, expectedRevision: revision, type: z.literal(type), payload: z.object({}).strict(),
  }).strict()),
  z.object({ ...envelope, expectedRevision: revision, type: z.literal("set.complete"), payload: measuredPayload }).strict(),
  z.object({ ...envelope, expectedRevision: revision, type: z.literal("set.edit"), payload: measuredPayload }).strict(),
  z.object({ ...envelope, expectedRevision: revision, type: z.literal("exercise.skip"), payload: z.object({ exerciseExecutionId: uuid, reason: z.string().max(2000).nullable() }).strict() }).strict(),
  z.object({ ...envelope, expectedRevision: revision, type: z.literal("exercise.replace"), payload: z.object({ ...exerciseFields, exerciseSlug: text }).omit({ executionId: true }).extend({ exerciseExecutionId: uuid }).strict() }).strict(),
  z.object({ ...envelope, expectedRevision: revision, type: z.literal("operation.undo"), payload: z.object({ targetOperationId: uuid }).strict() }).strict(),
]);
const inverse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session_status"), status: z.enum(["active", "paused"]), pausedAt: instant.nullable() }).strict(),
  z.object({ kind: z.literal("set"), exerciseExecutionId: uuid, setId: uuid, status: z.enum(["pending", "completed"]), performance: workoutPerformanceSchema.nullable(), completedAt: instant.nullable() }).strict(),
  z.object({ kind: z.literal("exercise_status"), exerciseExecutionId: uuid, status: z.enum(["active", "skipped"]), skipReason: z.string().max(2000).nullable() }).strict(),
  z.object({ kind: z.literal("exercise_replacement"), ...exerciseFields }).omit({ executionId: true }).extend({ exerciseExecutionId: uuid }).strict(),
]);
export const workoutSessionOperationRecordSchema = z.object({ id: uuid, sessionId: uuid, ownerUserId: uuid,
  operation: workoutSessionOperationSchema, effectKey: z.string().min(1).max(100).nullable(), inverse: inverse.nullable(),
  status: z.enum(["pending", "synced", "conflict", "permanent_failure"]), undoneBy: uuid.nullable(),
}).strict().superRefine((value, ctx) => {
  if (value.id !== value.operation.operationId || value.sessionId !== value.operation.sessionId || value.ownerUserId !== value.operation.ownerUserId)
    ctx.addIssue({ code: "custom", message: "Operation identity mismatch" });
});
export const workoutOperationAcceptedResultSchema = z.object({ ok: z.literal(true), protocolVersion: z.literal(2),
  operation: workoutSessionOperationSchema, event: workoutSessionOperationRecordSchema,
  receipt: z.object({ receiptId: uuid, operationId: uuid, sessionId: uuid, ownerUserId: uuid,
    revisionBefore: revision.nullable(), resultingRevision: revision, processedAt: z.string().datetime({ offset: true }),
  }).strict(), state: workoutSessionStateSchema,
}).strict().superRefine((value, ctx) => {
  const { operation: op, receipt, event, state } = value;
  if (receipt.operationId !== op.operationId || receipt.sessionId !== op.sessionId || receipt.ownerUserId !== op.ownerUserId
    || event.id !== op.operationId || event.status !== "synced" || !equalWorkoutJson(event.operation, op)
    || state.sessionId !== op.sessionId || state.revision !== receipt.resultingRevision || receipt.revisionBefore !== op.expectedRevision
    || receipt.resultingRevision !== (op.expectedRevision === null ? 1 : op.expectedRevision + 1))
    ctx.addIssue({ code: "custom", message: "Receipt identity or revision mismatch" });
});

/** Stable structural equality; object property order is irrelevant to JSONB. */
export function equalWorkoutJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Replacement changes exercise metadata, never the pinned execution slots. */
export function workoutStateMatchesSnapshot(state: WorkoutSessionState, snapshot: WorkoutPrescriptionSnapshot): boolean {
  return state.sessionId === snapshot.sessionId && state.startedAt === snapshot.createdAt
    && state.exercises.length === snapshot.exercises.length && state.exercises.every((exercise, index) => {
      const prescribed = snapshot.exercises[index];
      return exercise.executionId === prescribed.executionId && exercise.sets.length === prescribed.sets.length
        && exercise.sets.every((set, slot) => set.id === prescribed.sets[slot].id && set.number === prescribed.sets[slot].number);
    });
}
