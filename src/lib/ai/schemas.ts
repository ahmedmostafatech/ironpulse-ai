import { z } from "zod";

export const muscleSchema = z.enum([
  "Chest", "Back", "Shoulders", "Biceps", "Triceps", "Quads", "Hamstrings",
  "Glutes", "Calves", "Core",
]);
export const injuryTagSchema = z.enum([
  "lower_back", "knee_pain", "shoulder_impingement", "elbow_pain", "wrist_pain",
  "hip_pain", "ankle_achilles", "balance_limitations",
]);
export const loadUnitSchema = z.enum([
  "total_external_kg", "per_hand_kg", "added_kg", "assistance_kg",
]);
export const repUnitSchema = z.enum(["repetitions", "seconds"]);
const text = z.string().trim().min(1).max(12000);
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const exerciseSchema = z.object({
  slug,
  name_en: text,
  name_ar: text,
  primary_muscle: muscleSchema,
  secondary_muscles: z.array(muscleSchema).max(9),
  equipment: z.array(text).max(10),
  movement_pattern: text,
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
  contraindications: z.array(injuryTagSchema).max(8),
  safe_alternatives: z.array(slug).max(10),
  cues_ar: z.tuple([text, text, text]),
  bodyweight_multiplier_male: z.number().min(0).max(2),
  bodyweight_multiplier_female: z.number().min(0).max(2),
  load_unit: loadUnitSchema,
  load_increment_kg: z.number().positive().max(20),
  rep_unit: repUnitSchema,
  instructions_en: text.optional(),
  instructions_ar: text.optional(),
  image_urls: z.array(z.string().regex(/^\/exercises\/[a-z0-9]+(?:-[a-z0-9]+)*\/[01]\.jpg$/)).max(2).optional(),
  primary_muscle_ar: text.optional(),
  secondary_muscles_ar: z.array(text).optional(),
  equipment_ar: z.array(text).optional(),
  source_id: text.optional(),
  source: text.optional(),
  force: text.nullable().optional(),
  mechanic: text.nullable().optional(),
  category: text.optional(),
  source_primary_muscles: z.array(text).optional(),
  source_secondary_muscles: z.array(text).optional(),
  media_status: text.optional(),
  translation_status: text.optional(),
  load_review_status: z.enum(["curated", "requires_calibration"]).optional(),
}).passthrough();
export const exerciseCatalogSchema = z.array(exerciseSchema).min(870).superRefine((items, ctx) => {
  const slugs = new Set(items.map((item) => item.slug));
  if (slugs.size !== items.length) ctx.addIssue({ code: "custom", message: "Duplicate exercise slug" });
  for (const [i, item] of items.entries()) {
    if (item.safe_alternatives.some((s) => !slugs.has(s) || s === item.slug)) {
      ctx.addIssue({ code: "custom", path: [i, "safe_alternatives"], message: "Unknown or self alternative" });
    }
  }
  for (const muscle of muscleSchema.options) {
    if (!items.some((item) => item.primary_muscle === muscle)) {
      ctx.addIssue({ code: "custom", message: `Missing muscle group: ${muscle}` });
    }
  }
});

// Metadata may include source-specific fields; model OUTPUT schemas below are strict.
export const researchChunkSchema = z.object({
  id: slug,
  title: text,
  authors_or_org: text,
  year: z.number().int().min(1900).max(2100),
  topic: text,
  evidence_level: text,
  content_en: text,
  content_ar: text,
  citation_label: text,
  source_url: z.url().nullable().optional(),
  applies_to: z.array(text).max(30),
}).passthrough();

export const profileSchema = z.strictObject({
  age: z.number().int().min(8).max(110),
  height_cm: z.number().min(80).max(250),
  weight_kg: z.number().min(20).max(350),
  sex_for_load_estimate: z.enum(["male", "female", "unspecified"]),
  goal: z.enum(["hypertrophy", "strength", "general_fitness"]),
  days_per_week: z.number().int().min(1).max(6),
  experience: z.enum(["beginner", "intermediate"]),
  family_role: z.enum(["adult", "senior", "youth"]),
  injuries: z.array(injuryTagSchema).max(8),
  conditions: z.array(text).max(20),
  red_flags: z.array(z.enum([
    "chest_pain", "syncope", "progressive_weakness", "bowel_bladder_changes",
    "saddle_numbness", "acute_trauma", "fever",
  ])).max(7),
  language: z.enum(["en", "ar"]),
}).superRefine((profile, ctx) => {
  if ((profile.age < 18) !== (profile.family_role === "youth")) {
    ctx.addIssue({ code: "custom", path: ["family_role"], message: "Under 18 requires youth role; adults cannot use youth role" });
  }
});

export const citationSchema = z.strictObject({ chunk_id: slug, citation_label: text });
export const routineExerciseSchema = z.strictObject({
  exercise_slug: slug,
  sets: z.number().int().min(1).max(6),
  rep_range: z.strictObject({
    min: z.number().int().min(1).max(120),
    max: z.number().int().min(1).max(120),
    unit: repUnitSchema,
  }),
  rpe: z.number().min(4).max(9),
  rir: z.number().min(1).max(6),
  rest_seconds: z.number().int().min(30).max(300),
  starting_weight_kg: z.number().min(0).max(500),
  load_unit: loadUnitSchema,
  load_status: z.enum(["heuristic_estimate", "bodyweight_only", "requires_calibration"]),
  coaching_notes: text,
  progression_rule: text,
  safety_citations: z.array(citationSchema).min(1).max(12),
});

// Deliberately no coercion/defaults: callers must handle safeParse failures.
export const routineOutputSchema = z.strictObject({
  status: z.enum(["ready", "requires_professional_review"]),
  title: text,
  weekly_split: z.array(z.strictObject({
    day_index: z.number().int().min(1).max(7),
    label: text,
    warmup: text,
    exercises: z.array(routineExerciseSchema).min(1).max(12),
  })).max(6),
  safety_notes: z.array(text).min(1).max(20),
  supporting_evidence: z.array(citationSchema).max(30),
});

export const coachOutputSchema = z.strictObject({
  status: z.enum(["answered", "insufficient_evidence", "requires_professional_review"]),
  recommendation: text,
  why_it_fits_your_profile: text,
  supporting_evidence: z.array(citationSchema).max(30),
  safety_notes: z.array(text).max(20),
});

export type UserProfile = z.infer<typeof profileSchema>;
export type Exercise = z.infer<typeof exerciseSchema>;
export type ResearchChunk = z.infer<typeof researchChunkSchema>;
export type RoutineOutput = z.infer<typeof routineOutputSchema>;
export type CoachOutput = z.infer<typeof coachOutputSchema>;
export type Citation = z.infer<typeof citationSchema>;

/** JSON only: reject markdown fences, trailing prose, and oversized responses. */
export function parseModelJson(input: string): unknown {
  if (input.length > 150000) throw new Error("AI response exceeds the size limit");
  try { return JSON.parse(input) as unknown; }
  catch { throw new Error("AI response is not valid JSON"); }
}

export const routineJsonSchema = z.toJSONSchema(routineOutputSchema, { target: "draft-7" });
export const coachJsonSchema = z.toJSONSchema(coachOutputSchema, { target: "draft-7" });
