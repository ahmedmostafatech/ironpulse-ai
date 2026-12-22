// Isolated native PostgreSQL. Never reads .env, a DSN, or hosted credentials.
// npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/nutrition.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { executeNutritionOperation } = require("../../application/nutrition/command-service.ts");
const { createFoodSnapshot, createRecipeSnapshot, unknownNutritionFacts, equalNutritionJson } = require("../../domains/nutrition/index.ts");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter(item => /node_modules[/\\]\.bin$/.test(item)).map(item => path.dirname(item));
const resolve = name => require.resolve(name, { paths: [__dirname, ...packagePaths] });
const read = name => fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", name), "utf8").replace(/^\uFEFF/, "");
const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
const instant = "2026-12-22T10:00:00.000Z";
let passed = 0, races = 0;
async function check(name, run) { await run(); passed++; console.log(`PASS ${passed}: ${name}`); }
const row = async (client, sql, args) => (await client.query(sql, args)).rows[0];
const code = result => result?.error?.code;
const json = value => value === null ? null : JSON.stringify(value);
function repository(client) {
  return {
    readReceipt: (owner, id) => row(client, "select operation,result from public.nutrition_operations where owner_user_id=$1 and operation_id=$2", [owner, id]),
    async readRecord(owner, id) {
      const value = await row(client, "select id,owner_user_id,entity_type,revision,document,updated_at from public.nutrition_records where owner_user_id=$1 and id=$2", [owner, id]);
      return value && { ...value, revision: Number(value.revision), updated_at: value.updated_at.toISOString() };
    },
    async commit(owner, operation, state, error = null) {
      return (await row(client, "select public.commit_nutrition_operation($1::uuid,$2::jsonb,$3::jsonb,$4::jsonb) result",
        [owner, json(operation), json(state), json(error)])).result;
    },
  };
}
const execute = (client, op, owner = ownerA) => executeNutritionOperation(op, owner, repository(client));
function food(id = randomUUID(), owner = ownerA) {
  return { schemaVersion: 1, id, ownerUserId: owner, kind: "food", createdAt: instant, updatedAt: instant,
    name: { en: "User entered food", ar: "طعام أدخله المستخدم" }, category: "custom", description: null,
    nutrition: { basis: { value: 100, unit: "g" }, facts: { calories: 200, proteinG: 8, carbohydrateG: null, fatG: 5, fiberG: null } },
    conversions: [{ unit: "piece", label: "One recorded piece", quantity: { value: 25, unit: "g" } }],
    gramsPerMilliliter: null, source: { kind: "label", reference: "User-supplied test label" }, quality: "label", imageRef: null };
}
function op(document, expectedRevision = null, operationId = randomUUID()) {
  return { schemaVersion: 1, operationId, ownerUserId: document.ownerUserId, entityId: document.id,
    entityType: document.kind, expectedRevision, createdAt: document.updatedAt, type: "nutrition.put", payload: { document } };
}
async function create(client, document = food()) {
  const operation = op(document); const result = await execute(client, operation, document.ownerUserId);
  assert.equal(result.ok, true, JSON.stringify(result));
  return { operation, result, document: result.state.document };
}
async function state(client, id) { return repository(client).readRecord(ownerA, id); }
async function consistent(client, id, revision) {
  const current = await state(client, id); assert.equal(current.revision, revision);
  const operations = (await client.query("select operation_id,result,revision_after from public.nutrition_operations where entity_id=$1 and outcome='applied' order by revision_after", [id])).rows;
  assert.deepEqual(operations.map(item => Number(item.revision_after)), Array.from({ length: revision }, (_, i) => i + 1));
  for (const item of operations) { assert.equal(item.result.receipt.operationId, item.operation_id); assert.equal(item.result.receipt.resultingRevision, Number(item.revision_after)); }
  assert.deepEqual(operations.at(-1).result.state, current);
}
async function role(client, name = null, owner = null) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [owner ?? ""]);
  if (name) await client.query(`set role ${name}`);
}
async function fixture(client) {
  await client.query(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated,service_role;`);
  await client.query("insert into auth.users values($1),($2)", [ownerA, ownerB]);
  await client.query(read("0009_phase4_workout_execution.sql"));
  await client.query(read("0010_phase4_1_workout_hardening.sql"));
  const legacyId = randomUUID();
  await client.query("insert into public.workout_sessions(id,user_id,status,snapshot,state,revision,started_at,updated_at,history_start_revision) values($1,$2,'active',$3,$3,7,$4,$4,7)",
    [legacyId, ownerA, json({ sessionId: legacyId, preserved: "unchanged Phase 4.1 data" }), instant]);
  const before = await row(client, "select * from public.workout_sessions where id=$1", [legacyId]);
  await client.query(read("0011_phase5_nutrition.sql"));
  await check("0011 adds nutrition without changing existing workout rows, permissions, or hardened RPC", async () => {
    assert.deepEqual(await row(client, "select * from public.workout_sessions where id=$1", [legacyId]), before);
    assert.equal((await row(client, "select has_function_privilege('authenticated','public.commit_workout_session_operation(uuid,jsonb,jsonb,jsonb,jsonb,jsonb)','execute') allowed")).allowed, false);
    assert.equal((await row(client, "select count(*)::int n from public.nutrition_records")).n, 0);
  });
}
async function functional(client) {
  await role(client, "service_role");
  const f = await create(client);
  await check("custom foods retain explicit units, null facts, label provenance, and canonical receipt", async () => {
    assert.deepEqual(f.document, f.operation.payload.document);
    assert.equal(f.result.state.document.nutrition.facts.carbohydrateG, null);
    assert.equal(f.result.receipt.revisionBefore, null); await consistent(client, f.document.id, 1);
  });
  await check("lost responses replay exact receipts; changed payload under same ID is rejected", async () => {
    assert.deepEqual(await execute(client, f.operation), f.result);
    const changed = structuredClone(f.operation); changed.payload.document.description = "different";
    assert.equal(code(await execute(client, changed)), "idempotency_key_reuse");
    await consistent(client, f.document.id, 1);
  });
  const meal = { schemaVersion: 1, id: randomUUID(), ownerUserId: ownerA, kind: "meal", createdAt: instant, updatedAt: instant,
    occurredAt: instant, timeZone: "Africa/Cairo", category: "custom category", notes: null,
    entries: [{ id: randomUUID(), quantity: { value: 1.5, unit: "piece" }, snapshot: createFoodSnapshot(f.document), nutrition: { ...unknownNutritionFacts(), calories: 999 } }] };
  const m = await create(client, meal);
  await check("server recomputes meal snapshots deterministically and preserves missing values", async () => {
    assert.equal(m.document.entries[0].nutrition.calories, 75);
    assert.equal(m.document.entries[0].nutrition.proteinG, 3);
    assert.equal(m.document.entries[0].nutrition.carbohydrateG, null);
    await consistent(client, meal.id, 1);
  });
  await check("catalog updates leave persisted historical meal snapshots unchanged", async () => {
    const edited = structuredClone(f.document); edited.nutrition.facts.calories = 900;
    assert.equal((await execute(client, op(edited, 1))).ok, true);
    assert.deepEqual((await state(client, meal.id)).document, m.document);
    await consistent(client, f.document.id, 2);
  });
  await check("quantity and metadata edits preserve snapshots; same-entry snapshot replacement is rejected durably", async () => {
    const edit = structuredClone(m.document); edit.category = "dinner"; edit.entries[0].quantity.value = 2;
    const applied = await execute(client, op(edit, 1)); assert.equal(applied.ok, true);
    assert.equal(applied.state.document.entries[0].nutrition.calories, 100);
    const forged = structuredClone(applied.state.document); forged.entries[0].snapshot.nutrition.facts.calories = 500;
    const invalid = op(forged, 2); const result = await execute(client, invalid);
    assert.equal(code(result), "historical_snapshot"); assert.deepEqual(await execute(client, invalid), result);
    await consistent(client, meal.id, 2);
  });
  await check("entry removal persists and stale revisions return idempotent canonical conflicts", async () => {
    const current = await state(client, meal.id); const empty = { ...current.document, entries: [] };
    assert.equal((await execute(client, op(empty, 2))).ok, true);
    const stale = op(current.document, 2); const conflict = await execute(client, stale);
    assert.equal(code(conflict), "conflict"); assert.equal(conflict.currentRevision, 3);
    assert.deepEqual(await execute(client, stale), conflict); await consistent(client, meal.id, 3);
  });
  await check("recipes calculate ingredient totals server-side and later recipe edits preserve logged copies", async () => {
    const source = food();
    const recipe = { ...source, kind: "recipe", composition: "composite", yield: { value: 250, unit: "g" }, servingCount: 2,
      ingredients: [{ id: randomUUID(), quantity: { value: 250, unit: "g" }, snapshot: createFoodSnapshot(source) }] };
    const result = await create(client, recipe);
    assert.equal(result.document.nutrition.facts.calories, 500);
    const logged = { ...meal, id: randomUUID(), entries: [{ id: randomUUID(), quantity: { value: 1, unit: "serving" },
      snapshot: createRecipeSnapshot(result.document), nutrition: unknownNutritionFacts() }] };
    const history = await create(client, logged); assert.equal(history.document.entries[0].nutrition.calories, 250);
    const changed = structuredClone(result.document); changed.ingredients[0].quantity.value = 100;
    assert.equal((await execute(client, op(changed, 1))).ok, true);
    assert.deepEqual((await state(client, history.document.id)).document, history.document);
  });
  await check("nutrition goals require explicit values and preserve unknown targets", async () => {
    const goals = { schemaVersion: 1, id: ownerA, ownerUserId: ownerA, kind: "goals", createdAt: instant, updatedAt: instant,
      targets: { ...unknownNutritionFacts(), proteinG: 95 }, provenance: { source: "user_reported", recordedOn: "2026-12-22" } };
    const result = await create(client, goals); assert.equal(result.document.targets.calories, null);
    assert.equal((await execute(client, op({ ...goals, id: randomUUID() }))).ok, false);
  });
  await check("invalid mass-volume conversion rejects atomically without creating a meal", async () => {
    const bad = structuredClone(meal); bad.id = randomUUID(); bad.entries[0].quantity.unit = "ml";
    const operation = op(bad), result = await execute(client, operation);
    assert.equal(code(result), "invalid_conversion"); assert.equal(await state(client, bad.id), undefined);
    assert.deepEqual(await execute(client, operation), result);
  });
  await check("receipt insertion failure rolls back aggregate and command atomically, then permits same-ID retry", async () => {
    const operation = op(food());
    await role(client); await client.query(`create function public.nutrition_fixture_failure() returns trigger language plpgsql as $$
      begin raise exception 'private fixture sentinel' using errcode='23514'; end; $$;
      create trigger nutrition_fixture_failure before insert on public.nutrition_operations
      for each row execute function public.nutrition_fixture_failure();`);
    await role(client, "service_role");
    try {
      const result = await execute(client, operation); assert.equal(code(result), "constraint_failure");
      assert.doesNotMatch(JSON.stringify(result), /private|sentinel/);
      assert.equal(await state(client, operation.entityId), undefined);
      assert.equal((await row(client, "select count(*)::int n from public.nutrition_operations where operation_id=$1", [operation.operationId])).n, 0);
    } finally {
      await role(client); await client.query("drop trigger nutrition_fixture_failure on public.nutrition_operations; drop function public.nutrition_fixture_failure()");
      await role(client, "service_role");
    }
    assert.equal((await execute(client, operation)).ok, true); await consistent(client, operation.entityId, 1);
  });
}
async function security(client) {
  await role(client, "service_role"); const a = await create(client), b = await create(client, food(randomUUID(), ownerB));
  await check("RLS permits only the signed-in owner's aggregates and receipts", async () => {
    for (const [owner, own, foreign] of [[ownerA, a, b], [ownerB, b, a]]) {
      await role(client, "authenticated", owner);
      assert.equal((await client.query("select * from public.nutrition_records where id=$1", [own.document.id])).rows.length, 1);
      assert.equal((await client.query("select * from public.nutrition_records where id=$1", [foreign.document.id])).rows.length, 0);
      assert.equal((await client.query("select * from public.nutrition_operations where entity_id=$1", [foreign.document.id])).rows.length, 0);
    }
  });
  await check("browser roles cannot write tables or call privileged nutrition commit RPC", async () => {
    for (const name of ["anon", "authenticated"]) {
      await role(client, name, ownerA);
      await assert.rejects(client.query("select public.commit_nutrition_operation($1,null,null,null)", [ownerA]), /permission denied/);
      await assert.rejects(client.query("delete from public.nutrition_records"), /permission denied/);
      await assert.rejects(client.query("update public.nutrition_records set revision=1"), /permission denied/);
      await assert.rejects(client.query("insert into public.nutrition_operations(operation_id) values($1)", [randomUUID()]), /permission denied/);
    }
  });
  await check("verified owner mismatch and foreign aggregate IDs cannot leak or alter another account", async () => {
    await role(client, "service_role");
    assert.equal(code(await execute(client, a.operation, ownerB)), "unauthorized");
    const foreign = food(a.document.id, ownerB), result = await execute(client, op(foreign), ownerB);
    assert.equal(code(result), "entity_not_found"); assert.equal("state" in result, false);
    assert.equal(equalNutritionJson((await state(client, a.document.id)).document, a.document), true);
  });
}
async function waitForLock(observer, pid) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await row(observer, "select wait_event_type from pg_stat_activity where pid=$1", [pid]))?.wait_event_type === "Lock") return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail("Competing native PostgreSQL backend did not enter a real lock wait");
}
async function concurrency(server, observer) {
  const left = server.getPgClient(), right = server.getPgClient(); await Promise.all([left.connect(), right.connect()]);
  // Only the isolated cluster admin can observe another backend's lock waits.
  // The competing application requests execute as the actual service role.
  await role(left, "service_role"); await role(right, "service_role"); await role(observer);
  const rightPid = (await row(right, "select pg_backend_pid() pid")).pid;
  async function overlap(a, b, rollback = false) {
    races++; await left.query("begin"); await right.query("begin");
    try {
      const first = await execute(left, a); assert.equal(first.ok, true, JSON.stringify(first));
      const pending = execute(right, b); pending.catch(() => {}); await waitForLock(observer, rightPid);
      await left.query(rollback ? "rollback" : "commit"); const second = await pending; await right.query("commit");
      return [first, second];
    } finally { await Promise.allSettled([left.query("rollback"), right.query("rollback")]); }
  }
  try {
    await check("native overlap: duplicate create deliveries produce one original receipt and one revision", async () => {
      const operation = op(food()), [a, b] = await overlap(operation, operation);
      assert.deepEqual(a, b); await consistent(observer, operation.entityId, 1);
    });
    await check("native overlap: same idempotency ID with different payload fails after lock release", async () => {
      const operation = op(food()), changed = structuredClone(operation); changed.payload.document.description = "changed";
      const [, loser] = await overlap(operation, changed); assert.equal(code(loser), "idempotency_key_reuse");
      await consistent(observer, operation.entityId, 1);
    });
    await check("native overlap: independent create IDs for one aggregate yield one durable conflict", async () => {
      const document = food(), [a, b] = await overlap(op(document), op(document));
      assert.equal(code(b), "conflict"); assert.equal(b.currentRevision, 1); assert.deepEqual(b.state, a.state);
      await consistent(observer, document.id, 1);
    });
    await check("native overlap: concurrent edits preserve winner and recoverable loser payload", async () => {
      const fixture = await create(observer); const a = { ...fixture.document, description: "device A" }, b = { ...fixture.document, description: "device B" };
      const loser = op(b, 1), [, result] = await overlap(op(a, 1), loser);
      assert.equal(code(result), "conflict"); assert.equal(result.state.document.description, "device A");
      const receipt = await repository(observer).readReceipt(ownerA, loser.operationId);
      assert.equal(receipt.operation.payload.document.description, "device B"); await consistent(observer, a.id, 2);
    });
    await check("native overlap: first writer rollback allows waiting same-ID delivery to apply once", async () => {
      const operation = op(food()), [, result] = await overlap(operation, operation, true);
      assert.equal(result.ok, true); await consistent(observer, operation.entityId, 1);
    });
  } finally { await Promise.allSettled([left.end(), right.end()]); }
}
async function freePort() {
  const server = net.createServer(); await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function main() {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(resolve("embedded-postgres")).href);
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ironpulse-nutrition-"));
  const server = new EmbeddedPostgres({ databaseDir, port: await freePort(), user: "postgres", password: randomUUID(), persistent: true,
    postgresFlags: ["-h", "127.0.0.1"], initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
  let client, started = false;
  try {
    await server.initialise(); await server.start(); started = true; client = server.getPgClient(); await client.connect();
    console.log(`Native PostgreSQL version: ${(await row(client, "show server_version")).server_version}`);
    await fixture(client); await functional(client); await security(client); await concurrency(server, client);
    const f = await create(client); await client.end(); client = null; await server.stop(); started = false; await server.start(); started = true;
    client = server.getPgClient(); await client.connect(); await role(client, "service_role");
    await check("aggregate and original receipt survive PostgreSQL process restart", async () => {
      assert.deepEqual(await execute(client, f.operation), f.result); await consistent(client, f.document.id, 1);
    });
    console.log(`RESULT: ${passed} native PostgreSQL integration groups passed; ${races} controlled multi-connection races, RLS, snapshots, atomic rollback, and restart verified.`);
  } finally {
    if (client) await client.end(); if (started) await server.stop();
    console.log(`Isolated local PostgreSQL fixture retained at ${databaseDir}`);
  }
}
main().catch(error => { console.error(error); process.exit(1); });
