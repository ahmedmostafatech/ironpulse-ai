// Run: node --test src/app/api/ai/_lib/api-security.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

const sourceRoot = path.resolve(__dirname, "../../../..");
const originalLoad = Module._load;
const originalTs = require.extensions[".ts"];
const originalFetch = global.fetch;
const originalApiKey = process.env.GEMINI_API_KEY;
let userId = "11111111-1111-4111-8111-111111111111";
let rateError = null;
let allowed = true;
let matches = [];
let saved = false;
let savedPayload;
let catalog = [];
let rpcCalls = [];

const userClient = {
  auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) },
  from: (table) => {
    if (table === "workout_plans") return {
      insert: (payload) => { saved = true; savedPayload = payload; return { select: () => ({ single: async () => ({ data: { id: "saved" }, error: null }) }) }; },
    };
    return { select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: catalog, error: null }) }) }) }) };
  },
};
const adminClient = {
  rpc: async (name, args) => {
    rpcCalls.push({ name, args });
    return name === "consume_ai_rate_limit"
      ? { data: [{ allowed, retry_after_seconds: 77 }], error: rateError }
      : { data: matches, error: null };
  },
};
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/supabase/server") return { createClient: async () => userClient };
  if (request === "@/lib/supabase/server-ai") return { createAdminClient: () => adminClient };
  return originalLoad.call(this, request.startsWith("@/") ? path.join(sourceRoot, request.slice(2)) : request, parent, isMain);
};
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
}).outputText, filename);

const { authenticatedContext, ApiError, errorResponse, readJsonBody, validateRequestOrigin } = require("./http.ts");
const { citationsFor, parseDocuments } = require("./rag.ts");
const { coachInput, generatePlanInput } = require("./schemas.ts");
const coach = require("../coach/route.ts");
const planner = require("../generate-plan/route.ts");
const documentId = "22222222-2222-4222-8222-222222222222";
const exerciseId = "33333333-3333-4333-8333-333333333333";
const validInput = {
  metrics: { age: 30, height_cm: 175, weight_kg: 75, experience: "beginner" },
  goal: "strength", days_per_week: 1,
};
function request(body, extra = {}) {
  return new Request("https://ironpulse.test/api/ai/coach", {
    method: "POST", headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body),
  });
}
function setGeminiResponse(answer) {
  global.fetch = async (url) => new Response(JSON.stringify(String(url).endsWith(":embedContent")
    ? { embedding: { values: Array.from({ length: 768 }, () => 0.1) } }
    : { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }), {
    headers: { "content-type": "application/json" },
  });
}

test.beforeEach(() => {
  userId = "11111111-1111-4111-8111-111111111111";
  rateError = null; allowed = true; saved = false; savedPayload = undefined; rpcCalls = []; catalog = [];
  matches = [{ id: documentId, title: "Training", content_en: "Evidence about training", content_ar: "", citation_label: "ACSM", authors_or_org: "ACSM", source_url: "https://example.org/source", similarity: 0.8 }];
  process.env.GEMINI_API_KEY = "test-only";
});
test.after(() => {
  Module._load = originalLoad;
  if (originalTs) require.extensions[".ts"] = originalTs;
  else delete require.extensions[".ts"];
  global.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalApiKey;
});

test("strict schemas reject owner spoofing, unbounded metrics and coerced numbers", () => {
  assert.equal(coachInput.safeParse({ question: "How much protein?", user_id: userId }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, metrics: { ...validInput.metrics, weight_kg: "75" } }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, metrics: { ...validInput.metrics, age: 10_000 } }).success, false);
});

test("cookie mutations reject cross-site requests", () => {
  assert.throws(() => validateRequestOrigin(request({}, { origin: "https://attacker.test" })), (error) => error.status === 403);
  assert.throws(() => validateRequestOrigin(request({}, { "sec-fetch-site": "cross-site" })), (error) => error.status === 403);
});

