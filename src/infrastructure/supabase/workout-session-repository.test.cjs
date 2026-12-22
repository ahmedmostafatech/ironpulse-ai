// Mocked Supabase transport pagination/validation checks. This is not a database
// concurrency test; native PostgreSQL coverage lives in workout-hardening.test.cjs.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const sourceRoot = path.resolve(__dirname, "../..");
const originalLoad = Module._load, originalTs = require.extensions[".ts"];
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1), otherOwner = id(2), sessionId = id(3), planId = id(4), time = "2026-12-22T10:00:00.000Z";
let authOwner, authError, sessions, history, reads, transform, readError;
function query(table) {
  const details = { table, filters: [], order: [], limit: Infinity }; reads.push(details);
  const result = {
    select(value) { details.select = value; return this; },
    eq(key, value) { details.filters.push(["eq", key, value]); return this; },
    in(key, value) { details.filters.push(["in", key, value]); return this; },
    gt(key, value) { details.filters.push(["gt", key, value]); return this; },
    lte(key, value) { details.filters.push(["lte", key, value]); return this; },
    order(key, value) { details.order.push([key, value.ascending]); return this; },
    limit(value) { details.limit = value; return this; },
    then(resolve, reject) {
      let rows = structuredClone(table === "workout_sessions" ? sessions : history);
      for (const [operator, key, value] of details.filters) rows = rows.filter(row => operator === "eq" ? row[key] === value
        : operator === "in" ? value.includes(row[key]) : operator === "gt" ? row[key] > value : row[key] <= value);
      rows.sort((left, right) => { for (const [key, ascending] of details.order) {
        const compared = left[key] < right[key] ? -1 : left[key] > right[key] ? 1 : 0;
        if (compared) return ascending ? compared : -compared;
      } return 0; });
      rows = rows.slice(0, details.limit);
      if (transform) rows = transform(details, rows);
      return Promise.resolve({ data: rows, error: readError }).then(resolve, reject);
    },
  };
  return result;
}
const client = { auth: { getUser: async () => ({ data: { user: authOwner ? { id: authOwner } : null }, error: authError }) }, from: query };
Module._load = function(request, parent, main) {
  if (request === "@/lib/supabase/browser") return { createClient: () => client };
  return originalLoad.call(this, request.startsWith("@/") ? path.join(sourceRoot, request.slice(2)) : request, parent, main);
};
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
}).outputText, filename);
const { createInitialWorkoutSessionState, applyWorkoutSessionOperation } = require("../../domains/workout-session/index.ts");
const { fetchWorkoutSession, fetchLatestActiveWorkoutSessionForPlan } = require("./workout-session-repository.ts");
const snapshot = { schemaVersion: 1, sessionId, sourcePlanId: planId, sourcePlanUpdatedAt: time,
  title: "Hydration test", dayNumber: 1, createdAt: time,
  exercises: [{ executionId: id(5), exerciseId: "bench", exerciseSlug: "bench", name: { en: "Bench", ar: null },
    targetMuscles: ["Chest"], repetitionUnit: "repetitions", loadUnit: "kg", prescribedLoadKg: 40,
    sets: [{ id: id(6), number: 1 }], repetitions: { min: 8, max: 12, unit: "repetitions" }, restSeconds: 60, notes: null }] };
