// Isolated native PostgreSQL only. Never reads a DSN, .env, or hosted credentials.
// npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/workout-hardening.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { executeWorkoutSessionOperation } = require("../../application/workout-sessions/command-service.ts");
const { createInitialWorkoutSessionState } = require("../../domains/workout-session/index.ts");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter(item => /node_modules[/\\]\.bin$/.test(item)).map(item => path.dirname(item));
const resolve = name => require.resolve(name, { paths: [__dirname, ...packagePaths] });
const read = name => fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", name), "utf8").replace(/^\uFEFF/, "");
const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
const instant = "2026-12-21T10:00:00.000Z";
let passed = 0;
async function check(name, run) { await run(); passed++; console.log(`PASS ${passed}: ${name}`); }
const code = result => result?.error?.code;
const row = async (client, sql, args) => (await client.query(sql, args)).rows[0];
const json = value => value === null ? null : JSON.stringify(value);

/** The production application service and shared domain execute unchanged.
 * This adapter substitutes pg transport for Supabase HTTP, using real SQL RPCs.
 */
function repository(client) {
  return {
    async readReceipt(owner, id) {
      return row(client, "select operation,result from public.workout_session_operations where user_id=$1 and operation_id=$2", [owner, id]);
    },
    async readSession(owner, id) {
      const value = await row(client, "select id,user_id,snapshot,state,revision,history_start_revision from public.workout_sessions where user_id=$1 and id=$2", [owner, id]);
      if (value) { value.revision = Number(value.revision); value.history_start_revision = value.history_start_revision === null ? null : Number(value.history_start_revision); }
      return value;
    },
    async readTarget(owner, sessionId, id) {
      const value = await row(client, "select event from public.workout_session_operations where user_id=$1 and session_id=$2 and operation_id=$3 and outcome='applied'", [owner, sessionId, id]);
      return value?.event ?? undefined;
    },
    async commit(owner, operation, state, event, snapshot = null, error = null) {
      return (await row(client, "select public.commit_workout_session_operation($1::uuid,$2::jsonb,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb) as result",
        [owner, json(operation), json(state), json(event), json(snapshot), json(error)])).result;
    },
  };
}
function execute(client, operation, owner = ownerA) {
  return executeWorkoutSessionOperation(operation, owner, repository(client));
}
function snapshot(sessionId = randomUUID()) {
  return {
    schemaVersion: 1, sessionId, sourcePlanId: null, sourcePlanUpdatedAt: null,
    title: "Isolated database workout", dayNumber: 1, createdAt: instant,
    exercises: [{
      executionId: randomUUID(), exerciseId: "barbell-bench-press", exerciseSlug: "barbell-bench-press",
      name: { en: "Bench Press", ar: null }, targetMuscles: ["Chest"], repetitionUnit: "repetitions",
      loadUnit: "kg", prescribedLoadKg: 40,
      sets: [{ id: randomUUID(), number: 1 }, { id: randomUUID(), number: 2 }],
      repetitions: { min: 8, max: 12, unit: "repetitions" }, restSeconds: 90, notes: null,
    }],
  };
}
function operation(session, type, revision = 1, payload = {}, owner = ownerA, id = randomUUID()) {
  return { schemaVersion: 1, operationId: id, sessionId: session.sessionId, ownerUserId: owner,
    expectedRevision: revision, createdAt: instant, type, payload };
}
function setOperation(session, type = "set.complete", revision = 1, count = 8, setIndex = 0, id) {
  return operation(session, type, revision, { exerciseExecutionId: session.exercises[0].executionId,
    setId: session.exercises[0].sets[setIndex].id,
    performance: { unit: "repetitions", repetitions: count, load: { unit: "kg", value: 40 } } }, ownerA, id);
}
async function create(client, value = snapshot(), owner = ownerA) {
  const op = operation(value, "session.create", null, { snapshot: value }, owner, value.sessionId);
  const result = await execute(client, op, owner);
  assert.equal(result.ok, true, JSON.stringify(result));
  return { snapshot: value, operation: op, result };
}
async function canonical(client, sessionId) {
  const value = await row(client, "select state,revision,history_start_revision from public.workout_sessions where id=$1", [sessionId]);
  return { ...value, revision: Number(value.revision) };
}
async function assertConsistent(client, sessionId, revision) {
  const value = await canonical(client, sessionId);
  assert.equal(value.revision, revision);
  assert.equal(value.state.revision, revision);
  const { rows } = await client.query("select operation_id,operation,event,result,revision_before,revision_after,undo_target_id,undone_by from public.workout_session_operations where session_id=$1 and protocol_version=2 and outcome='applied' order by revision_after", [sessionId]);
  assert.equal(rows.length, revision, "one accepted operation for every canonical revision");
  assert.deepEqual(rows.map(entry => Number(entry.revision_after)), Array.from({ length: revision }, (_, i) => i + 1));
  for (const entry of rows) {
    assert.equal(entry.event.id, entry.operation_id);
    assert.equal(entry.result.receipt.operationId, entry.operation_id);
    assert.equal(entry.result.receipt.resultingRevision, Number(entry.revision_after));
    assert.equal(entry.event.status, "synced");
    assert.deepEqual(entry.result.operation, entry.operation);
    if (entry.undo_target_id) {
      const target = rows.find(other => other.operation_id === entry.undo_target_id);
      assert.equal(target.undone_by, entry.operation_id);
      assert.equal(target.event.undoneBy, entry.operation_id);
    }
  }
  assert.deepEqual(rows.at(-1).result.state, value.state);
}
async function asRole(client, role, owner) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [owner ?? ""]);
  if (role) await client.query(`set role ${role}`);
}
async function waitForLock(observer, pid) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const value = await row(observer, "select wait_event_type from pg_stat_activity where pid=$1", [pid]);
    if (value?.wait_event_type === "Lock") return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail("The competing PostgreSQL backend did not enter an actual lock wait");
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function fixture(client) {
  await client.query(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated,service_role;
  `);
  await client.query("insert into auth.users values($1),($2)", [ownerA, ownerB]);
  await client.query(read("0009_phase4_workout_execution.sql"));
  // Preserve a genuine Phase 4 shape, with its original receipt, across 0010.
  const legacy = snapshot();
  const state = createInitialWorkoutSessionState(legacy).value;
  const op = operation(legacy, "session.create", null, { snapshot: legacy }, ownerA, legacy.sessionId);
  const legacyReceipt = { ok: true, receipt: { receiptId: op.operationId, operationId: op.operationId,
    sessionId: legacy.sessionId, resultingRevision: 1, processedAt: instant }, state };
  await client.query("insert into public.workout_sessions(id,user_id,status,snapshot,state,revision,started_at,updated_at) values($1,$2,'active',$3,$4,1,$5,$5)",
    [legacy.sessionId, ownerA, json(legacy), json(state), instant]);
  await client.query("insert into public.workout_session_operations(operation_id,session_id,user_id,expected_revision,operation,outcome,result,created_at) values($1,$1,$2,null,$3,'applied',$4,$5)",
    [legacy.sessionId, ownerA, json({ ...op, materializedState: state }), json(legacyReceipt), instant]);
  await client.query(read("0010_phase4_1_workout_hardening.sql"));
  return { snapshot: legacy, result: legacyReceipt };
}

async function functionalChecks(client, legacy) {
  await asRole(client, "service_role");
  await check("0010 preserves legacy sessions, original receipt, and missing-history identity", async () => {
    const value = await canonical(client, legacy.snapshot.sessionId);
    assert.deepEqual(value.state, legacy.result.state);
    const stored = await row(client, "select result,event,protocol_version from public.workout_session_operations where operation_id=$1", [legacy.snapshot.sessionId]);
    assert.deepEqual(stored.result, legacy.result);
    assert.equal(stored.event, null);
    assert.equal(stored.protocol_version, 1);
    const original = operation(legacy.snapshot, "session.create", null, { snapshot: legacy.snapshot }, ownerA, legacy.snapshot.sessionId);
    assert.deepEqual(await execute(client, { ...original, materializedState: legacy.result.state }), legacy.result,
      "a Phase 4 retry returns its exact historical receipt without inventing hardened metadata");
    const undo = operation(legacy.snapshot, "operation.undo", 1, { targetOperationId: legacy.snapshot.sessionId });
    assert.equal(code(await execute(client, undo)), "operation_not_undoable");
    const edited = await execute(client, setOperation(legacy.snapshot));
    assert.equal(edited.ok, true);
    const recovered = await canonical(client, legacy.snapshot.sessionId);
    assert.equal(recovered.revision, 2);
    assert.equal(Number(recovered.history_start_revision), 1);
    const suffix = (await client.query("select event,revision_after from public.workout_session_operations where session_id=$1 and protocol_version=2 and outcome='applied' order by revision_after", [legacy.snapshot.sessionId])).rows;
    assert.equal(suffix.length, 1); assert.equal(Number(suffix[0].revision_after), 2);
    assert.equal(suffix[0].event.operation.type, "set.complete");
  });
  const current = await create(client);
  const value = current.snapshot;
  await check("shared server domain constructs canonical state and ignores forged client materialization", async () => {
    assert.deepEqual(current.result.state, createInitialWorkoutSessionState(value).value);
    const op = setOperation(value);
    const forged = { ...op, materializedState: { ...current.result.state, status: "cancelled", revision: 500 } };
    const result = await execute(client, forged);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.state.status, "active");
    assert.equal(result.state.revision, 2);
    assert.equal(result.state.exercises[0].sets[0].status, "completed");
    assert.equal("materializedState" in result.operation, false);
    await assertConsistent(client, value.sessionId, 2);
  });
  await check("malformed envelopes and invalid performance cannot mutate canonical state", async () => {
    const before = await canonical(client, value.sessionId);
    for (const changes of [
      { schemaVersion: 99 }, { operationId: "not-a-uuid" }, { expectedRevision: -1 },
      { ownerUserId: ownerB }, { payload: null }, { payload: {} },
      { type: "session.replace", payload: { state: {} } },
      { payload: { ...setOperation(value).payload, performance: { unit: "repetitions", repetitions: -4, load: null } } },
    ]) {
      const result = await execute(client, { ...setOperation(value, "set.edit", 2), ...changes });
      assert.equal(result.ok, false);
    }
    assert.deepEqual(await canonical(client, value.sessionId), before);
    await assertConsistent(client, value.sessionId, 2);
  });
  let completion;
  await check("lost response retries replay the original accepted operation and receipt without duplicate history", async () => {
    completion = setOperation(value, "set.complete", 2, 9, 1);
    const first = await execute(client, completion); // The transport may lose this result.
    assert.equal(first.ok, true);
    assert.deepEqual(await execute(client, completion), first);
    assert.equal((await row(client, "select count(*)::int n from public.workout_session_operations where operation_id=$1", [completion.operationId])).n, 1);
    assert.equal(code(await execute(client, { ...completion, payload: { ...completion.payload, performance: { ...completion.payload.performance, repetitions: 10 } } })), "idempotency_key_reuse");
    await assertConsistent(client, value.sessionId, 3);
  });
  await check("a second device reads persisted inverse history, compensates, and both reads converge", async () => {
    const history = await client.query("select event from public.workout_session_operations where session_id=$1 and protocol_version=2 and outcome='applied' order by revision_after", [value.sessionId]);
    const hydrated = history.rows.map(entry => entry.event);
    assert.equal(hydrated.length, 3);
    const target = hydrated.find(entry => entry.id === completion.operationId);
    assert.equal(target.inverse.kind, "set");
    const undo = operation(value, "operation.undo", 3, { targetOperationId: target.id });
    const result = await execute(client, undo);
    assert.equal(result.ok, true);
    assert.equal(result.state.exercises[0].sets[1].status, "pending");
    assert.equal(result.state.exercises[0].sets[0].status, "completed", "unrelated newer work survives");
    assert.deepEqual(await execute(client, undo), result);
    assert.equal(code(await execute(client, operation(value, "operation.undo", 4, { targetOperationId: target.id }))), "operation_already_undone");
    assert.deepEqual((await canonical(client, value.sessionId)).state, result.state);
    await assertConsistent(client, value.sessionId, 4);
  });
  await check("undo rejects unavailable, non-undoable, superseded, and terminal targets", async () => {
    const fixture = await create(client);
    const s = fixture.snapshot;
    assert.equal(code(await execute(client, operation(s, "operation.undo", 1, { targetOperationId: s.sessionId }))), "operation_not_undoable");
    assert.equal(code(await execute(client, operation(s, "operation.undo", 1, { targetOperationId: randomUUID() }))), "operation_not_undoable");
    assert.equal((await execute(client, { ...operation(s, "operation.undo", 1), payload: { targetOperationId: "wrong" } })).ok, false);
    const complete = setOperation(s);
    assert.equal((await execute(client, complete)).ok, true);
    assert.equal((await execute(client, setOperation(s, "set.edit", 2, 11))).ok, true);
    assert.equal(code(await execute(client, operation(s, "operation.undo", 3, { targetOperationId: complete.operationId }))), "operation_superseded");
    const edit = (await row(client, "select operation_id from public.workout_session_operations where session_id=$1 and revision_after=3", [s.sessionId])).operation_id;
    assert.equal((await execute(client, operation(s, "session.complete", 3))).ok, true);
    assert.equal((await execute(client, operation(s, "operation.undo", 4, { targetOperationId: edit }))).ok, false);
    await assertConsistent(client, s.sessionId, 4);
  });
  await check("rejected valid-domain operations and stale revisions persist explicit, idempotent outcomes", async () => {
    const s = (await create(client)).snapshot;
    const invalid = setOperation(s, "set.edit");
    const before = await canonical(client, s.sessionId);
    const rejected = await execute(client, invalid);
    assert.equal(rejected.ok, false);
    assert.deepEqual(await execute(client, invalid), rejected);
    const stored = await row(client, "select outcome,event,revision_after from public.workout_session_operations where operation_id=$1", [invalid.operationId]);
    assert.equal(stored.outcome, "rejected"); assert.equal(stored.event, null); assert.equal(stored.revision_after, null);
    assert.deepEqual(await canonical(client, s.sessionId), before);
    assert.equal((await execute(client, setOperation(s))).ok, true);
    const stale = operation(s, "session.pause", 1);
    const conflict = await execute(client, stale);
    assert.equal(code(conflict), "conflict");
    assert.equal(conflict.currentRevision, 2);
    assert.deepEqual(await execute(client, stale), conflict);
    await assertConsistent(client, s.sessionId, 2);
  });
  await check("constraint failures roll back state, operation, receipt, and undo linkage together", async () => {
    const s = (await create(client)).snapshot;
    const complete = setOperation(s);
    assert.equal((await execute(client, complete)).ok, true);
    const undo = operation(s, "operation.undo", 2, { targetOperationId: complete.operationId });
    const before = await canonical(client, s.sessionId);
    await asRole(client, null);
    await client.query(`create function public.workout_test_failure() returns trigger language plpgsql as $$
      begin raise exception 'private fixture failure' using errcode='23514'; end; $$;
      create trigger workout_test_failure before insert on public.workout_session_operations
      for each row execute function public.workout_test_failure();`);
    await asRole(client, "service_role");
    try {
      const failure = await execute(client, undo);
      assert.equal(failure.ok, false);
      assert.doesNotMatch(JSON.stringify(failure), /private fixture/);
      assert.deepEqual(await canonical(client, s.sessionId), before);
      assert.equal((await row(client, "select count(*)::int n from public.workout_session_operations where operation_id=$1", [undo.operationId])).n, 0);
      assert.equal((await row(client, "select undone_by from public.workout_session_operations where operation_id=$1", [complete.operationId])).undone_by, null);
    } finally {
      await asRole(client, null); await client.query("drop trigger workout_test_failure on public.workout_session_operations; drop function public.workout_test_failure()");
      await asRole(client, "service_role");
    }
    assert.equal((await execute(client, undo)).ok, true, "the rolled-back ID is safe to retry");
    await assertConsistent(client, s.sessionId, 3);
  });
  await check("revision-anchored history pages preserve a complete deterministic prefix during newer writes", async () => {
    const s = (await create(client)).snapshot;
    assert.equal((await execute(client, setOperation(s))).ok, true);
    for (let revision = 2; revision < 205; revision++) {
      assert.equal((await execute(client, setOperation(s, "set.edit", revision, 8 + revision % 4))).ok, true);
    }
    const anchor = (await canonical(client, s.sessionId)).revision;
    assert.equal(anchor, 205);
    const pages = [];
    let cursor = 0;
    while (cursor < anchor) {
      const entries = (await client.query(`select operation_id,event,revision_after from public.workout_session_operations
        where user_id=$1 and session_id=$2 and protocol_version=2 and outcome='applied'
        and revision_after>$3 and revision_after<=$4 order by revision_after limit 200`, [ownerA, s.sessionId, cursor, anchor])).rows;
      assert.ok(entries.length > 0);
      pages.push(entries);
      cursor = Number(entries.at(-1).revision_after);
      if (pages.length === 1) {
        assert.equal((await execute(client, setOperation(s, "set.edit", anchor, 12))).ok, true);
      }
    }
    assert.deepEqual(pages.map(page => page.length), [200, 5]);
    assert.deepEqual(pages.flat().map(entry => Number(entry.revision_after)), Array.from({ length: 205 }, (_, i) => i + 1));
    assert.equal(new Set(pages.flat().map(entry => entry.operation_id)).size, 205);
    assert.equal((await canonical(client, s.sessionId)).revision, 206);
    await assertConsistent(client, s.sessionId, 206);
  });
}

async function securityChecks(client) {
  await asRole(client, "service_role");
  const fixture = await create(client);
  const s = fixture.snapshot;
  await check("service path derives owner context and hides cross-user sessions, receipts, and undo targets", async () => {
    const correctEnvelope = setOperation(s);
    assert.equal((await execute(client, correctEnvelope, ownerB)).ok, false);
    const forgedOwner = { ...correctEnvelope, ownerUserId: ownerB };
    const denied = await execute(client, forgedOwner, ownerB);
    assert.equal(denied.ok, false);
    assert.equal("state" in denied, false);
    assert.equal((await execute(client, operation(s, "operation.undo", 1, { targetOperationId: s.sessionId }, ownerB), ownerB)).ok, false);
    assert.equal((await execute(client, correctEnvelope, "")).ok, false);
    await assertConsistent(client, s.sessionId, 1);
  });
  await check("authenticated and anonymous users cannot call state-replacement or trusted commit RPCs", async () => {
    for (const role of ["authenticated", "anon"]) {
      await asRole(client, role, role === "authenticated" ? ownerA : null);
      await assert.rejects(client.query("select public.apply_workout_session_operation($1,$2)", [s.sessionId, json({ ...fixture.operation, materializedState: fixture.result.state })]), /permission denied/);
      await assert.rejects(repository(client).commit(ownerA, fixture.operation, fixture.result.state, fixture.result.event, s), /permission denied/);
      await assert.rejects(client.query("update public.workout_sessions set revision=revision+1 where id=$1", [s.sessionId]), /permission denied/);
      await assert.rejects(client.query("delete from public.workout_session_operations where session_id=$1", [s.sessionId]), /permission denied/);
    }
  });
  await check("RLS isolates materialized state and history including operation receipts", async () => {
    await asRole(client, "authenticated", ownerB);
    assert.equal((await client.query("select * from public.workout_sessions where id=$1", [s.sessionId])).rows.length, 0);
    assert.equal((await client.query("select * from public.workout_session_operations where session_id=$1", [s.sessionId])).rows.length, 0);
    await asRole(client, "authenticated", ownerA);
    assert.equal((await client.query("select * from public.workout_sessions where id=$1", [s.sessionId])).rows.length, 1);
    assert.equal((await client.query("select * from public.workout_session_operations where session_id=$1", [s.sessionId])).rows.length, 1);
    await asRole(client, "authenticated", null);
    assert.equal((await client.query("select * from public.workout_sessions")).rows.length, 0);
    await asRole(client, "anon");
    await assert.rejects(client.query("select * from public.workout_session_operations"), /permission denied/);
    await asRole(client, "service_role");
  });
  await check("workout SECURITY DEFINER functions use an empty search path and least-privilege grants", async () => {
    const functions = (await client.query("select proname,prosecdef,proconfig from pg_proc join pg_namespace on pg_namespace.oid=pronamespace where nspname='public' and proname in ('apply_workout_session_operation','commit_workout_session_operation')")).rows;
    assert.equal(functions.length, 2);
    for (const fn of functions) { assert.equal(fn.prosecdef, true); assert.ok(fn.proconfig.some(value => value === 'search_path=""')); }
    const grants = await row(client, "select has_function_privilege('authenticated','public.commit_workout_session_operation(uuid,jsonb,jsonb,jsonb,jsonb,jsonb)','execute') browser, has_function_privilege('service_role','public.commit_workout_session_operation(uuid,jsonb,jsonb,jsonb,jsonb,jsonb)','execute') trusted");
    assert.equal(grants.browser, false); assert.equal(grants.trusted, true);
  });
}

async function concurrencyChecks(server, observer) {
  // pg_stat_activity reveals wait events only to the isolated cluster admin.
  // Competing business requests themselves always run as service_role.
  await asRole(observer, null);
  const left = server.getPgClient(), right = server.getPgClient();
  await left.connect(); await right.connect();
  await asRole(left, "service_role"); await asRole(right, "service_role");
  const rightPid = (await row(right, "select pg_backend_pid() pid")).pid;
  async function overlap(first, second, owner = ownerA) {
    await left.query("begin; set local statement_timeout='15s'");
    await right.query("begin; set local statement_timeout='15s'");
    try {
      const a = await execute(left, first);
      assert.equal(a.ok, true, JSON.stringify(a));
      const pending = execute(right, second, owner); pending.catch(() => {});
      await waitForLock(observer, rightPid);
      await left.query("commit");
      const b = await pending;
      await right.query("commit");
      return [a, b];
    } finally { await Promise.allSettled([left.query("rollback"), right.query("rollback")]); }
  }
  try {
    await check("native overlap: simultaneous session initialization creates one state and one durable operation", async () => {
      const s = snapshot();
      const createA = operation(s, "session.create", null, { snapshot: s }, ownerA, s.sessionId);
      const createB = { ...createA, operationId: randomUUID() };
      const [, loser] = await overlap(createA, createB);
      assert.equal(code(loser), "conflict");
      await assertConsistent(observer, s.sessionId, 1);
    });
    await check("native overlap 1: two operations with the same expected revision admit exactly one transition", async () => {
      const s = (await create(observer)).snapshot;
      const [a, b] = await overlap(setOperation(s), setOperation(s, "set.complete", 1, 9, 1));
      assert.equal(code(b), "conflict"); assert.equal(a.state.revision, 2);
      await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 2: simultaneous identical IDs and payloads return the original receipt", async () => {
      const s = (await create(observer)).snapshot; const op = setOperation(s);
      const [a, b] = await overlap(op, structuredClone(op));
      assert.deepEqual(b, a); await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 3: simultaneous identical IDs with different payloads reject reuse", async () => {
      const s = (await create(observer)).snapshot; const op = setOperation(s);
      const [a, b] = await overlap(op, setOperation(s, "set.complete", 1, 12, 0, op.operationId));
      assert.equal(code(b), "idempotency_key_reuse");
      assert.equal(a.state.exercises[0].sets[0].performance.repetitions, 8);
      await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 4: two devices editing the same completed set cannot lose the winning edit", async () => {
      const s = (await create(observer)).snapshot; assert.equal((await execute(observer, setOperation(s))).ok, true);
      const [, b] = await overlap(setOperation(s, "set.edit", 2, 10), setOperation(s, "set.edit", 2, 12));
      assert.equal(code(b), "conflict");
      assert.equal((await canonical(observer, s.sessionId)).state.exercises[0].sets[0].performance.repetitions, 10);
      await assertConsistent(observer, s.sessionId, 3);
    });
    await check("native overlap 5: two devices completing the same set produce one accepted completion", async () => {
      const s = (await create(observer)).snapshot;
      const [, b] = await overlap(setOperation(s), setOperation(s, "set.complete", 1, 11));
      assert.equal(code(b), "conflict"); await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 6: set completion racing cancellation preserves one canonical transition", async () => {
      const s = (await create(observer)).snapshot;
      const [, b] = await overlap(operation(s, "session.cancel"), setOperation(s));
      assert.equal(code(b), "conflict");
      const current = await canonical(observer, s.sessionId);
      assert.equal(current.state.status, "cancelled"); assert.equal(current.state.exercises[0].sets[0].status, "pending");
      await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 7: simultaneous compensating undos persist one inverse relationship", async () => {
      const s = (await create(observer)).snapshot; const complete = setOperation(s); await execute(observer, complete);
      const a = operation(s, "operation.undo", 2, { targetOperationId: complete.operationId });
      const b = operation(s, "operation.undo", 2, { targetOperationId: complete.operationId });
      const [winner, loser] = await overlap(a, b);
      assert.equal(code(loser), "conflict");
      assert.equal((await row(observer, "select undone_by from public.workout_session_operations where operation_id=$1", [complete.operationId])).undone_by, winner.operation.operationId);
      await assertConsistent(observer, s.sessionId, 3);
    });
    await check("native overlap 8: undo racing a newer edit cannot erase that edit", async () => {
      const s = (await create(observer)).snapshot; const complete = setOperation(s); await execute(observer, complete);
      const undo = operation(s, "operation.undo", 2, { targetOperationId: complete.operationId });
      const [, loser] = await overlap(setOperation(s, "set.edit", 2, 12), undo);
      assert.equal(code(loser), "conflict");
      assert.equal((await canonical(observer, s.sessionId)).state.exercises[0].sets[0].performance.repetitions, 12);
      assert.equal((await row(observer, "select undone_by from public.workout_session_operations where operation_id=$1", [complete.operationId])).undone_by, null);
      await assertConsistent(observer, s.sessionId, 3);
    });
    await check("native overlap 9: delayed stale delivery after a newer commit remains a durable conflict", async () => {
      const s = (await create(observer)).snapshot;
      const stale = setOperation(s, "set.complete", 1, 9, 1);
      await left.query("begin");
      const winner = await execute(left, setOperation(s)); assert.equal(winner.ok, true);
      // Capture a second device's old baseline while the writer is uncommitted.
      assert.equal((await canonical(right, s.sessionId)).revision, 1);
      await left.query("commit");
      const delivered = await execute(right, stale);
      assert.equal(code(delivered), "conflict");
      assert.deepEqual(await execute(right, stale), delivered);
      await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap 10: another user cannot access a session during its owner's open transaction", async () => {
      const s = (await create(observer)).snapshot;
      await left.query("begin");
      try {
        assert.equal((await execute(left, setOperation(s))).ok, true);
        const foreign = operation(s, "session.cancel", 1, {}, ownerB);
        const denied = await execute(right, foreign, ownerB);
        assert.equal(denied.ok, false); assert.equal("state" in denied, false);
        await asRole(right, "authenticated", ownerB);
        assert.equal((await right.query("select * from public.workout_sessions where id=$1", [s.sessionId])).rows.length, 0);
        assert.equal((await right.query("select * from public.workout_session_operations where session_id=$1", [s.sessionId])).rows.length, 0);
        await asRole(right, "service_role");
        await left.query("commit");
      } finally { await left.query("rollback"); }
      await assertConsistent(observer, s.sessionId, 2);
    });
    await check("native overlap: a first writer rollback permits the competing retry to apply once", async () => {
      const s = (await create(observer)).snapshot; const op = setOperation(s);
      await left.query("begin"); await right.query("begin");
      assert.equal((await execute(left, op)).ok, true);
      const pending = execute(right, op); pending.catch(() => {});
      await waitForLock(observer, rightPid); await left.query("rollback");
      assert.equal((await pending).ok, true); await right.query("commit");
      await assertConsistent(observer, s.sessionId, 2);
    });
  } finally {
    await Promise.allSettled([left.query("rollback"), right.query("rollback")]);
    await Promise.allSettled([left.end(), right.end()]);
  }
}

async function main() {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(resolve("embedded-postgres")).href);
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ironpulse-workout-hardening-"));
  const server = new EmbeddedPostgres({ databaseDir, port: await freePort(), user: "postgres", password: randomUUID(),
    persistent: true, postgresFlags: ["-h", "127.0.0.1"], initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {}, onError: () => {} });
  let client, started = false;
  try {
    await server.initialise(); await server.start(); started = true;
    client = server.getPgClient(); await client.connect();
    console.log(`Native PostgreSQL version: ${(await row(client, "show server_version")).server_version}`);
    const legacy = await fixture(client);
    await functionalChecks(client, legacy);
    await securityChecks(client);
    await concurrencyChecks(server, client);
    const s = (await create(client)).snapshot; const op = setOperation(s);
    const first = await execute(client, op); assert.equal(first.ok, true);
    await client.end(); client = null;
    await server.stop(); started = false; await server.start(); started = true;
    client = server.getPgClient(); await client.connect(); await asRole(client, "service_role");
    await check("committed operation, canonical state, and original receipt survive a PostgreSQL process restart", async () => {
      assert.deepEqual(await execute(client, op), first);
      await assertConsistent(client, s.sessionId, 2);
    });
    console.log(`RESULT: ${passed} native PostgreSQL integration groups passed; 12 controlled multi-connection races, pagination, RLS, atomic rollback, restart, and shared-domain processing verified.`);
  } finally {
    if (client) await client.end();
    if (started) await server.stop();
    console.log(`Isolated local PostgreSQL fixture retained at ${databaseDir}`);
  }
}
main().catch(error => { console.error(error); process.exit(1); });
