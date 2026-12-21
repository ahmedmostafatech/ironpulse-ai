import { z } from "zod";
import {
  constraintsSchema,
  trainingAvailabilitySchema,
  trainingEnvironmentSchema,
  trainingExperienceSchema,
  type ProfileConstraint,
} from "@/domains/goals-constraints/models";
import { profileFieldSchema, unknownProfileField, type ProfileField } from "@/domains/profile/fields";
import type { TrainingExercise, TrainingPlan, TrainingSession, TrainingUserContext } from "@/domains/training";
import type { Exercise, UserProfile } from "@/lib/ai/schemas";
import type { PlanInput } from "@/app/api/ai/_lib/schemas";
import type { AppProfile } from "@/lib/app/types";

const ageValueSchema = z.strictObject({ years: z.number().int().min(0).max(120), asOf: z.string().date().nullable() });
const familyRoleSchema = z.enum(["adult", "senior", "youth"]);
const contextSchema = z.strictObject({
  age: profileFieldSchema(ageValueSchema),
  familyRole: profileFieldSchema(familyRoleSchema),
  environment: profileFieldSchema(trainingEnvironmentSchema),
  experience: profileFieldSchema(trainingExperienceSchema),
  availability: profileFieldSchema(trainingAvailabilitySchema),
  constraints: profileFieldSchema(constraintsSchema),
});

const unknownField = () => unknownProfileField("not_provided");
const userReported = <T>(value: T): ProfileField<T> => ({
  status: "known", value, provenance: { source: "user_reported", recordedOn: null },
});

export type PlanInputPresence = Readonly<{
  familyRole?: boolean;
  experience?: boolean;
  injuries?: boolean;
  medicalNotes?: boolean;
  daysPerWeek?: boolean;
}>;

function constraintFromInput(tag: string): ProfileConstraint {
  const normalized = tag.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return {
    kind: normalized === "high_blood_pressure" ? "health_restriction" : "injury",
    description: tag,
    code: normalized,
    affectedArea: null,
    status: "active",
    evidence: { kind: "user_reported" },
  };
}

/** Maps only submitted facts. An empty equipment list stays unknown; it never means full access. */
export function trainingContextFromPlanInput(input: PlanInput, presence: PlanInputPresence = {}): TrainingUserContext {
  const roleProvided = presence.familyRole ?? true;
  const experienceProvided = presence.experience ?? input.metrics.experience !== undefined;
  const injuriesProvided = presence.injuries ?? true;
  const notesProvided = presence.medicalNotes ?? true;
  const daysProvided = presence.daysPerWeek ?? true;
  const constraints = [
    ...(injuriesProvided ? input.injuries.map(constraintFromInput) : []),
    ...(notesProvided && input.medical_notes.trim() ? [{
      kind: "other" as const,
      description: input.medical_notes.trim(),
      code: null,
      affectedArea: null,
      status: "unspecified" as const,
      evidence: { kind: "user_reported" as const },
    }] : []),
  ];
  const equipment = (input.equipment ?? []).map(value => value.trim()).filter(Boolean);
  const environment = equipment.length
    ? userReported({ kind: "custom" as const, equipment: equipment.map(value => value.toLowerCase().replace(/[\s_]+/g, "-")) })
    : unknownField();
  const availability = daysProvided
    ? userReported({ daysPerWeek: input.days_per_week, weekdays: null, preferredSessionDuration: null, schedulingPreference: null })
    : unknownField();
  const context: TrainingUserContext = {
    age: userReported({ years: input.metrics.age, asOf: null }),
    familyRole: roleProvided ? userReported(input.family_role) : unknownField(),
    environment,
    experience: experienceProvided && input.metrics.experience ? userReported(input.metrics.experience) : unknownField(),
    availability,
    constraints: injuriesProvided || notesProvided ? userReported(constraints) : unknownField(),
  };
  return contextSchema.parse(context);
}

/** Older stored plans do not carry provenance, so their profile defaults remain unknown. */
export function trainingContextFromStoredPlan(plan: unknown): TrainingUserContext {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return emptyTrainingContext();
  const profile = (plan as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) return emptyTrainingContext();
  const stored = (profile as Record<string, unknown>).training_context;
  const parsed = contextSchema.safeParse(stored);
  return parsed.success ? parsed.data : emptyTrainingContext();
}

