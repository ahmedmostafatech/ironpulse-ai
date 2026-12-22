// Shared-domain/server orchestration checks using a controlled repository.
// Transaction isolation and RLS are exercised separately by workout-hardening.test.cjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { executeWorkoutSessionOperation } from "./command-service";
import { createInitialWorkoutSessionState, type WorkoutPrescriptionSnapshot,
  type WorkoutSessionOperation, type WorkoutSessionOperationRecord, type WorkoutSessionState } from "../../domains/workout-session";
import type { WorkoutCommandRepository } from "../../infrastructure/supabase/workout-command-repository";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1), other = id(2), time = "2026-12-22T10:00:00.000Z";
const snapshot: WorkoutPrescriptionSnapshot = { schemaVersion: 1, sessionId: id(3), sourcePlanId: null,
  sourcePlanUpdatedAt: null, title: "Server test", dayNumber: 1, createdAt: time,
  exercises: [{ executionId: id(4), exerciseId: "bench", exerciseSlug: "bench", name: { en: "Bench", ar: null },
    targetMuscles: ["Chest"], repetitionUnit: "repetitions", loadUnit: "kg", prescribedLoadKg: 40,
    sets: [{ id: id(5), number: 1 }], repetitions: { min: 8, max: 12, unit: "repetitions" }, restSeconds: 60, notes: null }] };
const initial = createInitialWorkoutSessionState(snapshot);
if (!initial.ok) throw new Error("Invalid test fixture");
const baseline = initial.value;
function command(type: "set.complete" | "set.edit" = "set.complete"): WorkoutSessionOperation {
  return { schemaVersion: 1, operationId: id(10), sessionId: snapshot.sessionId, ownerUserId: owner,
    expectedRevision: 1, createdAt: time, type,
    payload: { exerciseExecutionId: id(4), setId: id(5), performance: { unit: "repetitions", repetitions: 10, load: null } } };
}
function accepted(operation: WorkoutSessionOperation, state: WorkoutSessionState, event: WorkoutSessionOperationRecord) {
  return { ok: true, protocolVersion: 2, operation, state, event: { ...event, status: "synced" },
    receipt: { receiptId: operation.operationId, operationId: operation.operationId, sessionId: operation.sessionId,
      ownerUserId: owner, revisionBefore: operation.expectedRevision, resultingRevision: state.revision, processedAt: time } };
}
function setup(state = baseline) {
  const commits: Parameters<WorkoutCommandRepository["commit"]>[] = [];
  let previous: Awaited<ReturnType<WorkoutCommandRepository["readReceipt"]>>;
  let target: unknown;
  let override: unknown;
  let fail = false;
  const repository: WorkoutCommandRepository = {
    readReceipt: async () => previous,
    readSession: async () => ({ id: snapshot.sessionId, user_id: owner, snapshot, state, revision: state.revision, history_start_revision: 0 }),
    readTarget: async () => target,
    commit: async (...args) => {
      commits.push(args);
      if (fail) throw new Error("Private database fixture error");
      if (override !== undefined) return override;
      const [, operation, next, event, , error] = args;
      if (error?.code === "conflict") return { ok: false, protocolVersion: 2, error, currentRevision: state.revision, state };
      if (error) return { ok: false, protocolVersion: 2, error };
      assert.ok(next && event);
      return accepted(operation, next, event);
    },
  };
  return { repository, commits, previous: (value: typeof previous) => { previous = value; },
    target: (value: unknown) => { target = value; }, override: (value: unknown) => { override = value; }, fail: () => { fail = true; } };
}

test("server derives canonical creation and set state while discarding a forged materialized prediction", async () => {
  const fixture = setup(); const op = command();
  const result = await executeWorkoutSessionOperation({ ...op, materializedState: { revision: 999, status: "cancelled" } }, owner, fixture.repository) as any;
  assert.equal(result.ok, true); assert.equal(result.state.status, "active"); assert.equal(result.state.revision, 2);
  assert.equal(result.state.exercises[0].sets[0].performance.repetitions, 10);
  assert.equal("materializedState" in fixture.commits[0][1], false);
  const create: WorkoutSessionOperation = { schemaVersion: 1, operationId: id(12), sessionId: snapshot.sessionId,
    ownerUserId: owner, expectedRevision: null, createdAt: time, type: "session.create", payload: { snapshot } };
  const created = await executeWorkoutSessionOperation({ ...create, materializedState: result.state }, owner, fixture.repository) as any;
  assert.equal(created.state.revision, 1); assert.equal(created.state.exercises[0].sets[0].status, "pending");
  assert.deepEqual(fixture.commits[1][4], snapshot);
});

test("owner spoofing, expired identity and malformed schema never reach a commit", async () => {
  for (const [value, identity, expected] of [
    [{ ...command(), ownerUserId: other }, owner, "unauthorized"], [command(), "", "unauthenticated"],
    [{ ...command(), schemaVersion: 2 }, owner, "invalid_input"],
    [{ ...command(), payload: { performance: null } }, owner, "invalid_input"],
    [{ ...command(), payload: { ...(command() as any).payload, unexpected: true } }, owner, "invalid_input"],
  ] as const) {
    const fixture = setup();
    assert.deepEqual(await executeWorkoutSessionOperation(value, identity, fixture.repository), { ok: false, error: { code: expected } });
    assert.equal(fixture.commits.length, 0);
  }
});

