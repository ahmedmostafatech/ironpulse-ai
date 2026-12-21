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
const originalConsoleError = console.error;
const envNames = ["GEMINI_API_KEY", "GEMINI_EMBEDDING_MODEL", "GEMINI_GENERATION_MODEL", "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
let userId = "11111111-1111-4111-8111-111111111111";
let rateError = null;
let allowed = true;
let matches = [];
let saved = false;
let catalog = [];
let rpcCalls = [];
let catalogError = null;
let retrievalError = null;
let embeddingsError = null;
let embeddingsCount = 1;
let adminThrows = false;
let diagnostics = [];
let fetchCalls = [];
let countQueries = [];
let coachRows = {};
let coachReads = [];
let failedCoachTable;

function queryResult(result) {
  return { abortSignal: () => Promise.resolve(result) };
}

const userClient = {
  auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) },
  from: (table) => {
    if (["profiles", "medical_profiles", "health_conditions", "workout_plans", "workout_logs"].includes(table)) return {
      select: (columns) => {
        const query = { table, columns, filters: {} };
        coachReads.push(query);
        return {
          eq(column, value) { query.filters[column] = value; return this; },
          in(column, value) { query.filters[column] = value; return this; },
          order(column, options) { query.order = { column, ...options }; return this; },
          limit(count) { return queryResult({ data: coachRows[table]?.slice(0, count) ?? [], error: failedCoachTable === table ? {} : null }); },
        };
      },
      insert: () => { saved = true; throw new Error("Generation must never insert a plan"); },
    };
    return { select: () => ({ eq: () => ({ order: () => ({ limit: () => queryResult({ data: catalog, error: catalogError }) }) }) }) };
  },
};
const adminClient = {
  rpc: (name, args) => {
    rpcCalls.push({ name, args });
    return queryResult(name === "consume_ai_rate_limit"
      ? { data: [{ allowed, retry_after_seconds: 77 }], error: rateError }
      : { data: matches, error: retrievalError });
  },
  from: (table) => ({ select: (columns, options) => ({ eq: (column, model) => {
    countQueries.push({ table, columns, options, column, model });
    return { not: () => ({ not: () => queryResult({ count: embeddingsCount, error: embeddingsError }) }) };
  } }) }),
};
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/supabase/server") return { createClient: async () => userClient };
  if (request === "@/lib/supabase/server-ai") return { createAdminClient: () => {
    if (adminThrows) throw new Error("private admin credential fixture");
    return adminClient;
  } };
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
  global.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), payload: JSON.parse(init.body) });
    return new Response(JSON.stringify(String(url).endsWith(":embedContent")
    ? { embedding: { values: Array.from({ length: 768 }, () => 0.1) } }
    : { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }] }), {
    headers: { "content-type": "application/json" },
    });
  };
}

function plannerFixture() {
  catalog = [{ id: exerciseId, name_en: "Squat", name_ar: "Squat", target_muscles: ["quads"], contraindications: [], equipment: [], difficulty: "beginner" }];
  return {
    title: "Plan", summary: "Plan summary", days: [{ day: 1, name: "Day 1", exercises: [{
      exercise_id: exerciseId, sets: 3, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Steady pace",
    }] }], notes: [], source_ids: [documentId],
  };
}

const privateFixture = "private-health-sentinel";
async function expectFailure(code, stage, status, body = { ...validInput, medical_notes: privateFixture }) {
  const response = await planner.POST(request(body));
  const result = await response.json();
  assert.equal(response.status, status);
  assert.equal(result.error.code, code);
  assert.equal(saved, false);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0][0], "[ai] request failed");
  assert.equal(diagnostics[0][1].stage, stage);
  assert.equal(diagnostics[0][1].code, code);
  const publicOutput = JSON.stringify({ result, diagnostics });
  for (const forbidden of [privateFixture, "test-secret-sentinel", "service-secret-sentinel", "private admin credential fixture", userId]) {
    if (forbidden) assert.equal(publicOutput.includes(forbidden), false);
  }
  return diagnostics[0][1];
}