/** Reuses the plan's submitted context and conservatively overlays newly stored legacy restrictions. */
export function trainingContextFromWorkout(plan: unknown, profile: Pick<AppProfile, "injuries" | "medical_notes"> | null): TrainingUserContext {
  const context = trainingContextFromStoredPlan(plan);
  if (!profile) return context;
  const reported = [
    ...profile.injuries.map(constraintFromInput),
    ...(profile.medical_notes.trim() ? [{
      kind: "other" as const,
      description: profile.medical_notes.trim(),
      code: null,
      affectedArea: null,
      status: "unspecified" as const,
      evidence: { kind: "user_reported" as const },
    }] : []),
  ];
  if (!reported.length) return context;
  const existing = context.constraints.status === "known" ? context.constraints.value : [];
  const unique = new Map([...existing, ...reported].map(item => [
    `${item.kind}:${item.code ?? ""}:${item.description.toLowerCase()}`,
    item,
  ]));
  return contextSchema.parse({
    ...context,
    constraints: {
      status: "known",
      value: [...unique.values()],
      provenance: { source: "legacy_import", recordedOn: null },
    },
  });
}

export function emptyTrainingContext(): TrainingUserContext {
  return {
    age: unknownField(), familyRole: unknownField(), environment: unknownField(),
    experience: unknownField(), availability: unknownField(), constraints: unknownField(),
  };
}

/** Preserves useful legacy age/role restrictions while marking defaults unconfirmed. */
export function trainingContextFromLegacyAppProfile(profile: Pick<AppProfile, "age" | "family_role" | "injuries" | "medical_notes">): TrainingUserContext {
  const reported = [
    ...profile.injuries.map(constraintFromInput),
    ...(profile.medical_notes.trim() ? [{
      kind: "other" as const,
      description: profile.medical_notes.trim(),
      code: null,
      affectedArea: null,
      status: "unspecified" as const,
      evidence: { kind: "user_reported" as const },
    }] : []),
  ];
  const legacy = <T>(value: T): ProfileField<T> => ({
    status: "known",
    value,
    provenance: { source: "legacy_import", recordedOn: null },
  });
  return contextSchema.parse({
    age: legacy({ years: profile.age, asOf: null }),
    familyRole: legacy(profile.family_role),
    environment: unknownField(),
    experience: unknownField(),
    availability: unknownField(),
    constraints: reported.length ? legacy(reported) : unknownField(),
  });
}

/** Adapts the older AI payload and keeps unavailable gym inventory unknown. */
export function trainingContextFromAiProfile(profile: UserProfile): TrainingUserContext {
  const conditions = profile.conditions.map(value => {
    const simpleCode = /^[a-z0-9_-]+$/i.test(value.trim());
    return simpleCode ? constraintFromInput(value) : {
      kind: "other" as const,
      description: value,
      code: null,
      affectedArea: null,
      status: "unspecified" as const,
      evidence: { kind: "user_reported" as const },
    };
  });
  const constraints = [
    ...profile.injuries.map(constraintFromInput),
    ...conditions,
  ];
  return contextSchema.parse({
    age: userReported({ years: profile.age, asOf: null }),
    familyRole: userReported(profile.family_role),
    environment: profile.family_role === "youth"
      ? userReported({ kind: "bodyweight_only" as const })
      : unknownField(),
    experience: userReported(profile.experience),
    availability: userReported({ daysPerWeek: profile.days_per_week, weekdays: null, preferredSessionDuration: null, schedulingPreference: null }),
    constraints: userReported(constraints),
  });
}

function metadata<T>(value: T, quality: "source" | "curated" | "inferred"): { quality: typeof quality; value: T } {
  return { quality, value };
}
function unknownMetadata(reason: "not_provided" | "unavailable" | "ambiguous" = "ambiguous") {
  return { quality: "unknown" as const, reason };
}
function uniqueKeys(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim().toLowerCase().replace(/[\s_]+/g, "-")).filter(Boolean))].sort();
}

