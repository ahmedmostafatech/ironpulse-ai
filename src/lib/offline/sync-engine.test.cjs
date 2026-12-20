// Run: npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/sync-engine.test.cjs
// These exercise IndexedDB transactions and network failure boundaries, without live credentials.
const assert = require("node:assert/strict");
const path = require("node:path");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter((item) => /node_modules[/\\]\.bin$/.test(item)).map((item) => path.dirname(item));
const dependency = (name) => require(require.resolve(name, { paths: [__dirname, ...packagePaths] }));
dependency("fake-indexeddb/auto");
dependency("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });

globalThis.window = globalThis;
globalThis.addEventListener = () => undefined;
globalThis.removeEventListener = () => undefined;
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://offline-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-key";

const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
let signedInUser = ownerA;
let authReads = 0;
const serverRows = new Map();
const receipts = new Set();
const workouts = new Map();
const calls = [];
let loseNextResponse = false;
let duringNextRpc;
const client = {
  auth: { getUser: async () => {
    authReads++;
    return { data: { user: { id: signedInUser } }, error: null };
  } },
  rpc(_name, payload) {
    return { abortSignal: async () => {
      assert.equal(payload.p_user_id, signedInUser, "a write must keep its captured account");
      calls.push(payload.p_client_mutation_id);
      const key = `${payload.p_user_id}:${payload.p_tracked_on}`;
      const row = serverRows.get(key) ?? { water_ml: 0, creatine_g: 0, protein_g: 0, calories: 0 };
      if (!receipts.has(payload.p_client_mutation_id)) {
        receipts.add(payload.p_client_mutation_id);
        row.water_ml = Math.max(0, row.water_ml + payload.p_water_ml_delta);
        if (payload.p_creatine_g !== null) row.creatine_g = payload.p_creatine_g;
        if (payload.p_protein_g !== null) row.protein_g = payload.p_protein_g;
        if (payload.p_calories !== null) row.calories = payload.p_calories;
        serverRows.set(key, row);
      }
      if (duringNextRpc) { const action = duringNextRpc; duringNextRpc = undefined; await action(); }
      if (loseNextResponse) { loseNextResponse = false; throw new Error("Wi-Fi response lost after commit"); }
      return { data: { ...row }, error: null };
    } };
  },
  from(table) {
    assert.equal(table, "workout_logs");
    return { delete: () => {
      const filters = {};
      const query = { eq: (key, value) => { filters[key] = value; return query; }, abortSignal: async () => {
        assert.equal(filters.user_id, signedInUser);
        workouts.delete(filters.id);
        if (loseNextResponse) { loseNextResponse = false; throw new Error("Delete response lost after commit"); }
        return { error: null };
      } };
      return query;
    }, upsert: (row) => ({ abortSignal: async () => {
      assert.equal(row.user_id, signedInUser);
      workouts.set(row.id, row);
      if (loseNextResponse) { loseNextResponse = false; throw new Error("Wi-Fi response lost after commit"); }
      return { error: null };
    } }) };
  },
};
const browserPath = require.resolve("../supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: { createClient: () => client } };
const { db } = require("./db.ts");
const engine = require("./sync-engine.ts");

async function reset() {
  db.close();
  await db.delete();
  await db.open();
  engine.setOfflineOwner(ownerA);
  signedInUser = ownerA;
  serverRows.clear(); receipts.clear(); workouts.clear(); calls.length = 0;
}

async function run() {
  await reset();
  const day = "2026-12-12";
  await engine.syncPendingMutations();
  assert.equal(authReads, 0, "an empty queue never calls Auth on dashboard load");
  const pendingSet = await engine.logWorkoutSet({ exercise_name_en: "Squat", set_number: 1, weight_kg: 20, reps: 8 });
  await engine.undoWorkoutSet(pendingSet.id);
  assert.equal((await db.workout_logs.get(pendingSet.id)).is_deleted, true, "undo immediately hides the local set");
  await engine.syncPendingMutations();
  assert.equal(authReads, 1, "a nonempty queue still verifies the current user");
  assert.equal(workouts.has(pendingSet.id), false, "undo while offline sends insert then deletion in order");
  assert.equal((await db.sync_queue.where("status").equals("synced").count()), 2);
  const syncedSet = await engine.logWorkoutSet({ exercise_name_en: "Row", set_number: 1, weight_kg: 10, reps: 10 });
  await engine.syncPendingMutations();
  await engine.undoWorkoutSet(syncedSet.id);
  loseNextResponse = true;
  await engine.syncPendingMutations();
  assert.equal(workouts.has(syncedSet.id), false, "remote deletion committed even with a lost response");
  await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  await engine.syncPendingMutations();
  assert.equal((await db.sync_queue.where("status").equals("synced").count()), 4, "acknowledged queue history remains durable");
  await engine.incrementWater(250, day);
  await engine.saveNutrition(130, 2100, day);
  assert.equal((await db.daily_trackers.get(`${ownerA}:${day}`)).water_ml, 250, "nutrition preserves hydration");
  await reset();
  await Promise.all(Array.from({ length: 20 }, () => engine.incrementWater(250, day)));
  assert.equal((await db.daily_trackers.get(`${ownerA}:${day}`)).water_ml, 5000);
  assert.equal(await db.sync_queue.count(), 20, "each tap gets its own immutable queue item");
  const queued = await db.sync_queue.toArray();
  assert.equal(new Set(queued.map((item) => item.client_mutation_id)).size, 20);
  const flushed = await engine.syncPendingMutations();
  assert.equal(flushed.synced, 20);
  assert.equal(serverRows.get(`${ownerA}:${day}`).water_ml, 5000);
  assert.deepEqual(calls, queued.map((item) => item.client_mutation_id), "sync follows commit order");

  await reset();
  await engine.incrementWater(250, day);
  duringNextRpc = () => engine.incrementWater(250, day);
  await engine.syncPendingMutations();
  const rapid = await db.daily_trackers.get(`${ownerA}:${day}`);
  assert.equal(rapid.water_ml, 500, "acknowledging an older mutation preserves newer taps");
  assert.equal(rapid.sync_state, "synced");
  assert.equal(serverRows.get(`${ownerA}:${day}`).water_ml, 500);

  await reset();
  await engine.incrementWater(250, day);
  await engine.incrementWater(250, day);
  loseNextResponse = true;
  const lost = await engine.syncPendingMutations();
  assert.equal(lost.failed, 1);
  assert.equal(lost.pending, 2, "failed head blocks later changes");
  assert.equal(calls.length, 1);
  await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  await engine.syncPendingMutations();
  assert.equal(serverRows.get(`${ownerA}:${day}`).water_ml, 500, "receipt prevents replaying a committed increment");
  assert.equal(calls[0], calls[1], "retry reuses its original idempotency key");

  await reset();
  await engine.logWorkoutSet({ exercise_name_en: "Squat", set_number: 1, weight_kg: 40, reps: 8 });
  loseNextResponse = true;
  await engine.syncPendingMutations();
  await db.sync_queue.toCollection().modify({ next_retry_at: 0 });
  await engine.syncPendingMutations();
  assert.equal(workouts.size, 1, "retrying a completed set never creates a second set");

  await reset();
  engine.setOfflineOwner(ownerA);
  await engine.incrementWater(250, day);
  engine.setOfflineOwner(ownerB);
  signedInUser = ownerB;
  await engine.incrementWater(250, day);
  engine.setOfflineOwner(null);
  await engine.incrementWater(250, day);
  engine.setOfflineOwner(ownerB);
  await engine.syncPendingMutations();
  assert.equal(await db.sync_queue.count(), 3, "queue retains both the other account's receipt and guest history");
  assert.equal(serverRows.has(`${ownerA}:${day}`), false);
  assert.equal(serverRows.get(`${ownerB}:${day}`).water_ml, 250);
  signedInUser = ownerA;
  engine.setOfflineOwner(ownerA);
  await engine.syncPendingMutations();
  assert.equal((await db.sync_queue.where("status").equals("cancelled").count()), 1, "guest data is never silently assigned to a login");

  await reset();
  await engine.incrementWater(250, day);
  const onClaim = (changes) => {
    if (changes.status === "in_flight") {
      signedInUser = ownerB;
      engine.setOfflineOwner(ownerB);
    }
  };
  db.sync_queue.hook("updating", onClaim);
  try {
    await engine.syncPendingMutations();
    assert.equal(calls.length, 0, "an account change while claiming a queue item prevents its send");
    assert.equal((await db.sync_queue.toArray())[0].status, "retry_wait");
  } finally { db.sync_queue.hook("updating").unsubscribe(onClaim); }

  await reset();
  const first = await engine.toggleCreatine(undefined, 5, day);
  const second = await engine.toggleCreatine(undefined, 5, day);
  assert.equal(first.creatine_taken, true);
  assert.equal(second.creatine_taken, false);
  await engine.syncPendingMutations();
  assert.equal(serverRows.get(`${ownerA}:${day}`).creatine_g, 0);
  await assert.rejects(() => engine.logWorkoutSet({ exercise_name_en: "Squat", set_number: 0, weight_kg: 40, reps: 8 }));
  assert.throws(() => engine.toggleCreatine(true, 101, day));

  db.close();
  await db.delete();
  const Dexie = require("dexie").default;
  const legacy = new Dexie("IronPulseAI");
  legacy.version(1).stores({
    exercises: "id, &slug, server_id, name_en, name_ar, *target_muscles, source",
    workout_plans: "id, owner_user_id, status, updated_at",
    workout_logs: "id, owner_user_id, sync_state, performed_at, workout_plan_id, exercise_slug",
    daily_trackers: "id, owner_user_id, tracked_on, sync_state",
    sync_queue: "++id, kind, record_id, owner_user_id, created_at, [owner_user_id+created_at]",
  });
  await legacy.open();
  await legacy.table("daily_trackers").put({ id: `${ownerA}:${day}`, owner_user_id: ownerA,
    tracked_on: day, water_ml: 250, creatine_g: 5, protein_g: 20, calories: 100, sync_state: "pending" });
  await legacy.table("sync_queue").add({ kind: "daily_tracker", record_id: `${ownerA}:${day}`,
    owner_user_id: ownerA, payload: { tracked_on: day, water_ml: 250, creatine_g: 5, protein_g: 20, calories: 100 },
    created_at: new Date().toISOString(), attempts: 0 });
  await legacy.table("workout_plans").put({ id: "legacy-plan", owner_user_id: ownerA, status: "active" });
  legacy.close();
  await db.open();
  assert.equal((await db.daily_trackers.get(`${ownerA}:${day}`)).creatine_taken, true);
  assert.equal((await db.sync_queue.toArray())[0].status, "pending");
  assert.equal((await db.sync_queue.toArray())[0].payload.legacy_snapshot, true);
  assert.equal((await db.active_plan.get("legacy-plan")).id, "legacy-plan");
  db.close();
  await db.delete();

  const version5 = new Dexie("IronPulseAI");
  version5.version(5).stores({
    exercises: "id, &slug, server_id, name_en, name_ar, primary_muscle, *secondary_muscles, *target_muscles, *equipment, difficulty, category, source",
    workout_plans: "id, owner_user_id, status, updated_at",
    active_plan: "id, owner_user_id, status, updated_at",
    saved_rag_answers: "id, owner_user_id, created_at",
    workout_logs: "id, owner_user_id, sync_state, performed_at, workout_plan_id, exercise_slug, client_mutation_id",
    daily_trackers: "id, owner_user_id, tracked_on, sync_state, client_mutation_id",
    sync_queue: "++id, kind, table, record_id, owner_user_id, created_at, status, &client_mutation_id, [owner_user_id+created_at]",
    sync_meta: "key",
    catalog_meta: "key",
    profiles: "id",
    readiness: "id, owner_user_id, tracked_on",
    coach_messages: "[user_id+id], user_id, [user_id+created_at], [user_id+sync_state]",
    coach_resets: "user_id",
  });
  await version5.open();
  await version5.table("profiles").put({ id: ownerA, profile: { user_id: ownerA, display_name: "Keep" }, dirty: false });
  await version5.table("sync_queue").bulkAdd([
    { kind: "workout_log", table: "workout_logs", operation: "insert", record_id: "recover", owner_user_id: ownerA,
      payload: {}, client_mutation_id: crypto.randomUUID(), status: "syncing", attempts: 2, created_at: new Date().toISOString() },
    { kind: "workout_log", table: "workout_logs", operation: "insert", record_id: "retry", owner_user_id: ownerA,
      payload: {}, client_mutation_id: crypto.randomUUID(), status: "failed", attempts: 3, created_at: new Date().toISOString() },
    { kind: "daily_tracker", table: "daily_trackers", operation: "update", record_id: "guest", owner_user_id: null,
      payload: {}, client_mutation_id: crypto.randomUUID(), status: "blocked", attempts: 0, created_at: new Date().toISOString() },
  ]);
  version5.close();
  await db.open();
  assert.equal((await db.profiles.get(ownerA)).profile.display_name, "Keep", "version 6 preserves profile rows");
  const upgraded = await db.sync_queue.orderBy("id").toArray();
  assert.deepEqual(upgraded.map(row => row.status), ["retry_wait", "retry_wait", "cancelled"]);
  assert.equal(upgraded[0].next_retry_at, 0, "abandoned syncing records become recoverable");
  db.close();
  await db.delete();
  console.log("PASS: concurrent local taps, lost-response retries, owner isolation, creatine toggles, v1/v5 upgrades preserve data and recover old queue states");
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