test("streaming body cap applies when content-length is missing", async () => {
  await assert.rejects(readJsonBody(request({ question: "x".repeat(2_000) }), 100), (error) => error.status === 413);
  await assert.rejects(readJsonBody(new Request("https://ironpulse.test", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" })), (error) => error.status === 400);
});

test("authentication and distributed rate limiting fail closed", async () => {
  userId = null;
  await assert.rejects(authenticatedContext("coach"), (error) => error.status === 401);
  assert.equal(rpcCalls.length, 0);
  userId = "11111111-1111-4111-8111-111111111111";
  rateError = { message: "RPC unavailable" };
  await assert.rejects(authenticatedContext("coach"), (error) => error.status === 503);
  rateError = null; allowed = false;
  await assert.rejects(authenticatedContext("coach"), (error) => error.status === 429 && error.retryAfter === 77);
});

test("curated retrieval normalizes bilingual documents and refuses fabricated sources", () => {
  const documents = parseDocuments(matches);
  assert.equal(documents[0].source, "ACSM");
  assert.throws(() => citationsFor([exerciseId], documents), (error) => error.code === "ungrounded_ai_response");
  assert.throws(() => citationsFor([documentId, documentId], documents), (error) => error.code === "ungrounded_ai_response");
  documents[0].source_url = "javascript:alert(1)";
  assert.equal(citationsFor([documentId], documents)[0].source_url, null);
});

test("coach returns verified numbered citations and filters the embedding model", async () => {
  setGeminiResponse({ answer: "Use a gradual progression [1].", source_ids: [documentId] });
  const response = await coach.POST(request({ question: "How should I progress?" }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.grounded, true);
  assert.equal(body.citations[0].document_id, documentId);
  assert.equal(rpcCalls.find((call) => call.name === "match_rag_documents").args.filter_embedding_model, "gemini-embedding-001");
  assert.match(response.headers.get("cache-control"), /no-store/);
});

test("coach rejects citations not backed by retrieved document IDs", async () => {
  setGeminiResponse({ answer: "Unsupported advice [1].", source_ids: [exerciseId] });
  const response = await coach.POST(request({ question: "How should I progress?" }));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "ungrounded_ai_response");
});

test("planner cannot persist an invented exercise", async () => {
  catalog = [{ id: exerciseId, name_en: "Squat", name_ar: "Squat", target_muscles: ["quads"], contraindications: [], equipment: [], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Plan", summary: "Plan summary", days: [{ day: 1, name: "Day 1", exercises: [{
      exercise_id: documentId, sets: 3, reps_min: 8, reps_max: 12, rest_seconds: 60, notes: "Steady pace",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request(validInput));
  assert.equal(response.status, 502);
  assert.equal(saved, false);
});

test("planner excludes a contraindicated exercise before generation", async () => {
  catalog = [{ id: exerciseId, name_en: "Squat", name_ar: "Squat", target_muscles: ["quads"], contraindications: ["knee_pain"], equipment: [], difficulty: "beginner" }];
  setGeminiResponse({});
  const response = await planner.POST(request({ ...validInput, injuries: ["knee pain after surgery"] }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "no_suitable_exercises");
  assert.equal(saved, false);
});

test("family profiles reject underage adults and excessive youth frequency", () => {
  assert.equal(generatePlanInput.safeParse({ ...validInput, metrics: { ...validInput.metrics, age: 14 } }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, family_role: "youth" }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, family_role: "youth", metrics: { ...validInput.metrics, age: 14 }, days_per_week: 4 }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, family_role: "youth", metrics: { ...validInput.metrics, age: 14 }, goal: "fat_loss" }).success, false);
  assert.equal(generatePlanInput.safeParse({ ...validInput, family_role: "youth", metrics: { ...validInput.metrics, age: 14 }, days_per_week: 3 }).success, true);
});

test("planner stops for reported symptoms that need assessment", async () => {
  const response = await planner.POST(request({ ...validInput, medical_notes: "Chest pain during exercise" }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "assessment_required");
  assert.equal(saved, false);
});

test("planner calculates catalog loads and nutrition instead of trusting model estimates", async () => {
  catalog = [{ id: exerciseId, slug: "neutral-grip-dumbbell-press", name_en: "Neutral-Grip Dumbbell Bench Press", name_ar: "ضغط الصدر", target_muscles: ["chest"], contraindications: [], equipment: ["dumbbells", "bench"], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Plan", summary: "Plan summary", days: [{ day: 1, name: "Day 1", exercises: [{
      exercise_id: exerciseId, sets: 3, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Steady pace",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request(validInput));
  assert.equal(response.status, 201);
  const exercise = savedPayload.plan.days[0].exercises[0];
  assert.equal(exercise.exercise_slug, "neutral-grip-dumbbell-press");
  assert.equal(exercise.starting_weight_kg, 3);
  assert.equal(exercise.load_unit, "per_hand_kg");
  assert.equal(exercise.rep_unit, "repetitions");
  assert.equal(savedPayload.plan.nutrition.protein_g, 120);
  assert.equal(typeof savedPayload.plan.nutrition.calories, "number");
});

test("youth generation excludes external loads and omits restrictive nutrition targets", async () => {
  catalog = [{ id: exerciseId, slug: "push-up", name_en: "Push-Up", name_ar: "ضغط", target_muscles: ["chest"], contraindications: [], equipment: [], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Youth plan", summary: "Supervised technique", days: [{ day: 1, name: "Practice", exercises: [{
      exercise_id: exerciseId, sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Supervised practice",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request({ ...validInput, family_role: "youth", metrics: { ...validInput.metrics, age: 14 } }));
  assert.equal(response.status, 201);
  assert.equal(savedPayload.plan.days[0].exercises[0].starting_weight_kg, 0);
  assert.equal(savedPayload.plan.days[0].exercises[0].load_status, "bodyweight_only");
  assert.equal(savedPayload.plan.days[0].exercises[0].rpe, 6);
  assert.equal(savedPayload.plan.nutrition.calories, null);
  assert.equal(savedPayload.plan.nutrition.protein_g, null);
});

test("medical notes force individual load calibration and nutrition guidance", async () => {
  catalog = [{ id: exerciseId, slug: "neutral-grip-dumbbell-press", name_en: "Neutral-Grip Dumbbell Bench Press", name_ar: "ضغط الصدر", target_muscles: ["chest"], contraindications: [], equipment: ["dumbbells"], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Plan", summary: "Plan summary", days: [{ day: 1, name: "Day 1", exercises: [{
      exercise_id: exerciseId, sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Calibrate with guidance",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request({ ...validInput, medical_notes: "Doctor advised individual assessment." }));
  assert.equal(response.status, 201);
  assert.equal(savedPayload.plan.days[0].exercises[0].starting_weight_kg, 0);
  assert.equal(savedPayload.plan.days[0].exercises[0].load_status, "requires_calibration");
  assert.equal(savedPayload.plan.nutrition.calories, null);
});

test("error responses hide upstream secrets and include retry/security headers", async () => {
  const hidden = errorResponse(new Error("secret API credential"));
  assert.equal(JSON.stringify(await hidden.json()).includes("secret"), false);
  const limited = errorResponse(new ApiError(429, "rate_limited", "Wait", 60));
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("x-content-type-options"), "nosniff");
});