test("invalid transitions and missing undo history record explicit rejection without candidate state", async () => {
  for (const op of [command("set.edit"), { ...command(), type: "operation.undo", payload: { targetOperationId: id(90) } }]) {
    const fixture = setup(); const result = await executeWorkoutSessionOperation(op, owner, fixture.repository) as any;
    assert.equal(result.ok, false); assert.ok(["set_not_completed", "operation_not_undoable"].includes(result.error.code));
    assert.equal(fixture.commits[0][2], null); assert.equal(fixture.commits[0][3], null);
  }
});

test("stale revision returns the transaction's explicit canonical conflict", async () => {
  const fixture = setup({ ...baseline, revision: 2 });
  const result = await executeWorkoutSessionOperation(command(), owner, fixture.repository) as any;
  assert.equal(result.error.code, "conflict"); assert.equal(result.currentRevision, 2);
  assert.equal(fixture.commits[0][2], null);
});

test("CAS conflict after a valid server read never reports the optimistic candidate accepted", async () => {
  const fixture = setup(); const state = { ...baseline, revision: 2 };
  fixture.override({ ok: false, protocolVersion: 2, error: { code: "conflict" }, currentRevision: 2, state });
  const result = await executeWorkoutSessionOperation(command(), owner, fixture.repository) as any;
  assert.equal(result.ok, false); assert.deepEqual(result.state, state);
});

test("lost-response retry returns original accepted result and different payload reuses fail", async () => {
  const fixture = setup(); const op = command();
  const original = await executeWorkoutSessionOperation(op, owner, fixture.repository);
  fixture.previous({ operation: op, result: original });
  assert.deepEqual(await executeWorkoutSessionOperation(op, owner, fixture.repository), original);
  const changed = { ...op, payload: { ...(op as any).payload, performance: { unit: "repetitions", repetitions: 12, load: null } } };
  assert.deepEqual(await executeWorkoutSessionOperation(changed, owner, fixture.repository), { ok: false, error: { code: "idempotency_key_reuse" } });
  assert.equal(fixture.commits.length, 1);
});

test("original legacy receipt survives canonical input conversion without inventing accepted protocol history", async () => {
  const fixture = setup(); const op = command();
  const original = await executeWorkoutSessionOperation(op, owner, fixture.repository) as any;
  const legacy = { ok: true, receipt: { receiptId: op.operationId, operationId: op.operationId,
    sessionId: op.sessionId, resultingRevision: 2, processedAt: time }, state: original.state };
  fixture.repository.readSession = async () => ({ id: snapshot.sessionId, user_id: owner, snapshot, state: original.state, revision: 2, history_start_revision: 2 });
  fixture.previous({ operation: { ...op, materializedState: { legacy: true } }, result: legacy });
  fixture.commits.length = 0;
  assert.deepEqual(await executeWorkoutSessionOperation(op, owner, fixture.repository), legacy);
  assert.equal(fixture.commits.length, 0);
});

test("malformed legacy receipts cannot clear an old outbox operation", async () => {
  for (const change of [{ receiptId: other }, { sessionId: other }, { resultingRevision: 9 }, { processedAt: "invalid" }]) {
    const fixture = setup(); const op = command();
    const original = await executeWorkoutSessionOperation(op, owner, fixture.repository) as any;
    const legacy = { ok: true, receipt: { receiptId: op.operationId, operationId: op.operationId, sessionId: op.sessionId,
      resultingRevision: 2, processedAt: time, ...change }, state: original.state };
    fixture.repository.readSession = async () => ({ id: snapshot.sessionId, user_id: owner, snapshot, state: original.state, revision: 2, history_start_revision: 2 });
    fixture.previous({ operation: { ...op, materializedState: original.state }, result: legacy });
    await assert.rejects(executeWorkoutSessionOperation(op, owner, fixture.repository), /Unconfirmed legacy/);
  }
});

test("invalid accepted receipts, malformed conflicts and persistence failures fail closed", async () => {
  const first = setup(); const valid = await executeWorkoutSessionOperation(command(), owner, first.repository) as any;
  for (const response of [{}, { ...valid, receipt: { ...valid.receipt, ownerUserId: other } },
    { ...valid, receipt: { ...valid.receipt, resultingRevision: 9 } },
    { ok: false, error: { code: "conflict" }, currentRevision: 2, state: baseline }]) {
    const fixture = setup(); fixture.override(response);
    await assert.rejects(executeWorkoutSessionOperation(command(), owner, fixture.repository));
  }
  const fixture = setup(); fixture.fail();
  await assert.rejects(executeWorkoutSessionOperation(command(), owner, fixture.repository), /Private database/);
});

test("server rejects canonical rows with the wrong owner or invalid materialized lifecycle", async () => {
  for (const row of [{ id: snapshot.sessionId, user_id: other, snapshot, state: baseline, revision: 1, history_start_revision: 0 },
    { id: snapshot.sessionId, user_id: owner, snapshot, state: { ...baseline, status: "completed" }, revision: 1, history_start_revision: 0 }]) {
    const fixture = setup(); fixture.repository.readSession = async () => row;
    await assert.rejects(executeWorkoutSessionOperation(command(), owner, fixture.repository), /Invalid canonical/);
    assert.equal(fixture.commits.length, 0);
  }
});
