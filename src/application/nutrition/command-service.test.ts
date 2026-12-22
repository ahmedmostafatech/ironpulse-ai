import assert from "node:assert/strict";
import { test } from "node:test";
import { executeNutritionOperation } from "./command-service";
import { applyNutritionOperation, createFoodSnapshot, unknownNutritionFacts,
  type FoodDocument, type NutritionOperation, type NutritionState } from "../../domains/nutrition";
import type { NutritionCommandRepository } from "../../infrastructure/supabase/nutrition-command-repository";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1), other = id(2), time = "2026-12-22T10:00:00.000Z";
const food: FoodDocument = { schemaVersion: 1, id: id(3), ownerUserId: owner, kind: "food", createdAt: time, updatedAt: time,
  name: { en: "User test food", ar: null }, category: "custom", description: null,
  nutrition: { basis: { value: 100, unit: "g" }, facts: { ...unknownNutritionFacts(), calories: 240, proteinG: 10 } },
  conversions: [], gramsPerMilliliter: null, source: { kind: "user", reference: null }, quality: "user_entered", imageRef: null };
function operation(): NutritionOperation {
  return { schemaVersion: 1, operationId: id(10), ownerUserId: owner, entityId: food.id, entityType: "food",
    expectedRevision: null, createdAt: time, type: "nutrition.put", payload: { document: structuredClone(food) } };
}
function accepted(op: NutritionOperation, state: NutritionState) {
  return { ok: true, protocolVersion: 1, operation: op, state,
    receipt: { receiptId: op.operationId, operationId: op.operationId, entityId: op.entityId, entityType: op.entityType,
      ownerUserId: owner, revisionBefore: op.expectedRevision, resultingRevision: state.revision, processedAt: time } };
}
function setup(current: NutritionState | null = null) {
  const commits: Parameters<NutritionCommandRepository["commit"]>[] = [];
  let previous: Awaited<ReturnType<NutritionCommandRepository["readReceipt"]>>;
  let override: unknown;
  const repository: NutritionCommandRepository = {
    readReceipt: async () => previous,
    readRecord: async () => current ?? undefined,
    commit: async (...args) => {
      commits.push(args);
      if (override !== undefined) return override;
      const [, op, state, error] = args;
      if (error?.code === "conflict") return { ok: false, protocolVersion: 1, error, currentRevision: current?.revision ?? null, state: current };
      if (error) return { ok: false, protocolVersion: 1, error };
      assert.ok(state);
      return accepted(op, state);
    },
  };
  return { repository, commits, previous: (value: typeof previous) => { previous = value; }, override: (value: unknown) => { override = value; } };
}

