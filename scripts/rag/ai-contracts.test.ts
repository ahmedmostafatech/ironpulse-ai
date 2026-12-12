import assert from "node:assert/strict";
import test from "node:test";
import corpusJson from "../../src/data/research-corpus/chunks.json";
import { estimateStartingLoad } from "../../src/lib/ai/loads";
import { buildRoutineMessages, exerciseCatalog, ROUTINE_EVIDENCE_IDS } from "../../src/lib/ai/prompts";
import {
  parseModelJson, profileSchema, researchChunkSchema,
  type ResearchChunk, type RoutineOutput, type UserProfile,
} from "../../src/lib/ai/schemas";
import { parseCoachResponse, parseRoutineResponse } from "../../src/lib/ai/validate";

const corpus = corpusJson.map((chunk) => researchChunkSchema.parse(chunk));
const profile = profileSchema.parse({
  age: 30, height_cm: 175, weight_kg: 80, sex_for_load_estimate: "unspecified",
  goal: "hypertrophy", days_per_week: 1, experience: "beginner", family_role: "adult",
  injuries: [], conditions: [], red_flags: [], language: "en",
});
function chunk(id: string): ResearchChunk {
  const item = corpus.find((item) => item.id === id);
  assert.ok(item, `Fixture chunk missing: ${id}`);
  return item;
}
function citation(document: ResearchChunk) {
  return { chunk_id: document.id, citation_label: document.citation_label };
}
const standardEvidence = ROUTINE_EVIDENCE_IDS.map(chunk);
function prescription(slug: string, person: UserProfile = profile) {
  const exercise = exerciseCatalog.find((item) => item.slug === slug);
  assert.ok(exercise, `Fixture exercise missing: ${slug}`);
  return {
    exercise_slug: slug, sets: 2,
    rep_range: { min: 8, max: 12, unit: exercise.rep_unit },
    rpe: 6, rir: 4, rest_seconds: 120,
    ...estimateStartingLoad(person, exercise),
    coaching_notes: "Use controlled symptom-free technique and calibrate downward as needed.",
    progression_rule: "Add repetitions first; only increase the load after two successful sessions.",
    safety_citations: standardEvidence.map(citation),
  };
}
function routine(slug = "neutral-grip-dumbbell-press", person: UserProfile = profile): RoutineOutput {
  return {
    status: "ready", title: "Technique session",
    weekly_split: [{ day_index: 1, label: "Full body", warmup: "Begin with easy technique practice.", exercises: [prescription(slug, person)] }],
    safety_notes: ["Stop for new or worsening pain."],
    supporting_evidence: standardEvidence.map(citation),
  };
}
function parse(output: RoutineOutput, person = profile, documents: ResearchChunk[] = standardEvidence) {
  return parseRoutineResponse(JSON.stringify(output), person, documents);
}

test("valid catalog load is accepted; invented values and load units are rejected", () => {
  const output = routine();
  // Unspecified sex selects the lower coefficient: 80 * 0.04, rounded down to 1 kg.
  assert.equal(output.weekly_split[0].exercises[0].starting_weight_kg, 3);
  assert.equal(parse(output).status, "ready");
  output.weekly_split[0].exercises[0].starting_weight_kg = 20;
  assert.throws(() => parse(output), /Unverified load/);
  const wrongUnit = routine();
  wrongUnit.weekly_split[0].exercises[0].load_unit = "total_external_kg";
  assert.throws(() => parse(wrongUnit), /Unverified load/);
});

test("machine and assistance zeros remain calibration placeholders", () => {
  for (const slug of ["leg-press", "assisted-pull-up", "landmine-press"]) {
    const output = routine(slug);
    const item = output.weekly_split[0].exercises[0];
    assert.equal(item.starting_weight_kg, 0);
    assert.equal(item.load_status, "requires_calibration");
    assert.equal(parse(output).status, "ready");
    item.load_status = "bodyweight_only";
    assert.throws(() => parse(output), /Unverified load/);
  }
});

