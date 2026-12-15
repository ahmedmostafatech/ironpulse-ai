import type { createClient } from "@/lib/supabase/server";
import { ApiError } from "../_lib/http";

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function rows(value: unknown, count: number) {
  return Array.isArray(value) ? value.slice(0, count).filter(record) : [];
}

function text(value: unknown, length = 200) {
  return typeof value === "string" ? value.slice(0, length) : undefined;
}

function tags(value: unknown) {
  return Array.isArray(value) ? value.slice(0, 20).map(item => text(item, 500)).filter(Boolean) : [];
}

function numeric(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// The plan also contains a profile snapshot, free-text notes, citations and IDs.
// Forward only the current routine and targets to Gemini.
function planSummary(row: { title: unknown; goal: unknown; plan: unknown } | undefined) {
  if (!row || !record(row.plan)) return null;
  const nutrition = row.plan.nutrition;
  return {
    title: text(row.title),
    goal: text(row.goal),
    nutrition: record(nutrition) ? {
      calories: numeric(nutrition.calories), protein_g: numeric(nutrition.protein_g),
    } : undefined,
    days: rows(row.plan.days, 7).map(day => ({
      day: numeric(day.day), weekday: numeric(day.weekday), name: text(day.name),
      exercises: rows(day.exercises, 12).map(item => ({
        name_en: text(item.name_en) || text(item.exercise_slug),
        sets: numeric(item.sets), reps_min: numeric(item.reps_min), reps_max: numeric(item.reps_max),
        rep_unit: text(item.rep_unit), starting_weight_kg: numeric(item.starting_weight_kg),
        load_unit: text(item.load_unit), load_status: text(item.load_status),
        rest_seconds: numeric(item.rest_seconds), rpe: numeric(item.rpe),
      })),
    })),
  };
}

export async function coachContext(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const [profiles, medical, conditions, plans, logs] = await Promise.all([
    supabase.from("profiles").select("preferences").eq("user_id", userId).limit(1).abortSignal(deadline),
    supabase.from("medical_profiles").select("injury_notes,movement_restrictions,coaching_notes")
      .eq("user_id", userId).limit(1).abortSignal(deadline),
    supabase.from("health_conditions").select("label,affected_area,severity,status")
      .eq("user_id", userId).in("status", ["active", "managed"]).limit(20).abortSignal(deadline),
    supabase.from("workout_plans").select("title,goal,plan").eq("user_id", userId)
      .eq("status", "active").order("created_at", { ascending: false }).limit(1).abortSignal(deadline),
    supabase.from("workout_logs").select("exercise_name_en,set_number,weight_kg,reps,rpe,performed_at")
      .eq("user_id", userId).order("performed_at", { ascending: false }).limit(30).abortSignal(deadline),
  ]);
  // A failed restrictions lookup must never be interpreted as medical clearance.
  const failure = [profiles, medical, conditions, plans, logs].find(result => result.error)?.error;
  if (failure) {
    throw new ApiError(503, "coach_context_unavailable", "Your training context could not be loaded.", undefined,
      { stage: "coach_context", databaseCode: failure.code });
  }
  const preferences: unknown = profiles.data?.[0]?.preferences;
  const profile = record(preferences) ? preferences : {};
  const health = medical.data?.[0];
  const age = numeric(profile.age);

  return {
    profile: {
      age, height_cm: numeric(profile.height_cm), weight_kg: numeric(profile.weight_kg),
      goal: text(profile.goal), days_per_week: numeric(profile.days_per_week),
      family_role: age && age < 18 ? "youth" : text(profile.family_role),
    },
    medical: {
      injuries: tags(profile.injuries), medical_notes: text(profile.medical_notes, 2_000),
      injury_notes: text(health?.injury_notes, 2_000), movement_restrictions: tags(health?.movement_restrictions),
      coaching_notes: text(health?.coaching_notes, 2_000),
      conditions: rows(conditions.data, 20).map(row => ({
        label: text(row.label), affected_area: text(row.affected_area), severity: text(row.severity), status: text(row.status),
      })),
    },
    active_plan: planSummary(plans.data?.[0]),
    recent_sets: rows(logs.data, 30).map(row => ({
      exercise_name_en: text(row.exercise_name_en), set_number: numeric(row.set_number),
      weight_kg: numeric(row.weight_kg), reps: numeric(row.reps),
      rpe: numeric(row.rpe), performed_at: text(row.performed_at),
    })),
  };
}