test("server calculates meal facts rather than trusting submitted totals", async () => {
  const fixture = setup();
  const op: NutritionOperation = { ...operation(), entityId: id(4), entityType: "meal", payload: { document: {
    schemaVersion: 1, id: id(4), ownerUserId: owner, kind: "meal", createdAt: time, updatedAt: time,
    occurredAt: time, timeZone: "Africa/Cairo", category: "custom meal", notes: null,
    entries: [{ id: id(5), snapshot: createFoodSnapshot(food), quantity: { value: 50, unit: "g" }, nutrition: { ...unknownNutritionFacts(), calories: 999 } }],
  } } };
  const result = await executeNutritionOperation(op, owner, fixture.repository) as ReturnType<typeof accepted>;
  assert.equal(result.ok, true);
  assert.equal(result.state.document.kind, "meal");
  if (result.state.document.kind === "meal") {
    assert.equal(result.state.document.entries[0].nutrition.calories, 120);
    assert.equal(result.state.document.entries[0].nutrition.fiberG, null);
  }
});
test("spoofed owners, unsupported commands and malformed documents never reach persistence", async () => {
  for (const [op, identity, code] of [
    [{ ...operation(), ownerUserId: other }, owner, "unauthorized"], [operation(), "", "unauthenticated"],
    [{ ...operation(), unexpected: true }, owner, "invalid_input"],
    [{ ...operation(), payload: { document: { ...food, ownerUserId: other } } }, owner, "invalid_input"],
    [{ ...operation(), expectedRevision: 0 }, owner, "invalid_input"],
  ] as const) {
    const fixture = setup();
    assert.deepEqual(await executeNutritionOperation(op, identity, fixture.repository), { ok: false, error: { code } });
    assert.equal(fixture.commits.length, 0);
  }
});
test("accepted retry returns original receipt; payload-sensitive reuse cannot mutate history", async () => {
  const fixture = setup(); const op = operation();
  const result = await executeNutritionOperation(op, owner, fixture.repository);
  fixture.previous({ operation: op, result });
  assert.deepEqual(await executeNutritionOperation(op, owner, fixture.repository), result);
  assert.deepEqual(await executeNutritionOperation({ ...op, payload: { document: { ...food, description: "changed" } } }, owner, fixture.repository),
    { ok: false, error: { code: "idempotency_key_reuse" } });
  assert.equal(fixture.commits.length, 1);
});
test("stale aggregate revisions pass through locked transaction conflict", async () => {
  const current = applyNutritionOperation(null, operation());
  const fixture = setup(current);
  const result = await executeNutritionOperation(operation(), owner, fixture.repository) as { ok: boolean; currentRevision: number; state: NutritionState };
  assert.equal(result.ok, false); assert.equal(result.currentRevision, 1); assert.deepEqual(result.state, current);
  assert.equal(fixture.commits[0][2], null);
});
test("concurrent revision changes never acknowledge the server's superseded candidate", async () => {
  const fixture = setup(); const current = applyNutritionOperation(null, operation());
  const conflict = { ok: false, protocolVersion: 1, error: { code: "conflict" }, currentRevision: 1, state: current };
  fixture.override(conflict);
  assert.deepEqual(await executeNutritionOperation(operation(), owner, fixture.repository), conflict);
});
test("historical snapshot modifications are recorded as recoverable domain rejection", async () => {
  const meal = { schemaVersion: 1 as const, id: id(4), ownerUserId: owner, kind: "meal" as const, createdAt: time, updatedAt: time,
    occurredAt: time, timeZone: "UTC", category: "breakfast", notes: null,
    entries: [{ id: id(5), snapshot: createFoodSnapshot(food), quantity: { value: 100, unit: "g" }, nutrition: food.nutrition.facts }] };
  const create: NutritionOperation = { ...operation(), entityId: meal.id, entityType: "meal", payload: { document: meal } };
  const fixture = setup(applyNutritionOperation(null, create));
  const changed = structuredClone(meal); changed.entries[0].snapshot.nutrition.facts.calories = 999;
  const result = await executeNutritionOperation({ ...create, operationId: id(11), expectedRevision: 1, payload: { document: changed } }, owner, fixture.repository);
  assert.deepEqual(result, { ok: false, protocolVersion: 1, error: { code: "historical_snapshot" } });
  assert.equal(fixture.commits[0][2], null);
});
test("wrong-owner canonical rows and unconfirmed accepted results fail closed", async () => {
  const op = operation(), current = applyNutritionOperation(null, op);
  const foreign = setup({ ...current, owner_user_id: other });
  await assert.rejects(executeNutritionOperation(op, owner, foreign.repository), /Invalid canonical/);
  for (const response of [{}, { ...accepted(op, current), operation: { ...op, operationId: id(40) } },
    { ...accepted(op, current), receipt: { ...accepted(op, current).receipt, resultingRevision: 2 } },
    { ok: false, protocolVersion: 1, error: { code: "conflict" }, currentRevision: 2, state: current }]) {
    const fixture = setup(); fixture.override(response);
    await assert.rejects(executeNutritionOperation(op, owner, fixture.repository));
  }
});
