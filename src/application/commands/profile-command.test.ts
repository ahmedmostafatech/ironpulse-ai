import assert from "node:assert/strict";
import { test } from "node:test";
import { executeProfileUpdateCommand, profileReceiptSchema,
  type ProfileCommandRepository, type ProfileCommandResult } from "./profile-command";
import { userIdSchema } from "../../core/contracts";

const owner = userIdSchema.parse("10000000-0000-4000-8000-000000000001");
const other = "10000000-0000-4000-8000-000000000002";
export const validCommand = () => ({
  schemaVersion: 1, commandId: "20000000-0000-4000-8000-000000000001",
  commandType: "profile.update-display-name", expectedRevision: null,
  createdAt: "2026-12-20T00:00:00Z", payload: { displayName: "  سلمى  " },
});
const receipt = profileReceiptSchema.parse({
  receiptId: "30000000-0000-4000-8000-000000000001", commandId: validCommand().commandId,
  userId: owner, commandType: validCommand().commandType, outcome: "applied",
  resultingRevision: 1, commandCreatedAt: validCommand().createdAt, processedAt: "2026-12-20T01:00:00Z",
});
const success: ProfileCommandResult = { ok: true, value: { receipt } };
const forbidden: ProfileCommandRepository = { executeProfileUpdate: async () => { assert.fail("Persistence must not be called"); } };
const run = (value: unknown, repository = forbidden) => executeProfileUpdateCommand(value, { authenticatedUserId: owner }, repository);

test("owner identity, Phase 1 normalization and explicit null reach the persistence port", async () => {
  const result = await run(validCommand(), { executeProfileUpdate: async (command, authenticated) => {
    assert.equal(authenticated, owner);
    assert.equal(command.userId, owner);
    assert.equal(command.expectedRevision, null);
    assert.equal(command.payload.displayName, "سلمى");
    assert.equal(command.createdAt, "2026-12-20T00:00:00.000Z");
    return success;
  } });
  assert.deepEqual(result, success);
});

for (const [name, changes] of Object.entries({
  "invalid command ID": { commandId: "not-a-uuid" },
  "unsupported command": { commandType: "profile.replace" },
  "missing revision": { expectedRevision: undefined },
  "fractional revision": { expectedRevision: 0.5 },
  "unsafe revision": { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
  "invalid timestamp": { createdAt: "2026-12-20" },
  "unsupported version": { schemaVersion: 2 },
  "empty display name": { payload: { displayName: " \t " } },
  "overlong display name": { payload: { displayName: "x".repeat(201) } },
  "non-string display name": { payload: { displayName: 1 } },
  "unsupported profile fields": { payload: { displayName: "A", age: 99 } },
  "forged profile ownership": { payload: { displayName: "A", userId: other } },
  "unknown command metadata": { extra: true },
})) {
  test(`rejects ${name} before persistence`, async () => {
    const result = await run({ ...validCommand(), ...changes });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_input");
  });
}

test("missing authentication and another user's ID cannot authorize a write", async () => {
  const noAuth = await executeProfileUpdateCommand(validCommand(), { authenticatedUserId: null }, forbidden);
  assert.equal(noAuth.ok, false);
  if (!noAuth.ok) assert.equal(noAuth.error.code, "unauthenticated");
  const spoofed = await run({ ...validCommand(), userId: other });
  assert.equal(spoofed.ok, false);
  if (!spoofed.ok) assert.equal(spoofed.error.code, "unauthorized");
});

test("matching supplied user ID is accepted only alongside trusted identity", async () => {
  assert.deepEqual(await run({ ...validCommand(), userId: owner }, { executeProfileUpdate: async () => success }), success);
});

test("known revisions including zero are preserved and never treated as initialization", async () => {
  for (const expected of [0, 1, 42, Number.MAX_SAFE_INTEGER]) {
    await run({ ...validCommand(), expectedRevision: expected }, { executeProfileUpdate: async command => {
      assert.equal(command.expectedRevision, expected); return success;
    } });
  }
});

test("conflicts and original replayed receipts pass through without invented outcomes", async () => {
  const conflict: ProfileCommandResult = { ok: false, error: { code: "conflict", message: "Changed",
    details: { entityId: owner, expectedRevision: null, currentRevision: 1 as never } } };
  assert.deepEqual(await run(validCommand(), { executeProfileUpdate: async () => conflict }), conflict);
  assert.deepEqual(await run(validCommand(), { executeProfileUpdate: async () => success }), success);
});

test("database and network exceptions never become false success or leak internals", async () => {
  let calls = 0;
  const result = await run(validCommand(), { executeProfileUpdate: async () => {
    calls++; throw new Error("private database details or token");
  } });
  assert.equal(calls, 1, "no automatic retries");
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "persistence_failure");
  assert.doesNotMatch(JSON.stringify(result), /private database details/);
});