/** Normalizes bundled metadata without converting absent fields into verified negatives. */
export function trainingExerciseFromCatalog(exercise: Exercise & { id?: string }): TrainingExercise {
  const curated = exercise.load_review_status === "curated";
  const authoredQuality = curated ? "curated" as const : "source" as const;
  const sourceEquipment = exercise.equipment.map(value => value.trim().toLowerCase());
  const equipmentUnknown = sourceEquipment.length === 0 || sourceEquipment.includes("unspecified");
  const requiredEquipment = equipmentUnknown ? unknownMetadata()
    : metadata(uniqueKeys(sourceEquipment.filter(value => !["bodyweight", "body-only", "none"].includes(value))), authoredQuality);
  const restrictions = exercise.contraindications;
  const movementRestrictions = restrictions.length === 0 ? unknownMetadata()
    : metadata([...new Set(restrictions)].sort(), curated ? "curated" as const : "inferred" as const);
  const pattern = exercise.movement_pattern?.trim();
  const secondary = exercise.secondary_muscles;
  const suitability = exercise.load_review_status === "requires_calibration"
    ? metadata("requires_calibration" as const, "curated" as const)
    : exercise.difficulty === "beginner" && exercise.load_unit === "added_kg"
      && exercise.bodyweight_multiplier_male === 0 && exercise.bodyweight_multiplier_female === 0
      ? metadata("bodyweight_technique_only" as const, "curated" as const)
      : metadata("not_suitable" as const, "curated" as const);
  return {
    id: exercise.id ?? exercise.slug,
    slug: exercise.slug,
    name: { en: exercise.name_en, ar: exercise.name_ar },
    primaryMuscle: exercise.primary_muscle ? metadata(exercise.primary_muscle, authoredQuality) : unknownMetadata("not_provided"),
    secondaryMuscles: secondary.length ? metadata([...secondary], authoredQuality) : unknownMetadata(),
    movementPattern: pattern ? metadata(pattern, curated ? "curated" as const : "inferred" as const) : unknownMetadata("not_provided"),
    category: exercise.category ? metadata(exercise.category, authoredQuality) : unknownMetadata("not_provided"),
    requiredEquipment,
    movementRestrictions,
    experienceLevel: metadata(exercise.difficulty, authoredQuality),
    youthSuitability: suitability,
    role: unknownMetadata("not_provided"),
    repetitionUnit: metadata(exercise.rep_unit, curated ? "curated" as const : "inferred" as const),
  };
}

/** A remote record without bundled metadata retains its identity but has no invented exercise facts. */
export function unknownTrainingExercise(exercise: Readonly<{ id: string; slug: string; name_en: string; name_ar?: string }>): TrainingExercise {
  return {
    id: exercise.id,
    slug: exercise.slug,
    name: { en: exercise.name_en, ar: exercise.name_ar },
    primaryMuscle: unknownMetadata("not_provided"),
    secondaryMuscles: unknownMetadata("not_provided"),
    movementPattern: unknownMetadata("not_provided"),
    category: unknownMetadata("not_provided"),
    requiredEquipment: unknownMetadata("not_provided"),
    movementRestrictions: unknownMetadata("not_provided"),
    experienceLevel: unknownMetadata("not_provided"),
    youthSuitability: unknownMetadata("not_provided"),
    role: unknownMetadata("not_provided"),
    repetitionUnit: unknownMetadata("not_provided"),
  };
}

export function trainingPlanFromEditable(plan: {
  days: readonly Readonly<{
    day: number;
    weekday?: number;
    exercises: readonly Readonly<{
      exercise_id: string;
      exercise_slug?: string;
      sets: number;
      reps_min: number;
      reps_max: number;
      rest_seconds: number;
      rep_unit?: "repetitions" | "seconds";
    }>[];
  }>[];
}): TrainingPlan {
  const sessions: TrainingSession[] = plan.days.map(day => ({
    id: String(day.day),
    weekday: typeof day.weekday === "number" ? day.weekday : null,
    exercises: day.exercises.map((exercise, index) => ({
      id: `${day.day}:${index}`,
      exerciseId: exercise.exercise_slug || exercise.exercise_id,
      prescription: {
        sets: exercise.sets,
        repetitions: { min: exercise.reps_min, max: exercise.reps_max, unit: exercise.rep_unit ?? "repetitions" },
        restSeconds: exercise.rest_seconds,
      },
    })),
  }));
  return { sessions };
}
