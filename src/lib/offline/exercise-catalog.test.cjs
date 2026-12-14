// npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/exercise-catalog.test.cjs
const assert = require("node:assert/strict");
const path = require("node:path");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter((item) => /node_modules[/\\]\.bin$/.test(item)).map((item) => path.dirname(item));
const dependency = (name) => require(require.resolve(name, { paths: [__dirname, ...packagePaths] }));
dependency("fake-indexeddb/auto");
dependency("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
globalThis.window = globalThis;
const Dexie = require("dexie").default;
const catalog = require("../../data/exercises-full.json");
const { db, seedExerciseLibrary } = require("./db.ts");
const { searchExercises, exerciseFilterOptions } = require("./exercise-search.ts");
const { muscleNames, equipmentNames } = require("./exercise-labels.ts");
const { egyptianTechnique } = require("../../components/exercise-technique.ts");

async function run() {
  db.close();
  await db.delete();
  assert.ok(catalog.length >= 870, "the full upstream catalog must be bundled");
  const legacy = new Dexie("IronPulseAI");
  legacy.version(1).stores({
    exercises: "id, &slug, server_id, name_en, name_ar, *target_muscles, source",
    workout_plans: "id, owner_user_id, status, updated_at",
    workout_logs: "id, owner_user_id, sync_state, performed_at, workout_plan_id, exercise_slug",
    daily_trackers: "id, owner_user_id, tracked_on, sync_state",
    sync_queue: "++id, kind, record_id, owner_user_id, created_at, [owner_user_id+created_at]",
  });
  await legacy.open();
  const sample = catalog.find((item) => item.image_urls.length > 0);
  await legacy.table("exercises").put({
    ...sample, id: "existing-server-uuid", server_id: "server-reference",
    name_en: "Remotely refreshed name", target_muscles: [sample.primary_muscle],
    is_active: true, source: "remote", image_urls: ["https://old.invalid/image.jpg"],
  });
  await legacy.table("exercises").put({ id: "old-placeholder", slug: "old-placeholder", source: "seed", is_active: true });
  await legacy.table("workout_logs").put({ id: "saved-log", exercise_id: "existing-server-uuid", exercise_slug: sample.slug });
  legacy.close();
  const results = await Promise.all([seedExerciseLibrary(), seedExerciseLibrary()]);
  assert.equal(results[0], catalog.length);
  assert.equal(results[1], catalog.length, "concurrent seeding shares one transaction");
  const rows = await db.exercises.filter((item) => item.is_active).toArray();
  assert.equal(rows.length, catalog.length);
  assert.equal((await db.exercises.where("slug").equals(sample.slug).first()).id, "existing-server-uuid");
  assert.equal((await db.exercises.get("existing-server-uuid")).name_en, "Remotely refreshed name");
  assert.deepEqual((await db.exercises.get("existing-server-uuid")).image_urls, sample.image_urls);
  assert.equal((await db.workout_logs.get("saved-log")).exercise_id, "existing-server-uuid");
  assert.equal((await db.exercises.get("old-placeholder")).is_active, false);
  assert.equal(await seedExerciseLibrary(), 0, "unchanged catalogs do not rewrite IndexedDB");
  db.close();
  assert.equal(await seedExerciseLibrary(), 0, "initialization reopens a closed database without rewriting the catalog");
  assert.ok(db.isOpen(), "initialization leaves the database open for dependent queries");
  const found = await searchExercises({ muscle: sample.primary_muscle, equipment: sample.equipment[0] });
  assert.ok(found.some((row) => row.slug === sample.slug));
  assert.ok(found.every((row) => row.primary_muscle === sample.primary_muscle && row.equipment.includes(sample.equipment[0])));
  const options = await exerciseFilterOptions();
  assert.equal(options.count, catalog.length);
  assert.ok(options.muscles.includes(sample.primary_muscle));
  assert.ok(options.muscles.every((name) => muscleNames[name]), "every muscle has an Egyptian label");
  assert.ok(options.equipment.every((name) => equipmentNames[name]), "every equipment filter has an Egyptian label");
  const curls = await searchExercises({ query: "الباي دمبل" });
  assert.ok(curls.some((row) => row.primary_muscle === "Biceps" && row.equipment.includes("dumbbell")));
  for (const row of rows) {
    const cues = egyptianTechnique(row);
    assert.ok(cues, row.slug);
    assert.doesNotMatch(cues, /[\u064b-\u065f\u0670]/u, row.slug);
  }
  assert.ok(rows.every((row) => row.image_urls.every((url) => /^\/exercises\//.test(url))));
  console.log(`PASS: ${catalog.length} indexed exercises, v1 upgrade, reference preservation, remote metadata, local images, idempotent seeding, compound filters`);
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  db.close();
  await db.delete();
});
