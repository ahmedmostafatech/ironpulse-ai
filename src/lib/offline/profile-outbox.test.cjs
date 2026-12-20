// Run: npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/profile-outbox.test.cjs
// IndexedDB persistence and command delivery use controlled HTTP/auth responses; no hosted Supabase is contacted.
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
let isOnline = false;
Object.defineProperty(globalThis, "navigator", { get: () => ({ onLine: isOnline }), configurable: true });
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://offline-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-key";

const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
let signedInUser = ownerA;
const requests = [];
const receipts = new Map();
const revisions = new Map();
const workouts = new Map();
let mode = "normal";
let loseAfterCommit = false;
let revisionDuringResponse = null;
let beforeResponseHook = null;

const client = {
  auth: { getUser: async () => ({ data: { user: signedInUser ? { id: signedInUser } : null }, error: null }) },
  from(table) {
    assert.equal(table, "workout_logs");
    return { upsert: row => ({ abortSignal: async () => {
      assert.equal(row.user_id, signedInUser);
      workouts.set(row.id, row);
      return { error: null };
    } }) };
  },
};
const browserPath = require.resolve("../supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true,
  exports: { createClient: () => client } };

function receiptFor(command, outcome, resultingRevision) {
  return {
    receiptId: crypto.randomUUID(), commandId: command.commandId, userId: command.userId,
    commandType: command.commandType, outcome, resultingRevision,
    commandCreatedAt: command.createdAt, processedAt: new Date().toISOString(),
  };
}

globalThis.fetch = async (url, init) => {
  assert.equal(url, "/api/commands/profile");
  assert.equal(init.method, "POST");
  const command = JSON.parse(init.body);
  if (mode === "account-race") {
    requests.push(command.commandId);
    signedInUser = ownerB;
    return new Response(JSON.stringify({ ok: false,
      error: { code: "unauthorized", message: "The session owner changed." } }), { status: 403 });
  }
  assert.equal(command.userId, signedInUser, "owner metadata prevents a cookie account switch from retargeting a command");
  requests.push(command.commandId);
  if (mode === "auth") return new Response(JSON.stringify({ ok: false,
    error: { code: "unauthenticated", message: "Sign in." } }), { status: 401 });
  if (mode === "server") return new Response(JSON.stringify({ ok: false,
    error: { code: "persistence_failure", message: "Try again." } }), { status: 503,
    headers: { "retry-after": "30" } });
  if (mode === "rate-limit") return new Response(JSON.stringify({ ok: false,
    error: { code: "persistence_failure", message: "Slow down." } }), { status: 429,
    headers: { "retry-after": "30" } });
  if (mode === "invalid") return new Response(JSON.stringify({ ok: false,
    error: { code: "invalid_input", message: "Invalid command." } }), { status: 400 });
  if (mode === "rate-limit") return new Response(JSON.stringify({ ok: false,
    error: { code: "persistence_failure", message: "Slow down." } }), { status: 429,
    headers: { "retry-after": "30" } });
  if (mode === "malformed") return new Response("not-json", { status: 200 });
  if (mode === "network-before") throw new TypeError("connection reset");
  if (mode === "timeout") throw new DOMException("request timed out", "TimeoutError");
  let result = receipts.get(command.commandId);
  if (!result) {
    const current = revisions.get(command.userId) ?? 0;
    if (mode === "conflict" || command.expectedRevision !== current && !(command.expectedRevision === null && current === 0)) {
      const receipt = receiptFor(command, "conflict", current);
      result = { ok: false, receipt, error: { code: "conflict", message: "Revision changed.", details: {
        entityId: command.userId, expectedRevision: command.expectedRevision, currentRevision: current,
      } } };
    } else {
      const next = current + 1;
      revisions.set(command.userId, next);
      result = { ok: true, value: { receipt: receiptFor(command, "applied", next) } };
    }
    receipts.set(command.commandId, result);
  }
  if (loseAfterCommit) { loseAfterCommit = false; throw new TypeError("response lost after server commit"); }
  if (revisionDuringResponse !== null) {
    await db.profiles.update(command.userId, { canonical_revision: revisionDuringResponse });
    revisionDuringResponse = null;
  }
  if (beforeResponseHook) {
    const hook = beforeResponseHook;
    beforeResponseHook = null;
    await hook(command);
  }
  return new Response(JSON.stringify(result), { status: result.ok ? 200 : 409,
    headers: mode === "rate-limit" ? { "retry-after": "30" } : {} });
};

