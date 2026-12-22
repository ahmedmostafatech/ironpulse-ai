const assert = require("node:assert/strict");
const { test, beforeEach, after } = require("node:test");
const path = require("node:path");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter((item) => /node_modules[/\\]\.bin$/.test(item)).map((item) => path.dirname(item));
const dependency = (name) => require(require.resolve(name, { paths: [__dirname, ...packagePaths] }));
dependency("fake-indexeddb/auto");
dependency("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });

const { db } = require("../../lib/offline/db.ts");
const { setOfflineOwner } = require("../../lib/offline/sync.ts");
const service = require("./service.ts");

const owner = "10000000-0000-4000-8000-000000000001";
const otherOwner = "10000000-0000-4000-8000-000000000002";
const planId = "20000000-0000-4000-8000-000000000001";
const plan = {
  id: planId, owner_user_id: owner, title: "Strength plan", status: "active",
  created_at: "2026-12-21T10:00:00.000Z", updated_at: "2026-12-21T10:00:00.000Z",
  plan: { days: [{ day: 1, name: "Upper body", exercises: [{
    exercise_id: "barbell-bench-press", exercise_slug: "barbell-bench-press", name_en: "Bench press", name_ar: "ضغط",
    target_muscles: ["chest"], sets: 2, reps_min: 8, reps_max: 12, rest_seconds: 90,
    starting_weight_kg: 40, load_unit: "kg", rep_unit: "repetitions",
  }] }] },
};

beforeEach(async () => {
  db.close(); await db.delete(); await db.open(); setOfflineOwner(owner);
});
after(async () => { setOfflineOwner(null); db.close(); await db.delete(); });

test("session creation is stable and atomically queues one create operation", async () => {
  const id = "30000000-0000-4000-8000-000000000001";
  const first = await service.startWorkoutSession(plan, 1, owner, id);
  const second = await service.startWorkoutSession(plan, 1, owner, id);
  assert.equal(first.id, second.id); assert.deepEqual(second.snapshot, first.snapshot);
  assert.equal(await db.workout_sessions.count(), 1);
  assert.equal(await db.workout_session_operations.count(), 1);
  assert.equal(await db.sync_queue.where("client_mutation_id").equals(id).count(), 1);
});

test("set completion and undo are durable compensating operations", async () => {
  const session = await service.startWorkoutSession(plan, 1, owner, "30000000-0000-4000-8000-000000000002");
  const exercise = session.state.exercises[0]; const set = exercise.sets[0];
  await service.completeWorkoutSet(session.id, exercise.executionId, set.id, {
    unit: "repetitions", repetitions: 10, load: { value: 42.5, unit: "kg" },
  });
  assert.equal((await service.getWorkoutSession(session.id, owner)).state.exercises[0].sets[0].status, "completed");
  const operation = await db.workout_session_operations.where("sessionId").equals(session.id)
    .filter((row) => row.operation.type === "set.complete").first();
  assert.ok(operation); await service.undoWorkoutSessionOperation(session.id, operation.id);
  assert.equal((await service.getWorkoutSession(session.id, owner)).state.exercises[0].sets[0].status, "pending");
  assert.equal(await db.sync_queue.where("record_id").equals(session.id).count(), 3);
});

test("account boundaries prevent another account from reading or mutating a session", async () => {
  const session = await service.startWorkoutSession(plan, 1, owner, "30000000-0000-4000-8000-000000000003");
  setOfflineOwner(otherOwner); assert.equal(await service.getWorkoutSession(session.id, otherOwner), undefined);
  await assert.rejects(() => service.completeWorkoutSet(session.id, session.state.exercises[0].executionId,
    session.state.exercises[0].sets[0].id, { unit: "repetitions", repetitions: 8, load: null }));
});
