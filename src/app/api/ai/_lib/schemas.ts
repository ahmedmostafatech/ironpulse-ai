import { z } from "zod";

const shortText = z.string().trim().min(1).max(200);

export const generatePlanInput = z.object({
  metrics: z.object({
    age: z.number().int().min(8).max(110),
    height_cm: z.number().min(80).max(250),
    weight_kg: z.number().min(20).max(350),
    experience: z.enum(["beginner", "intermediate", "advanced"]).optional(),
    sex: z.enum(["female", "male", "unspecified"]).optional(),
  }).strict(),
  goal: z.enum(["muscle_gain", "fat_loss", "strength", "general_fitness"]),
  family_role: z.enum(["adult", "senior", "youth"]).default("adult"),
  injuries: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  medical_notes: z.string().trim().max(2_000).default(""),
  equipment: z.array(shortText).max(20).nullable().optional(),
  days_per_week: z.number().int().min(1).max(6).default(3),
  session_minutes: z.number().int().min(15).max(120).optional(),
  language: z.enum(["en", "ar"]).default("en"),
}).strict().superRefine((input, context) => {
  if ((input.metrics.age < 18) !== (input.family_role === "youth")) {
    context.addIssue({ code: "custom", path: ["family_role"], message: "Under 18 requires a youth profile; adults must use an adult or senior profile." });
  }
  if (input.family_role === "youth" && input.days_per_week > 3) {
    context.addIssue({ code: "custom", path: ["days_per_week"], message: "Youth plans support at most three nonconsecutive strength sessions." });
  }
  if (input.family_role === "youth" && input.goal === "fat_loss") {
    context.addIssue({ code: "custom", path: ["goal"], message: "Youth plans support growth and technique rather than a weight-loss prescription." });
  }
});

export const coachInput = z.object({
  question: z.string().trim().min(3).max(2_000),
  language: z.enum(["en", "ar"]).default("ar"),
  history: z.array(z.discriminatedUnion("role", [
    z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(2_000) }).strict(),
    z.object({ role: z.literal("assistant"), content: z.string().trim().min(1).max(8_000) }).strict(),
  ])).max(10).default([]),
}).strict();

export const generatedPlan = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(2_000),
  days: z.array(z.object({
    day: z.number().int().min(1).max(7),
    name: shortText,
    exercises: z.array(z.object({
      exercise_id: z.string().uuid(),
      sets: z.number().int().min(1).max(8),
      reps_min: z.number().int().min(1).max(50),
      reps_max: z.number().int().min(1).max(50),
      rest_seconds: z.number().int().min(15).max(300),
      notes: z.string().trim().max(600),
    }).strict()).min(1).max(12),
  }).strict()).min(1).max(7),
  notes: z.array(z.string().trim().min(1).max(600)).max(12),
  source_ids: z.array(z.string().uuid()).min(1).max(8),
}).strict();

function normalizeCoachAnswer(answer: string) {
  // Keep numbers in the prose (weights, sets, etc.) exactly as written.
  return answer.normalize("NFC").replace(/[\u064B-\u065F\u0670]/gu, "")
    .replace(/\[\s*([0-9٠-٩]+)\s*\]/gu, (_, digits: string) =>
      `[${digits.replace(/[٠-٩]/gu, digit => String(digit.charCodeAt(0) - 0x0660))}]`);
}

export const generatedCoachAnswer = z.object({
  answer: z.string().transform(normalizeCoachAnswer).pipe(z.string().trim().min(1).max(8_000)),
  source_ids: z.array(z.string().uuid()).max(6),
}).strict();

const ragDocument = z.object({
  id: z.string().uuid(),
  title: z.string().max(1_000),
  content: z.string().max(100_000),
  source: z.string().max(2_000),
  source_url: z.string().nullable(),
  similarity: z.number().finite().optional(),
}).passthrough();

const curatedRagDocument = z.object({
  id: z.string().uuid(),
  title: z.string().max(1_000),
  content_en: z.string().max(100_000),
  content_ar: z.string().max(100_000).nullable(),
  citation_label: z.string().max(2_000).nullable(),
  authors_or_org: z.string().max(2_000).nullable(),
  source_url: z.string().nullable(),
  similarity: z.number().finite().optional(),
}).passthrough().transform((document) => ({
  id: document.id,
  title: document.title,
  content: `${document.content_en}\n${document.content_ar ?? ""}`,
  source: document.citation_label ?? document.authors_or_org ?? document.title,
  source_url: document.source_url,
  similarity: document.similarity,
}));

export const ragDocuments = z.array(z.union([ragDocument, curatedRagDocument])).max(8);

export const exerciseCatalog = z.array(z.object({
  id: z.string().uuid(),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  name_en: z.string().max(500),
  name_ar: z.string().max(500),
  target_muscles: z.array(z.string()),
  contraindications: z.array(z.string()),
  equipment: z.array(z.string()),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
}).strict()).max(1_500);

export type PlanInput = z.infer<typeof generatePlanInput>;
export type RagDocument = z.infer<typeof ragDocuments>[number];

export const planResponseSchema = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    summary: { type: "STRING" },
    days: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          day: { type: "INTEGER" },
          name: { type: "STRING" },
          exercises: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                exercise_id: { type: "STRING" },
                sets: { type: "INTEGER" },
                reps_min: { type: "INTEGER" },
                reps_max: { type: "INTEGER" },
                rest_seconds: { type: "INTEGER" },
                notes: { type: "STRING" },
              },
              required: ["exercise_id", "sets", "reps_min", "reps_max", "rest_seconds", "notes"],
            },
          },
        },
        required: ["day", "name", "exercises"],
      },
    },
    notes: { type: "ARRAY", items: { type: "STRING" } },
    source_ids: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["title", "summary", "days", "notes", "source_ids"],
};

export const coachResponseSchema = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING" },
    source_ids: {
      type: "ARRAY", items: { type: "STRING" },
      description: "Distinct retrieved document IDs in citation order. Return [] when no document is cited.",
    },
  },
  required: ["answer", "source_ids"],
};