const { db } = require("./db.ts");
const outbox = require("./profile-outbox.ts");
const engine = require("./sync-engine.ts");

const profile = (owner, name = "Athlete") => ({
  user_id: owner, display_name: name, family_role: "adult", age: 28, height_cm: 175,
  weight_kg: 75, goal: "muscle_gain", days_per_week: 3, injuries: [], medical_notes: "",
  senior_mode: false, theme: "dark", language: "ar", onboarding_completed: false,
});

async function reset() {
  db.close();
  await db.delete();
  await db.open();
  engine.setOfflineOwner(ownerA);
  signedInUser = ownerA;
  isOnline = false;
  requests.length = 0;
  receipts.clear();
  revisions.clear();
  workouts.clear();
  mode = "normal";
  loseAfterCommit = false;
  revisionDuringResponse = null;
  beforeResponseHook = null;
}

async function updateName(owner, previous, name, legacyChanges = false) {
  return outbox.persistProfileUpdate(owner, previous,
    current => ({ ...current, display_name: name }), () => legacyChanges);
}

async function mutateCurrentOutbox(commandId, changes) {
  const item = await db.sync_queue.where("client_mutation_id").equals(commandId).first();
  assert.ok(item, "the response hook sees the claimed outbox item");
  await db.sync_queue.update(item.id, changes);
}