function fixture(revision = 4) {
  let initial = createInitialWorkoutSessionState(snapshot); assert.equal(initial.ok, true);
  let state = initial.value;
  const create = { schemaVersion: 1, operationId: id(100), sessionId, ownerUserId: owner, expectedRevision: null,
    createdAt: time, type: "session.create", payload: { snapshot } };
  const rows = [];
  const add = (operation, event) => rows.push({ operation_id: operation.operationId, session_id: sessionId, user_id: owner,
    outcome: "applied", protocol_version: 2, revision_before: operation.expectedRevision, revision_after: state.revision,
    processed_at: time, event: { ...event, status: "synced" } });
  add(create, { id: create.operationId, sessionId, ownerUserId: owner, operation: create,
    effectKey: null, inverse: null, status: "synced", undoneBy: null });
  for (let next = 2; next <= revision; next++) {
    const operation = { schemaVersion: 1, operationId: id(100 + next), sessionId, ownerUserId: owner,
      expectedRevision: state.revision, createdAt: time,
      type: state.status === "active" ? "session.pause" : "session.resume", payload: {} };
    const applied = applyWorkoutSessionOperation(state, operation); assert.equal(applied.ok, true);
    state = applied.value.state; add(operation, applied.value.event);
  }
  return { session: { id: sessionId, user_id: owner, source_plan_id: planId, status: state.status,
    snapshot, state, revision, started_at: time, updated_at: time, created_at: time, history_start_revision: 0 }, history: rows };
}
function load(revision = 4) { const value = fixture(revision); sessions = [value.session]; history = value.history; return value; }
test.beforeEach(() => { authOwner = owner; authError = null; reads = []; transform = null; readError = null; load(); });
test.after(() => { Module._load = originalLoad; require.extensions[".ts"] = originalTs; });

test("more than 200 accepted operations use deterministic anchored revision cursor pages", async () => {
  load(405);
  const result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, true); assert.equal(result.operation_history.length, 405);
  assert.deepEqual(result.operation_history.map(row => row.revision_after), Array.from({ length: 405 }, (_, index) => index + 1));
  const pages = reads.filter(row => row.table === "workout_session_operations");
  assert.equal(pages.length, 3);
  assert.deepEqual(pages.map(row => row.filters.find(([kind]) => kind === "gt")[2]), [0, 200, 400]);
  for (const page of pages) {
    assert.equal(page.limit, 200); assert.deepEqual(page.order, [["revision_after", true]]);
    assert.ok(page.filters.some(filter => JSON.stringify(filter) === JSON.stringify(["lte", "revision_after", 405])));
    assert.ok(page.filters.some(filter => JSON.stringify(filter) === JSON.stringify(["eq", "user_id", owner])));
    assert.ok(page.filters.some(filter => JSON.stringify(filter) === JSON.stringify(["eq", "session_id", sessionId])));
  }
});

test("missing and truncated history remain explicitly incomplete", async () => {
  history.splice(2, 1);
  let result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, false); assert.equal(result.operation_history.length, 2);
  load(205); transform = (details, rows) => details.table === "workout_session_operations" ? rows.slice(0, 100) : rows;
  result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, false); assert.equal(result.operation_history.length, 100);
  load(); history = [];
  result = await fetchWorkoutSession(sessionId, owner); assert.equal(result.history_complete, false);
  load();
  transform = (details, rows) => details.table === "workout_session_operations"
    ? [...rows, { ...structuredClone(rows[rows.length - 1]), revision_before: 4, revision_after: 5 }] : rows;
  result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, false); assert.equal(result.operation_history.length, 4);
});

test("authentication and explicit owner/session filters guard every read", async () => {
  for (const identity of [null, otherOwner]) {
    authOwner = identity; await assert.rejects(fetchWorkoutSession(sessionId, owner), /account changed/); assert.equal(reads.length, 0);
  }
  authOwner = owner; authError = new Error("expired");
  await assert.rejects(fetchWorkoutSession(sessionId, owner), /account changed/); assert.equal(reads.length, 0);
  authError = null;
  assert.ok(await fetchWorkoutSession(sessionId, owner));
  const sessionRead = reads.find(row => row.table === "workout_sessions");
  assert.deepEqual(sessionRead.filters, [["eq", "user_id", owner], ["eq", "id", sessionId]]);
  reads = []; assert.ok(await fetchLatestActiveWorkoutSessionForPlan(planId, 1, owner));
  assert.ok(reads[0].filters.some(filter => JSON.stringify(filter) === JSON.stringify(["eq", "source_plan_id", planId])));
  assert.ok(reads[0].filters.some(([kind, key]) => kind === "in" && key === "status"));
});

