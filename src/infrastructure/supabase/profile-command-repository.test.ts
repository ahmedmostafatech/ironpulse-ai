import assert from "node:assert/strict";
import { test } from "node:test";
import { profileUpdateCommandSchema, profileReceiptSchema } from "../../application/commands";
import { userIdSchema } from "../../core/contracts";
import { createSupabaseProfileCommandRepository } from "./profile-command-repository";

const owner = userIdSchema.parse("10000000-0000-4000-8000-000000000001");
const command = profileUpdateCommandSchema.parse({ schemaVersion: 1,
  commandId: "20000000-0000-4000-8000-000000000001", commandType: "profile.update-display-name",
  expectedRevision: null, createdAt: "2026-12-20T00:00:00Z", payload: { displayName: "Name" } });
const receipt = profileReceiptSchema.parse({ receiptId: "30000000-0000-4000-8000-000000000001",
  commandId: command.commandId, userId: owner, commandType: command.commandType, outcome: "applied",
  resultingRevision: 1, commandCreatedAt: command.createdAt, processedAt: command.createdAt });

test("adapter sends validated metadata to one atomic RPC and parses its receipt", async () => {
  const result = await createSupabaseProfileCommandRepository({ rpc: async (name, args) => {
    assert.equal(name, "apply_profile_command");
    assert.deepEqual(args, { p_command_id: command.commandId, p_command_type: command.commandType,
      p_expected_revision: null, p_created_at: command.createdAt, p_schema_version: 1, p_payload: command.payload });
    assert.equal("p_user_id" in args, false);
    return { data: { ok: true, value: { receipt } }, error: null };
  } }).executeProfileUpdate(command, owner);
  assert.equal(result.ok, true);
});

for (const [name, data] of Object.entries({
  "missing receipt": { ok: true, value: {} },
  "another owner": { ok: true, value: { receipt: { ...receipt, userId: "10000000-0000-4000-8000-000000000002" } } },
  "another command": { ok: true, value: { receipt: { ...receipt, commandId: receipt.receiptId } } },
  "another creation time": { ok: true, value: { receipt: { ...receipt, commandCreatedAt: "2026-12-21T00:00:00Z" } } },
  "malformed result": { status: "applied" },
})) {
  test(`adapter fails closed for ${name}`, async () => {
    await assert.rejects(createSupabaseProfileCommandRepository({ rpc: async () => ({ data, error: null }) }).executeProfileUpdate(command, owner));
  });
}

test("adapter preserves original conflict receipts and key-reuse errors", async () => {
  for (const result of [
    { ok: false, error: { code: "idempotency_key_reuse", message: "Changed command" } },
    { ok: false, receipt: { ...receipt, outcome: "conflict" }, error: { code: "conflict", message: "Changed revision",
      details: { entityId: owner, expectedRevision: null, currentRevision: 1 } } },
  ]) {
    const mapped = await createSupabaseProfileCommandRepository({ rpc: async () => ({ data: result, error: null }) }).executeProfileUpdate(command, owner);
    assert.deepEqual(mapped, result);
  }
});

test("an RPC failure cannot return a successful result even when data accompanies the error", async () => {
  await assert.rejects(createSupabaseProfileCommandRepository({ rpc: async () => ({ data: { ok: true, value: { receipt } }, error: { message: "private" } }) }).executeProfileUpdate(command, owner), /persistence failed/);
});