function failGeminiStage(method, failingResponse) {
  global.fetch = async (url, init) => {
    assert.equal(init.headers["x-goog-api-key"], process.env.GEMINI_API_KEY);
    assert.equal(new URL(url).search, "");
    if (String(url).endsWith(`:${method}`)) return failingResponse();
    return Response.json({ embedding: { values: Array(768).fill(0.1) } });
  };
}

test.beforeEach(() => {
  userId = "11111111-1111-4111-8111-111111111111";
  rateError = null; allowed = true; saved = false; rpcCalls = []; catalog = [];
  catalogError = null; retrievalError = null; embeddingsError = null; embeddingsCount = 1; adminThrows = false;
  diagnostics = []; fetchCalls = []; countQueries = [];
  coachRows = {}; coachReads = []; failedCoachTable = undefined;
  matches = [{ id: documentId, title: "Training", content_en: "Evidence about training", content_ar: "", citation_label: "ACSM", authors_or_org: "ACSM", source_url: "https://example.org/source", similarity: 0.8 }];
  process.env.GEMINI_API_KEY = "test-secret-sentinel";
  process.env.SUPABASE_URL = "https://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-secret-sentinel";
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.GEMINI_GENERATION_MODEL;
  delete process.env.GEMINI_EMBEDDING_MODEL;
  console.error = (...args) => diagnostics.push(args);
  global.fetch = async () => { throw new Error("Unexpected unmocked fetch"); };
});
test.after(() => {
  Module._load = originalLoad;
  if (originalTs) require.extensions[".ts"] = originalTs;
  else delete require.extensions[".ts"];
  global.fetch = originalFetch;
  console.error = originalConsoleError;
  for (const name of envNames) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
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

test("coach normalizes Arabic citation digits only inside markers and preserves English names", async () => {
  const secondId = "44444444-4444-4444-8444-444444444444";
  matches.push({ ...matches[0], id: secondId, title: "Nutrition" });
  setGeminiResponse({
    answer: "وَزنك ٧٥ كيلو. احتياجك للبروتين بيعتمد على هدفك [١]. Whey Protein مصدر للبروتين [٢].",
    source_ids: [secondId, documentId],
  });
  const response = await coach.POST(request({ question: "محتاج بروتين قد إيه؟", language: "ar" }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.grounded, true);
  assert.equal(body.answer, "وزنك ٧٥ كيلو. احتياجك للبروتين بيعتمد على هدفك [1]. Whey Protein مصدر للبروتين [2].");
  assert.deepEqual(body.citations.map(({ number, document_id }) => [number, document_id]), [[1, secondId], [2, documentId]]);
  assert.deepEqual(diagnostics, []);
});

async function expectUncitedCoachAnswer(question, answer) {
  setGeminiResponse({ answer, source_ids: [] });
  const response = await coach.POST(request({ question, language: "ar" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { answer, grounded: false, citations: [] });
  assert.deepEqual(diagnostics, []);
}

test("coach accepts a general answer with empty sources despite unrelated matches", async () => {
  await expectUncitedCoachAnswer("ممكن تشجعني شوية؟", "إنت قدها يا بطل. خليك ماشي خطوة خطوة.");
});

test("coach answers from the active plan when no research matches", async () => {
  matches = [];
  embeddingsCount = 30;
  coachRows.workout_plans = [{ plan: { days: [{ day: 1, exercises: [{ name_en: "Squat", sets: 3 }] }] } }];
  await expectUncitedCoachAnswer("عندي كام مجموعة Squat في أول يوم؟", "عندك ٣ مجموعات Squat في أول يوم.");
});

async function expectCoachFailure(status, code, stage) {
  coachRows.profiles = [{ preferences: { medical_notes: privateFixture } }];
  const response = await coach.POST(request({ question: "private question sentinel" }));
  const result = await response.json();
  assert.equal(response.status, status);
  assert.equal(result.error.code, code);
  assert.equal(diagnostics.length, 1);
  const [label, diagnostic] = diagnostics[0];
  assert.equal(label, "[ai-coach] failed");
  assert.equal(diagnostic.status, status);
  assert.equal(diagnostic.code, code);
  assert.equal(diagnostic.stage, stage);
  const output = JSON.stringify({ result, diagnostics });
  for (const sensitive of [privateFixture, "private question sentinel", "private answer sentinel", "test-secret-sentinel", "service-secret-sentinel", userId]) {
    assert.equal(output.includes(sensitive), false);
  }
  return diagnostic;
}

for (const [reason, markers, source_ids] of [
  ["unknown source IDs", "[1]", [exerciseId]],
  ["duplicate source IDs", "[1] [2]", [documentId, documentId]],
  ["markers without sources", "[١]", []],
  ["out-of-range markers", "[1] [٢]", [documentId]],
  ["zero-indexed markers", "[1] [٠]", [documentId]],
  ["sources without markers", "", [documentId]],
]) {
  test(`coach rejects ${reason} and logs safe diagnostics`, async () => {
    setGeminiResponse({ answer: `private answer sentinel ${markers}`, source_ids });
    await expectCoachFailure(502, "ungrounded_ai_response", "output_citations");
  });
}

test("coach still requires an explicit source list", async () => {
  setGeminiResponse({ answer: "private answer sentinel" });
  await expectCoachFailure(502, "invalid_ai_response", "output_schema_validation");
});

test("coach logs the generation stage without exposing provider details", async () => {
  failGeminiStage("generateContent", () => Response.json({
    error: { status: privateFixture, message: "test-secret-sentinel" },
  }, { status: 429 }));
  const diagnostic = await expectCoachFailure(503, "upstream_error", "generation");
  assert.equal(diagnostic.httpStatus, 429);
  assert.equal(diagnostic.upstreamStatus, undefined);
});

test("coach keeps a missing research index distinct from an empty match list", async () => {
  matches = [];
  embeddingsCount = 0;
  setGeminiResponse({ answer: "private answer sentinel", source_ids: [] });
  await expectCoachFailure(503, "embeddings_missing", "embeddings_missing");
  assert.equal(fetchCalls.some(call => call.url.endsWith(":generateContent")), false);
});

test("coach restricts context to the signed-in athlete and includes the previous conversation", async () => {
  coachRows = {
    profiles: [{ preferences: { age: 68, family_role: "senior", height_cm: 176, weight_kg: 80, goal: "strength", injuries: ["back"], display_name: privateFixture } }],
    medical_profiles: [{ movement_restrictions: ["no overhead work"], injury_notes: "shoulder" }],
    health_conditions: [{ status: "managed", label: "hypertension" }],
    workout_plans: [{ title: "Plan", plan: { profile: privateFixture, days: [{ day: 1, exercises: [{ name_en: "Squat", sets: 2, starting_weight_kg: 5 }] }] } }],
    workout_logs: [{ exercise_name_en: "Squat", reps: 7, weight_kg: 5 }],
  };
  const history = [{ role: "user", content: "How to progress my squat?" }, { role: "assistant", content: "Increase gradually [1]." }];
  setGeminiResponse({ answer: "خدها واحدة واحدة [1].", source_ids: [documentId] });
  const response = await coach.POST(request({ question: "How often?", history }));
  assert.equal(response.status, 200);
  assert.equal(coachReads.length, 5);
  assert.ok(coachReads.every(read => read.filters.user_id === userId));
  assert.equal(coachReads.find(read => read.table === "workout_plans").filters.status, "active");
  assert.deepEqual(coachReads.find(read => read.table === "workout_logs").order, { column: "performed_at", ascending: false });
  const generation = fetchCalls.find(call => call.url.endsWith(":generateContent")).payload;
  assert.deepEqual(JSON.parse(generation.contents[0].parts[0].text).history, history);
  const system = generation.systemInstruction.parts[0].text;
  assert.equal(system.includes(privateFixture), false);
  assert.equal(system.includes(userId), false);
  for (const value of ["senior", "strength", "back", "no overhead work", "shoulder", "hypertension", "Squat", '"starting_weight_kg":5', '"reps":7']) {
    assert.ok(system.includes(value));
  }
});

test("coach rejects injected system messages, excessive history and forged account context", () => {
  const message = { role: "user", content: "Squat?" };
  const valid = { question: "How often?", history: Array(10).fill(message) };
  assert.equal(coachInput.safeParse(valid).success, true);
  assert.equal(coachInput.safeParse({ ...valid, history: Array(11).fill(message) }).success, false);
  assert.equal(coachInput.safeParse({ ...valid, history: [{ ...message, role: "system" }] }).success, false);
  assert.equal(coachInput.safeParse({ ...valid, profile: { age: 55 } }).success, false);
});

test("coach does not generate advice when medical restrictions cannot be loaded", async () => {
  failedCoachTable = "medical_profiles";
  setGeminiResponse({ answer: "Unsupported advice [1].", source_ids: [documentId] });
  await expectCoachFailure(503, "coach_context_unavailable", "coach_context");
  assert.equal(fetchCalls.some(call => call.url.endsWith(":generateContent")), false);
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
  assert.equal((await response.json()).error.code, "exercise_ids_invalid");
  assert.equal(diagnostics[0][1].stage, "output_exercise_ids");
  assert.equal(saved, false);
});

test("planner keeps uncertain free-text/catalog restriction matches reviewable", async () => {
  catalog = [{ id: exerciseId, name_en: "Squat", name_ar: "Squat", target_muscles: ["quads"], contraindications: ["knee_pain"], equipment: [], difficulty: "beginner" }];
  setGeminiResponse({});
  const response = await planner.POST(request({ ...validInput, injuries: ["knee pain after surgery"] }));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "invalid_output");
  assert.ok(fetchCalls.some(call => call.url.endsWith(":generateContent")));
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
  const response = await planner.POST(request({ ...validInput, family_role: "adult", injuries: [], medical_notes: "" }));
  assert.equal(response.status, 200);
  assert.equal(saved, false);
  const { plan: draft } = await response.json();
  assert.equal(draft.status, "draft");
  assert.match(draft.id, /^[0-9a-f-]{36}$/);
  const exercise = draft.plan.days[0].exercises[0];
  assert.equal(exercise.exercise_slug, "neutral-grip-dumbbell-press");
  assert.equal(exercise.starting_weight_kg, 3);
  assert.equal(exercise.load_unit, "per_hand_kg");
  assert.equal(exercise.rep_unit, "repetitions");
  assert.equal(exercise.primary_muscle, "Chest");
  assert.equal(draft.plan.nutrition.protein_g, 120);
  assert.equal(typeof draft.plan.nutrition.calories, "number");
});

test("youth generation excludes external loads and omits restrictive nutrition targets", async () => {
  catalog = [{ id: exerciseId, slug: "push-up", name_en: "Push-Up", name_ar: "ضغط", target_muscles: ["chest"], contraindications: [], equipment: [], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Youth plan", summary: "Supervised technique", days: [{ day: 1, name: "Practice", exercises: [{
      exercise_id: exerciseId, sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Supervised practice",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request({ ...validInput, family_role: "youth", injuries: [], medical_notes: "", metrics: { ...validInput.metrics, age: 14 } }));
  assert.equal(response.status, 200);
  assert.equal(saved, false);
  const { plan: draft } = await response.json();
  assert.equal(draft.plan.days[0].exercises[0].starting_weight_kg, 0);
  assert.equal(draft.plan.days[0].exercises[0].load_status, "bodyweight_only");
  assert.equal(draft.plan.days[0].exercises[0].rpe, 6);
  assert.equal(draft.plan.nutrition.calories, null);
  assert.equal(draft.plan.nutrition.protein_g, null);
});

test("medical notes force individual load calibration and nutrition guidance", async () => {
  catalog = [{ id: exerciseId, slug: "neutral-grip-dumbbell-press", name_en: "Neutral-Grip Dumbbell Bench Press", name_ar: "ضغط الصدر", target_muscles: ["chest"], contraindications: [], equipment: ["dumbbells"], difficulty: "beginner" }];
  setGeminiResponse({
    title: "Plan", summary: "Plan summary", days: [{ day: 1, name: "Day 1", exercises: [{
      exercise_id: exerciseId, sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 90, notes: "Calibrate with guidance",
    }] }], notes: [], source_ids: [documentId],
  });
  const response = await planner.POST(request({ ...validInput, medical_notes: "Doctor advised individual assessment." }));
  assert.equal(response.status, 200);
  assert.equal(saved, false);
  const { plan: draft } = await response.json();
  assert.equal(draft.plan.days[0].exercises[0].starting_weight_kg, 0);
  assert.equal(draft.plan.days[0].exercises[0].load_status, "requires_calibration");
  assert.equal(draft.plan.nutrition.calories, null);
});

test("error responses hide upstream secrets and include retry/security headers", async () => {
  const hidden = errorResponse(new Error("secret API credential"));
  assert.equal(JSON.stringify(await hidden.json()).includes("secret"), false);
  const limited = errorResponse(new ApiError(429, "rate_limited", "Wait", 60));
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("x-content-type-options"), "nosniff");
});

test("planner distinguishes missing Gemini key without making an upstream request", async () => {
  plannerFixture();
  delete process.env.GEMINI_API_KEY;
  await expectFailure("ai_key_missing", "ai_configuration", 503);
  assert.equal(fetchCalls.length, 0);
});

for (const missing of ["url", "service_key", "invalid"]) {
  test(`planner distinguishes Supabase ${missing} configuration failures`, async () => {
    adminThrows = true;
    if (missing === "url") delete process.env.SUPABASE_URL;
    if (missing === "service_key") delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    await expectFailure(missing === "url" ? "supabase_url_missing" : missing === "service_key" ? "supabase_service_key_missing" : "supabase_config_invalid", "supabase_configuration", 503);
    assert.equal(rpcCalls.length, 0);
  });
}

test("catalog query errors preserve only the database code", async () => {
  plannerFixture();
  catalogError = { code: "42P01", message: privateFixture, details: process.env.SUPABASE_SERVICE_ROLE_KEY };
  const diagnostic = await expectFailure("catalog_query_failed", "catalog_query", 503);
  assert.equal(diagnostic.databaseCode, "42P01");
});

test("empty catalog is distinguished before any embedding request", async () => {
  await expectFailure("catalog_empty", "catalog_empty", 503);
  assert.equal(fetchCalls.length, 0);
});

test("pgvector RPC errors retain a safe stage and database code", async () => {
  setGeminiResponse(plannerFixture());
  retrievalError = { code: "PGRST202", message: privateFixture };
  const diagnostic = await expectFailure("retrieval_rpc_failed", "retrieval_rpc", 503);
  assert.equal(diagnostic.databaseCode, "PGRST202");
});

test("missing embeddings are distinguished from a legitimate similarity miss", async () => {
  setGeminiResponse(plannerFixture());
  matches = []; embeddingsCount = 0;
  await expectFailure("embeddings_missing", "embeddings_missing", 503);
  assert.equal(countQueries[0].table, "rag_documents");
  assert.equal(countQueries[0].model, "gemini-embedding-001");
  assert.deepEqual(countQueries[0].options, { count: "exact", head: true });
  diagnostics = []; embeddingsCount = 30;
  await expectFailure("insufficient_knowledge", "knowledge_matches", 422);
});

test("embedding population query failures are distinct from empty embeddings", async () => {
  setGeminiResponse(plannerFixture());
  matches = null; embeddingsError = { code: "42703", message: privateFixture };
  const diagnostic = await expectFailure("knowledge_query_failed", "embeddings_query", 503);
  assert.equal(diagnostic.databaseCode, "42703");
});

for (const [httpStatus, upstreamStatus] of [[400, "INVALID_ARGUMENT"], [403, "PERMISSION_DENIED"], [404, "NOT_FOUND"], [429, "RESOURCE_EXHAUSTED"]]) {
  for (const [method, stage] of [["embedContent", "query_embedding"], ["generateContent", "generation"]]) {
    test(`${stage} HTTP ${httpStatus} logs status only and hides provider error body`, async () => {
      plannerFixture();
      failGeminiStage(method, () => Response.json({ error: { status: upstreamStatus, message: privateFixture, details: process.env.GEMINI_API_KEY } }, { status: httpStatus }));
      const diagnostic = await expectFailure("upstream_error", stage, httpStatus === 429 ? 503 : 502);
      assert.equal(diagnostic.httpStatus, httpStatus);
      assert.equal(diagnostic.upstreamStatus, upstreamStatus);
      assert.equal("message" in diagnostic, false);
      assert.equal("url" in diagnostic, false);
    });
  }
}

test("malicious provider status strings cannot enter logs", async () => {
  plannerFixture();
  failGeminiStage("embedContent", () => Response.json({ error: { status: privateFixture, message: privateFixture } }, { status: 400 }));
  const diagnostic = await expectFailure("upstream_error", "query_embedding", 502);
  assert.equal(diagnostic.upstreamStatus, undefined);
});

test("upstream network errors log a stable stage without raw exception data", async () => {
  plannerFixture();
  failGeminiStage("embedContent", () => { throw new TypeError(privateFixture + process.env.GEMINI_API_KEY); });
  await expectFailure("upstream_network_error", "query_embedding", 502);
});

for (const [method, stage] of [["embedContent", "query_embedding"], ["generateContent", "generation"]]) {
  for (const phase of ["headers", "body"]) {
    test(`${stage} ${phase} timeout returns a logged retryable timeout`, async () => {
      plannerFixture();
      const timeout = () => { throw new DOMException(privateFixture, "TimeoutError"); };
      failGeminiStage(method, phase === "headers" ? timeout : () => ({ ok: true, json: timeout }));
      await expectFailure("upstream_timeout", stage, 504);
    });
  }
}

test("malformed Gemini response JSON logs only its parsing stage", async () => {
  plannerFixture();
  failGeminiStage("generateContent", () => new Response(privateFixture, { status: 200 }));
  await expectFailure("invalid_output", "generation_response_json", 502);
});

test("malformed model-output JSON is distinguished from schema failure", async () => {
  plannerFixture();
  failGeminiStage("generateContent", () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: privateFixture }] } }] }));
  await expectFailure("invalid_output", "output_json_parse", 502);
});