test("JSON fences, trailing prose, unknown keys, and numeric strings fail closed", () => {
  const raw = JSON.stringify(routine());
  assert.throws(() => parseModelJson(`\`\`\`json\n${raw}\n\`\`\``), /not valid JSON/);
  assert.throws(() => parseModelJson(`${raw} Done.`), /not valid JSON/);
  assert.throws(() => parseRoutineResponse(JSON.stringify({ ...routine(), unsafe_override: true }), profile, standardEvidence));
  const bad = JSON.parse(raw) as { weekly_split: { exercises: { sets: unknown }[] }[] };
  bad.weekly_split[0].exercises[0].sets = "3";
  assert.throws(() => parseRoutineResponse(JSON.stringify(bad), profile, standardEvidence));
});

test("citations must preserve both retrieved ID and exact citation label", () => {
  const invented = routine();
  invented.supporting_evidence[0].chunk_id = "imaginary-trial";
  assert.throws(() => parse(invented), /Unsupported citation/);
  const spoofed = routine();
  spoofed.weekly_split[0].exercises[0].safety_citations[0].citation_label = "A fabricated trial, 2099";
  assert.throws(() => parse(spoofed), /Unsupported citation/);
});

test("unknown movements and contraindicated knee loading never enter ready plans", () => {
  const invented = routine();
  invented.weekly_split[0].exercises[0].exercise_slug = "invented-super-squat";
  assert.throws(() => parse(invented), /Ineligible exercise/);
  const knee = profileSchema.parse({ ...profile, injuries: ["knee_pain"] });
  const output = routine("barbell-back-squat", knee);
  output.supporting_evidence = corpus.map(citation);
  assert.throws(() => parse(output, knee, corpus), /Ineligible exercise/);
  const alternative = routine("glute-bridge", knee);
  alternative.supporting_evidence = corpus.map(citation);
  assert.equal(parse(alternative, knee, corpus).weekly_split[0].exercises[0].load_status, "requires_calibration");
});

test("planks use seconds and malformed or reversed rep ranges are rejected", () => {
  const output = routine("front-plank");
  output.weekly_split[0].exercises[0].rep_range = { min: 10, max: 20, unit: "seconds" };
  assert.equal(parse(output).status, "ready");
  output.weekly_split[0].exercises[0].rep_range.unit = "repetitions";
  assert.throws(() => parse(output), /Invalid rep range\/unit/);
  const reversed = routine();
  reversed.weekly_split[0].exercises[0].rep_range = { min: 12, max: 8, unit: "repetitions" };
  assert.throws(() => parse(reversed), /Invalid rep range\/unit/);
});

test("effort cannot exceed profile cap or contradict the RIR scale", () => {
  const excessive = routine();
  excessive.weekly_split[0].exercises[0].rpe = 9;
  excessive.weekly_split[0].exercises[0].rir = 1;
  assert.throws(() => parse(excessive), /Invalid RPE\/RIR/);
  const inconsistent = routine();
  inconsistent.weekly_split[0].exercises[0].rir = 1;
  assert.throws(() => parse(inconsistent), /Invalid RPE\/RIR/);
});

test("youth whitelist contains only beginner bodyweight movements and requires full youth safety evidence", () => {
  const youth = profileSchema.parse({ ...profile, age: 15, family_role: "youth" });
  const messages = buildRoutineMessages(youth, corpus);
  const input = JSON.parse(messages[1].content) as { eligible_exercises: { slug: string; difficulty: string; starting_load: { starting_weight_kg: number } }[] };
  assert.ok(input.eligible_exercises.length > 0);
  assert.ok(input.eligible_exercises.every((item) => item.difficulty === "beginner" && item.starting_load.starting_weight_kg === 0));
  assert.ok(!input.eligible_exercises.some((item) => ["landmine-press", "assisted-pull-up", "neutral-grip-dumbbell-press"].includes(item.slug)));
  const output = routine("bodyweight-squat", youth);
  output.supporting_evidence = corpus.map(citation);
  assert.equal(parse(output, youth, corpus).status, "ready");
  const effortOnly = standardEvidence;
  output.supporting_evidence = effortOnly.map(citation);
  assert.throws(() => parse(output, youth, effortOnly), /evidence|safety/i);
  const loaded = routine("neutral-grip-dumbbell-press", youth);
  loaded.supporting_evidence = corpus.map(citation);
  assert.throws(() => parse(loaded, youth, corpus), /Ineligible exercise/);
});