async function run() {
  await reset();
  const fallback = profile(ownerA);
  const originalAdd = db.sync_queue.add;
  db.sync_queue.add = () => Promise.reject(new Error("Injected queue write failure"));
  await assert.rejects(updateName(ownerA, fallback, "Amina"), /Injected queue write failure/);
  db.sync_queue.add = originalAdd;
  assert.equal(await db.profiles.get(ownerA), undefined, "transaction rollback removes the optimistic profile write too");

  const queued = await updateName(ownerA, fallback, "Amina");
  assert.equal(queued.queuedCommand, true);
  const item = (await db.sync_queue.toArray())[0];
  assert.equal(item.status, "pending");
  assert.equal(item.owner_user_id, ownerA);
  assert.equal(item.client_mutation_id, item.payload.commandId, "Phase 2A equates MutationId and commandId");
  assert.equal(item.payload.expectedRevision, null, "missing local baseline stays explicit null, never revision zero");
  assert.equal(queued.record.profile.display_name, "Amina");
  assert.equal(queued.record.dirty, false, "display_name does not enter the legacy snapshot writer");

  db.close();
  await db.open();
  assert.equal((await db.profiles.get(ownerA)).profile.display_name, "Amina", "local value survives IndexedDB reopen");
  assert.equal((await db.sync_queue.get(item.id)).payload.commandId, item.client_mutation_id, "command ID survives reopen");
  assert.equal((await engine.syncPendingMutations()).reason, "offline");
  assert.equal(requests.length, 0);

  isOnline = true;
  const first = await engine.syncPendingMutations();
  assert.equal(first.synced, 1);
  assert.deepEqual(requests, [item.client_mutation_id]);
  assert.equal((await db.sync_queue.get(item.id)).status, "synced");
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, 1);

  // A later canonical hydration can observe a write from another device.
  revisions.set(ownerA, 3);
  await db.profiles.update(ownerA, { canonical_revision: 3 });
  const retry = await updateName(ownerA, (await db.profiles.get(ownerA)).profile, "Mariam");
  const retryItem = (await db.sync_queue.orderBy("id").last());
  assert.equal(retryItem.payload.expectedRevision, 3, "a new command uses the hydrated revision after prior commands are synced");
  loseAfterCommit = true;
  const uncertain = await engine.syncPendingMutations();
  assert.equal(uncertain.failed, 1);
  assert.equal((await db.sync_queue.get(retryItem.id)).status, "retry_wait");
  assert.equal((await db.profiles.get(ownerA)).profile.display_name, "Mariam", "failure keeps the user's local edit");
  await db.sync_queue.update(retryItem.id, { next_retry_at: 0 });
  const replay = await engine.syncPendingMutations();
  assert.equal(replay.synced, 1);
  assert.deepEqual(requests.slice(-2), [retryItem.client_mutation_id, retryItem.client_mutation_id]);
  assert.equal(revisions.get(ownerA), 4, "duplicate delivery reuses the original server receipt without a second effect");
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, 4);
  assert.equal(retry.queuedCommand, true);

  mode = "conflict";
  const conflictCommit = await updateName(ownerA, (await db.profiles.get(ownerA)).profile, "Nour");
  const conflictItem = await db.sync_queue.orderBy("id").last();
  const conflictResult = await engine.syncPendingMutations();
  assert.equal(conflictResult.conflicts, 1);
  const conflict = await db.sync_queue.get(conflictItem.id);
  assert.equal(conflict.status, "conflict");
  assert.match(conflict.receipt_id, /^[0-9a-f-]{36}$/i);
  assert.equal(conflict.last_error_details.currentRevision, 4);
  assert.equal(conflict.last_error_classification, "conflict");
  assert.equal((await db.profiles.get(ownerA)).profile.display_name, "Nour", "conflict retains local user data");
  assert.equal(conflictCommit.record.profile.display_name, "Nour");
  mode = "normal";
  await engine.logWorkoutSet({ exercise_name_en: "Squat", set_number: 1, weight_kg: 20, reps: 8 });
  await engine.syncPendingMutations();
  assert.equal(workouts.size, 1, "a profile conflict does not block an unrelated workout mutation");
  assert.equal((await db.sync_queue.get(conflictItem.id)).status, "conflict");

  await reset();
  const expired = await updateName(ownerA, fallback, "Salma");
  const expiredItem = await db.sync_queue.orderBy("id").last();
  await db.sync_queue.update(expiredItem.id, { status: "in_flight", claim_id: "abandoned", claim_expires_at: 0 });
  isOnline = true;
  await engine.syncPendingMutations();
  assert.equal((await db.sync_queue.get(expiredItem.id)).status, "synced", "expired in-flight claims recover after restart");
  assert.equal(expired.record.profile.display_name, "Salma");

  await reset();
  await updateName(ownerA, fallback, "Account A");
  engine.setOfflineOwner(ownerB);
  signedInUser = ownerB;
  isOnline = true;
  await engine.syncPendingMutations();
  assert.equal(requests.length, 0, "user A's pending command is never sent with user B's session");
  engine.setOfflineOwner(ownerA);
  signedInUser = ownerA;
  await engine.syncPendingMutations();
  assert.equal((await db.sync_queue.toArray())[0].status, "synced");

  await reset();
  const race = await Promise.all([
    engine.acquireSyncLease("tab-a", 1000),
    engine.acquireSyncLease("tab-b", 1000),
  ]);
  assert.equal(race.filter(Boolean).length, 1, "atomic IndexedDB lease admits one tab");
  await db.sync_meta.update("queue-flush", { expires_at: 0 });
  assert.equal(await engine.acquireSyncLease("tab-c", 2000), true, "expired global lease can be recovered");

  await reset();
  await updateName(ownerA, fallback, "Network retry");
  isOnline = true;
  mode = "network-before";
  await engine.syncPendingMutations();
  let networkItem = await db.sync_queue.orderBy("id").last();
  assert.equal(networkItem.status, "retry_wait");
  const networkId = networkItem.client_mutation_id;
  mode = "normal";
  await db.sync_queue.update(networkItem.id, { next_retry_at: 0 });
  await engine.syncPendingMutations();
  assert.deepEqual(requests, [networkId, networkId], "network retry keeps its command ID");

  await reset();
  await updateName(ownerA, fallback, "Timeout retry");
  isOnline = true;
  mode = "timeout";
  await engine.syncPendingMutations();
  const timeoutItem = await db.sync_queue.orderBy("id").last();
  assert.equal(timeoutItem.status, "retry_wait");
  assert.equal(timeoutItem.last_error_classification, "network", "timeout is classified as transient");

  await reset();
  await updateName(ownerA, fallback, "Server retry");
  isOnline = true;
  mode = "server";
  const before = Date.now();
  await engine.syncPendingMutations();
  const serverItem = await db.sync_queue.orderBy("id").last();
  assert.equal(serverItem.status, "retry_wait");
  assert.ok(serverItem.next_retry_at >= before + 30_000, "Retry-After is honored for HTTP 503");

  await reset();
  await updateName(ownerA, fallback, "Rate limited");
  isOnline = true;
  mode = "rate-limit";
  const rateStart = Date.now();
  await engine.syncPendingMutations();
  const rateItem = await db.sync_queue.orderBy("id").last();
  assert.equal(rateItem.last_error_classification, "server");
  assert.ok(rateItem.next_retry_at >= rateStart + 30_000, "Retry-After is honored for HTTP 429");

  for (const failureMode of ["invalid", "malformed"]) {
    await reset();
    await updateName(ownerA, fallback, `Permanent ${failureMode}`);
    isOnline = true;
    mode = failureMode;
    await engine.syncPendingMutations();
    const permanent = await db.sync_queue.orderBy("id").last();
    assert.equal(permanent.status, "permanent_failure", `${failureMode} does not retry forever`);
    const attempts = requests.length;
    await engine.syncPendingMutations();
    assert.equal(requests.length, attempts, "terminal items are not automatically retried");
  }

  await reset();
  await updateName(ownerA, fallback, "Reauthentication");
  isOnline = true;
  mode = "auth";
  await engine.syncPendingMutations();
  let authItem = await db.sync_queue.orderBy("id").last();
  assert.equal(authItem.status, "retry_wait");
  assert.equal(authItem.attempts, 0, "authentication expiry does not consume transient retry budget");
  mode = "normal";
  await engine.wakeAuthenticationRetries(ownerA);
  await engine.syncPendingMutations();
  authItem = await db.sync_queue.get(authItem.id);
  assert.equal(authItem.status, "synced");

  await reset();
  await updateName(ownerA, fallback, "Owner race");
  isOnline = true;
  mode = "account-race";
  await engine.syncPendingMutations();
  let ownerRaceItem = await db.sync_queue.orderBy("id").last();
  assert.equal(ownerRaceItem.status, "retry_wait", "a server owner mismatch pauses for the correct session");
  assert.equal(ownerRaceItem.last_error_classification, "authentication");
  signedInUser = ownerA;
  engine.setOfflineOwner(ownerA);
  await engine.wakeAuthenticationRetries(ownerA);
  mode = "normal";
  await engine.syncPendingMutations();
  ownerRaceItem = await db.sync_queue.get(ownerRaceItem.id);
  assert.equal(ownerRaceItem.status, "synced");

  await reset();
  await updateName(ownerA, fallback, "Monotonic revision");
  isOnline = true;
  revisionDuringResponse = 2;
  await engine.syncPendingMutations();
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, 2,
    "a delayed receipt cannot regress a newer canonical revision observed during delivery");

  // A matching claim is the only claim allowed to acknowledge a successful response.
  await reset();
  await updateName(ownerA, fallback, "Claim match");
  isOnline = true;
  const matching = await engine.syncPendingMutations();
  assert.equal(matching.synced, 1, "the active claim acknowledges normally");
  assert.equal((await db.sync_queue.orderBy("id").last()).status, "synced");

  // A stale worker cannot acknowledge after a different worker replaces its claim.
  await reset();
  await updateName(ownerA, fallback, "Wrong claim");
  isOnline = true;
  const wrongItem = await db.sync_queue.orderBy("id").last();
  beforeResponseHook = command => mutateCurrentOutbox(command.commandId, {
    claim_id: "replacement-claim", claim_expires_at: Date.now() + 45_000,
  });
  const wrong = await engine.syncPendingMutations();
  const wrongAfter = await db.sync_queue.get(wrongItem.id);
  assert.equal(wrong.synced, 0, "wrong claim cannot report an acknowledgment");
  assert.equal(wrongAfter.status, "in_flight");
  assert.equal(wrongAfter.claim_id, "replacement-claim");
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, null, "wrong claim cannot reconcile the profile revision");
  assert.equal((await engine.getSyncDiagnostics(ownerA)).lastSuccessfulSyncAt, null, "wrong claim cannot update sync diagnostics");

  // An expired old claim replaced by a fresh claim remains protected from the old response.
  await reset();
  await updateName(ownerA, fallback, "Expired claim");
  isOnline = true;
  const replacedItem = await db.sync_queue.orderBy("id").last();
  beforeResponseHook = async command => {
    const row = await db.sync_queue.where("client_mutation_id").equals(command.commandId).first();
    const oldClaim = row.claim_id;
    await db.sync_queue.update(row.id, { claim_expires_at: 0 });
    await db.sync_queue.update(row.id, { claim_id: "fresh-claim", claim_expires_at: Date.now() + 45_000 });
    assert.notEqual(oldClaim, "fresh-claim", "a replacement claim differs from the expired worker claim");
  };
  const replaced = await engine.syncPendingMutations();
  const replacedAfter = await db.sync_queue.get(replacedItem.id);
  assert.equal(replaced.synced, 0);
  assert.equal(replacedAfter.status, "in_flight");
  assert.equal(replacedAfter.claim_id, "fresh-claim");
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, null);
  assert.equal((await engine.getSyncDiagnostics(ownerA)).lastSuccessfulSyncAt, null);

  // A terminal transition and a missing record are both no-ops for an old response.
  await reset();
  await updateName(ownerA, fallback, "Already synced");
  isOnline = true;
  const terminalItem = await db.sync_queue.orderBy("id").last();
  let terminalClaimId;
  beforeResponseHook = async command => {
    const row = await db.sync_queue.where("client_mutation_id").equals(command.commandId).first();
    terminalClaimId = row.claim_id;
    await db.sync_queue.update(row.id, { status: "synced" });
  };
  const terminal = await engine.syncPendingMutations();
  assert.equal(terminal.synced, 0);
  const terminalAfter = await db.sync_queue.get(terminalItem.id);
  assert.equal(terminalAfter.status, "synced");
  assert.equal(terminalAfter.claim_id, terminalClaimId, "the status guard rejects even when the old claim ID still matches");
  assert.equal((await db.profiles.get(ownerA)).canonical_revision, null, "a transitioned record cannot reconcile profile state again");
  assert.equal((await engine.getSyncDiagnostics(ownerA)).lastSuccessfulSyncAt, null);

  await reset();
  await updateName(ownerA, fallback, "Missing record");
  isOnline = true;
  const missingItem = await db.sync_queue.orderBy("id").last();
  beforeResponseHook = async command => {
    const row = await db.sync_queue.where("client_mutation_id").equals(command.commandId).first();
    await db.sync_queue.delete(row.id);
  };
  const missing = await engine.syncPendingMutations();
  assert.equal(missing.synced, 0);
  assert.equal(await db.sync_queue.get(missingItem.id), undefined);

  assert.doesNotThrow(() => engine.assertOutboxTransition("pending", "in_flight"));
  assert.doesNotThrow(() => engine.assertOutboxTransition("in_flight", "synced"));
  assert.throws(() => engine.assertOutboxTransition("synced", "pending"), /Invalid outbox transition/);
  assert.throws(() => engine.assertOutboxTransition("conflict", "synced"), /Invalid outbox transition/);
  assert.equal(engine.retryDelayMilliseconds(1, 0), 750);
  assert.equal(engine.retryDelayMilliseconds(1, 1, 5000), 5000, "Retry-After wins when longer than backoff");

  const diagnostics = await engine.getSyncDiagnostics(ownerA);
  assert.equal(diagnostics.pending, 0);
  db.close();
  await db.delete();
  console.log("PASS: atomic profile/outbox rollback, reopen persistence, stable idempotent retries, receipt acknowledgment, conflicts, unrelated progress, owner isolation, abandoned claim recovery, transitions, and cross-tab lease simulation");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