test("model-output schema failures never log validation values", async () => {
  plannerFixture();
  setGeminiResponse({ title: privateFixture });
  await expectFailure("invalid_output", "output_schema_validation", 502);
});

test("invalid query embeddings cannot reach the pgvector RPC", async () => {
  plannerFixture();
  failGeminiStage("embedContent", () => Response.json({ embedding: { values: [0, 0] } }));
  await expectFailure("embedding_invalid", "embedding_validation", 502);
  assert.equal(rpcCalls.some((call) => call.name === "match_rag_documents"), false);
});

test("generation uses the supported default model and provider default temperature", async () => {
  setGeminiResponse(plannerFixture());
  const response = await planner.POST(request(validInput));
  assert.equal(response.status, 200);
  assert.equal(saved, false);
  const generation = fetchCalls.find((call) => call.url.endsWith(":generateContent"));
  assert.equal(new URL(generation.url).pathname, "/v1beta/models/gemini-3.5-flash-lite:generateContent");
  assert.equal("temperature" in generation.payload.generationConfig, false);
  const embedding = fetchCalls.find((call) => call.url.endsWith(":embedContent"));
  assert.equal(embedding.payload.outputDimensionality, 768);
  assert.equal(embedding.payload.taskType, "RETRIEVAL_QUERY");
  assert.equal(diagnostics.length, 0);
});

test("route deadline returns a logged timeout and aborts pending upstream work", async (context) => {
  plannerFixture();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let upstreamSignal;
  let started;
  const upstreamStarted = new Promise((resolve) => { started = resolve; });
  global.fetch = async (_url, init) => {
    upstreamSignal = init.signal;
    started();
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  };
  const pendingResponse = planner.POST(request({ ...validInput, medical_notes: privateFixture }));
  await upstreamStarted;
  assert.equal(upstreamSignal.aborted, false);
  context.mock.timers.tick(150_000);
  const response = await pendingResponse;
  const body = await response.json();
  assert.equal(response.status, 504);
  assert.equal(body.error.code, "request_timeout");
  assert.equal(upstreamSignal.aborted, true);
  assert.equal(saved, false);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0][1].stage, "query_embedding");
  assert.equal(diagnostics[0][1].code, "request_timeout");
  assert.equal(JSON.stringify({ body, diagnostics }).includes(privateFixture), false);
});