test("red flags block ready prescriptions while permitting an empty emergency review response", () => {
  const flagged = profileSchema.parse({ ...profile, red_flags: ["bowel_bladder_changes"] });
  assert.throws(() => parse(routine("glute-bridge", flagged), flagged), /assessment/);
  const review: RoutineOutput = {
    status: "requires_professional_review", title: "Stop training and seek urgent assessment",
    weekly_split: [], safety_notes: ["New bowel/bladder dysfunction requires emergency medical assessment."],
    supporting_evidence: [],
  };
  assert.equal(parse(review, flagged, []).status, "requires_professional_review");
  review.weekly_split = routine("glute-bridge", flagged).weekly_split;
  assert.throws(() => parse(review, flagged, standardEvidence), /must not prescribe/);
});

test("coach cannot answer without evidence or dismiss an unassessed medical condition", () => {
  const answer = {
    status: "answered", recommendation: "Use the supported training guidance.",
    why_it_fits_your_profile: "The cited guidance applies to your training experience.",
    supporting_evidence: standardEvidence.map(citation), safety_notes: [],
  };
  assert.equal(parseCoachResponse(JSON.stringify(answer), profile, standardEvidence).status, "answered");
  assert.throws(() => parseCoachResponse(JSON.stringify({ ...answer, supporting_evidence: [] }), profile, []), /cite retrieved evidence/);
  const medical = profileSchema.parse({ ...profile, conditions: ["chronic kidney disease"] });
  assert.throws(() => parseCoachResponse(JSON.stringify(answer), medical, standardEvidence), /Medical review/);
  assert.throws(() => parseCoachResponse(JSON.stringify({ ...answer, status: "requires_professional_review" }), medical, standardEvidence), /actionable safety note/);
});

test("duplicate evidence IDs are rejected even when the last label matches the answer", () => {
  const duplicated = [...standardEvidence, { ...standardEvidence[0], citation_label: "Spoofed duplicate label" }];
  const output = routine();
  output.supporting_evidence[0].citation_label = "Spoofed duplicate label";
  assert.throws(() => parse(output, profile, duplicated), /unique chunk IDs/);
  assert.throws(() => parseCoachResponse(JSON.stringify({
    status: "answered", recommendation: "Use evidence.", why_it_fits_your_profile: "Applicable.",
    supporting_evidence: [citation(duplicated[duplicated.length - 1])], safety_notes: [],
  }), profile, duplicated), /unique chunk IDs/);
});

test("short compound rests and excessive beginner volume fail initial planning limits", () => {
  const rushed = routine();
  rushed.weekly_split[0].exercises[0].rest_seconds = 30;
  assert.throws(() => parse(rushed), /Rest is below/);
  const volume = routine();
  volume.weekly_split[0].exercises = [
    { ...prescription("neutral-grip-dumbbell-press"), sets: 5 },
    { ...prescription("machine-chest-press"), sets: 4 },
  ];
  assert.throws(() => parse(volume), /Weekly direct volume/);
});

test("youth sessions are limited to three nonconsecutive days, including the week boundary", () => {
  function schedule(days: number[]) {
    const youth = profileSchema.parse({ ...profile, age: 15, family_role: "youth", days_per_week: days.length });
    const output = routine("bodyweight-squat", youth);
    output.supporting_evidence = corpus.map(citation);
    output.weekly_split = days.map((day_index) => ({
      ...output.weekly_split[0], day_index, exercises: [prescription("bodyweight-squat", youth)],
    }));
    return () => parse(output, youth, corpus);
  }
  assert.equal(schedule([1, 3, 5])().status, "ready");
  assert.throws(schedule([1, 2]), /three nonconsecutive/);
  assert.throws(schedule([1, 7]), /three nonconsecutive/);
  assert.throws(schedule([1, 3, 5, 7]), /three nonconsecutive/);
});

test("senior routines require both strength and cardiovascular safety guidance", () => {
  const senior = profileSchema.parse({ ...profile, age: 70, family_role: "senior" });
  const output = routine("neutral-grip-dumbbell-press", senior);
  output.supporting_evidence = corpus.map(citation);
  assert.equal(parse(output, senior, corpus).status, "ready");
  const noCardio = corpus.filter((document) => document.id !== "older-adult-cardiovascular-pacing");
  output.supporting_evidence = noCardio.map(citation);
  assert.throws(() => parse(output, senior, noCardio), /evidence|assessment/i);
});
