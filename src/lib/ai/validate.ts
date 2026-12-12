import {
  coachOutputSchema, parseModelJson, routineOutputSchema,
  type Citation, type ResearchChunk,
} from "./schemas";
import { checkedContext, exerciseCatalog, missingSafetyTopics, requiredRoutineEvidenceIds, requiredSafetyTopics, SAFETY_EVIDENCE_IDS } from "./prompts";
import { estimateStartingLoad, isEligibleExercise, maximumRpe } from "./loads";

function verifyCitations(citations: Citation[], documents: ResearchChunk[]) {
  const sources = new Map(documents.map((d) => [d.id, d.citation_label]));
  for (const citation of citations) {
    if (sources.get(citation.chunk_id) !== citation.citation_label) {
      throw new Error(`Unsupported citation: ${citation.chunk_id}`);
    }
  }
}

/** Parse in a try/catch and show a retry/review state on failure; never render unchecked JSON. */
export function parseRoutineResponse(raw: string, profileInput: unknown, documentsInput: unknown[]) {
  const output = routineOutputSchema.parse(parseModelJson(raw));
  const { profile, documents } = checkedContext(profileInput, documentsInput);
  const allCitations = [...output.supporting_evidence, ...output.weekly_split.flatMap((day) =>
    day.exercises.flatMap((e) => e.safety_citations))];
  verifyCitations(allCitations, documents);
  if (output.status === "requires_professional_review") {
    if (output.weekly_split.length) throw new Error("Review-required response must not prescribe sessions");
    return output;
  }
  if (profile.red_flags.length || profile.conditions.length || !documents.length || missingSafetyTopics(profile, documents).length ||
      requiredRoutineEvidenceIds(profile).some((id) => !documents.some((d) => d.id === id))) {
    throw new Error("Profile lacks the evidence or assessment required for a routine");
  }
  if (output.weekly_split.length !== profile.days_per_week || !output.supporting_evidence.length) {
    throw new Error("Routine must match training frequency and cite evidence");
  }
  if (new Set(output.weekly_split.map((d) => d.day_index)).size !== output.weekly_split.length) {
    throw new Error("Duplicate training day");
  }
  if (profile.family_role === "youth") {
    const days = new Set(output.weekly_split.map((day) => day.day_index));
    if (days.size > 3 || [...days].some((day) => days.has(day % 7 + 1))) {
      throw new Error("Youth training needs at most three nonconsecutive strength sessions");
    }
  }
  for (const tag of requiredSafetyTopics(profile)) {
    if (!SAFETY_EVIDENCE_IDS[tag]?.every((id) => allCitations.some((c) => c.chunk_id === id))) {
      throw new Error(`Required safety guidance is not cited: ${tag}`);
    }
  }
  const weeklySets = new Map<string, number>();
  for (const day of output.weekly_split) {
    const dailySets = new Map<string, number>();
    if (new Set(day.exercises.map((e) => e.exercise_slug)).size !== day.exercises.length) throw new Error("Duplicate exercise in session");
    for (const item of day.exercises) {
      const exercise = exerciseCatalog.find((e) => e.slug === item.exercise_slug);
      if (!exercise || !isEligibleExercise(profile, exercise)) throw new Error(`Ineligible exercise: ${item.exercise_slug}`);
      const expected = estimateStartingLoad(profile, exercise);
      if (item.starting_weight_kg !== expected.starting_weight_kg || item.load_unit !== expected.load_unit || item.load_status !== expected.load_status) {
        throw new Error(`Unverified load: ${item.exercise_slug}`);
      }
      if (item.rep_range.min > item.rep_range.max || item.rep_range.unit !== exercise.rep_unit) throw new Error("Invalid rep range/unit");
      if (item.rpe > maximumRpe(profile) || Math.abs(item.rpe + item.rir - 10) > 0.5) throw new Error("Invalid RPE/RIR prescription");
      if ((profile.experience === "beginner" || profile.family_role !== "adult" || profile.age >= 65) && item.rep_range.unit === "repetitions" && item.rep_range.min < 6) {
        throw new Error("Novice/youth prescription is too heavy for the technique-first policy");
      }
      const isolationOrCore = /^(elbow_|shoulder_abduction|horizontal_abduction|horizontal_pull_external_rotation|knee_extension|knee_flexion|hip_abduction|ankle_|anti_|trunk_)/.test(exercise.movement_pattern);
      if (item.rest_seconds < (isolationOrCore ? 60 : 120)) throw new Error("Rest is below the initial planning policy");
      if (profile.family_role === "youth" && (item.sets > 3 || (item.rep_range.unit === "repetitions" && item.rep_range.max > 15))) {
        throw new Error("Youth plan exceeds technique-first set/rep limits");
      }
      const muscle = exercise.primary_muscle;
      weeklySets.set(muscle, (weeklySets.get(muscle) ?? 0) + item.sets);
      dailySets.set(muscle, (dailySets.get(muscle) ?? 0) + item.sets);
    }
    if ([...dailySets.values()].some((sets) => sets > 10)) throw new Error("Session exceeds the direct-set planning cap");
  }
  const weeklyCap = profile.family_role === "youth" ? 9 : profile.experience === "beginner" ? 8
    : profile.family_role === "senior" || profile.age >= 65 ? 10 : 20;
  if ([...weeklySets.values()].some((sets) => sets > weeklyCap)) throw new Error("Weekly direct volume exceeds the initial planning cap");
  return output;
}

export function parseCoachResponse(raw: string, profileInput: unknown, documentsInput: unknown[]) {
  const output = coachOutputSchema.parse(parseModelJson(raw));
  const { profile, documents } = checkedContext(profileInput, documentsInput);
  verifyCitations(output.supporting_evidence, documents);
  if ((profile.red_flags.length || profile.conditions.length) && output.status !== "requires_professional_review") {
    throw new Error("Medical review is required for this profile");
  }
  if (output.status === "answered" && (!documents.length || !output.supporting_evidence.length)) {
    throw new Error("Coach answer must cite retrieved evidence");
  }
  if (output.status === "requires_professional_review" && !output.safety_notes.length) {
    throw new Error("Medical review must include an actionable safety note");
  }
  return output;
}