test("mismatched remote owner/session, malformed state and invalid history boundary never hydrate", async () => {
  const mutations = [row => { row.user_id = otherOwner; }, row => { row.id = id(99); },
    row => { row.state.sessionId = id(99); }, row => { row.snapshot.sessionId = id(99); },
    row => { row.state.exercises[0].sets[0].id = id(99); },
    row => { row.state.revision++; }, row => { row.state.exercises = [null]; },
    row => { row.history_start_revision = -1; }, row => { row.history_start_revision = row.revision + 1; }];
  for (const mutate of mutations) {
    load(); transform = (details, rows) => { if (details.table === "workout_sessions") mutate(rows[0]); return rows; };
    assert.equal(await fetchWorkoutSession(sessionId, owner), undefined);
  }
});

test("invalid event identities, acceptance metadata and revision receipts leave history incomplete", async () => {
  const mutations = [row => { row.user_id = otherOwner; }, row => { row.session_id = id(99); },
    row => { row.event.ownerUserId = otherOwner; }, row => { row.event.id = id(99); },
    row => { row.event.operation.operationId = id(99); }, row => { row.revision_before = 7; },
    row => { row.event.operation.expectedRevision = 7; }, row => { row.processed_at = "invalid"; },
    row => { row.event.status = "conflict"; }, row => { row.event = null; }];
  for (const mutate of mutations) {
    load(); transform = (details, rows) => { if (details.table === "workout_session_operations") mutate(rows[1]); return rows; };
    const result = await fetchWorkoutSession(sessionId, owner);
    assert.equal(result.history_complete, false, String(mutate));
    assert.equal(result.operation_history.length, 1, String(mutate));
  }
});

test("a newer undo link cannot taint an older anchored history fetch", async () => {
  load(2); history[1].event.undoneBy = id(999);
  // A third-revision undo committed after the session anchor was read. It is
  // excluded by revision and its mutable link is reconstructed from the prefix.
  history.push({ ...structuredClone(history[1]), operation_id: id(999), revision_before: 2, revision_after: 3 });
  const result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, true); assert.equal(result.operation_history.length, 2);
  assert.equal(result.operation_history[1].undoneBy, null);
});

test("accepted undo relationships are reconstructed and missing targets are incomplete", async () => {
  load(2);
  const target = history[1].event;
  const operation = { schemaVersion: 1, operationId: id(777), sessionId, ownerUserId: owner,
    expectedRevision: 2, createdAt: time, type: "operation.undo", payload: { targetOperationId: target.id } };
  const applied = applyWorkoutSessionOperation(sessions[0].state, operation, target); assert.equal(applied.ok, true);
  sessions[0].state = applied.value.state; sessions[0].status = applied.value.state.status; sessions[0].revision = 3;
  history.push({ operation_id: operation.operationId, session_id: sessionId, user_id: owner,
    outcome: "applied", protocol_version: 2, revision_before: 2, revision_after: 3, processed_at: time,
    event: { ...applied.value.event, status: "synced" } });
  let result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, true); assert.equal(result.operation_history[1].undoneBy, id(777));
  history[2].event.operation.payload.targetOperationId = id(999);
  result = await fetchWorkoutSession(sessionId, owner); assert.equal(result.history_complete, false);
});

test("legacy prefix boundary supports an empty or new hardened suffix without inventing events", async () => {
  load(4); sessions[0].history_start_revision = 4; history = [];
  let result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, true); assert.equal(result.history_start_revision, 4); assert.deepEqual(result.operation_history, []);
  load(5); sessions[0].history_start_revision = 4; history = history.slice(4);
  result = await fetchWorkoutSession(sessionId, owner);
  assert.equal(result.history_complete, true); assert.equal(result.operation_history.length, 1);
  assert.equal(result.operation_history[0].revision_before, 4);
});

test("transport failures cannot masquerade as a complete recovered session", async () => {
  readError = new Error("fixture read failed");
  await assert.rejects(fetchWorkoutSession(sessionId, owner), /fixture read failed/);
});
