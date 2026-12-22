// Controlled HTTP/auth adapter tests; no live database, service key, or hosted Supabase.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const sourceRoot = path.resolve(__dirname, "../../../..");
const originalLoad = Module._load, originalTs = require.extensions[".ts"];
const owner = "10000000-0000-4000-8000-000000000001";
let user, authError, result, throws, adminCalls, calls;
const client = { auth: { getUser: async () => ({ data: { user: user ? { id: user } : null }, error: authError }) } };
Module._load = function(request, parent, main) {
  if (request === "@/lib/supabase/server") return { createClient: async () => client };
  if (request === "@/lib/supabase/server-ai") return { createAdminClient: () => { adminCalls++; return { fixture: true }; } };
  if (request === "@/application/workout-sessions/command-service") return { executeWorkoutSessionOperation: async (...args) => {
    calls.push(args); if (throws) throw new Error("Private database credential sentinel"); return result;
  } };
  if (request === "@/infrastructure/supabase/workout-command-repository") return { createSupabaseWorkoutCommandRepository: value => value };
  return originalLoad.call(this, request.startsWith("@/") ? path.join(sourceRoot, request.slice(2)) : request, parent, main);
};
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
}).outputText, filename);
const { POST } = require("./route.ts");
test.after(() => { Module._load = originalLoad; require.extensions[".ts"] = originalTs; });
test.beforeEach(() => { user = owner; authError = null; result = { ok: true }; throws = false; adminCalls = 0; calls = []; });
function request(value = { operationId: "fixture" }, headers = {}) {
  return new Request("https://ironpulse.test/api/commands/workout", { method: "POST",
    headers: { "content-type": "application/json", origin: "https://ironpulse.test", ...headers }, body: JSON.stringify(value) });
}
test("authenticated workout API derives identity from verified server session", async () => {
  const body = { ownerUserId: "client-owner", payload: { fixture: true } };
  const response = await POST(request(body));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), result);
  assert.equal(calls[0][1], owner); assert.deepEqual(calls[0][0], body); assert.equal(adminCalls, 1);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
});
test("missing or expired authentication never constructs privileged repository", async () => {
  for (const expired of [false, true]) {
    user = expired ? owner : null; authError = expired ? new Error("expired") : null;
    const response = await POST(request()); assert.equal(response.status, 401);
    assert.equal(adminCalls, 0); assert.equal(calls.length, 0);
  }
});
test("cross-origin cookie requests are blocked before privileged server work", async () => {
  for (const headers of [{ origin: "https://attacker.test" }, { "sec-fetch-site": "cross-site" }]) {
    assert.equal((await POST(request({}, headers))).status, 403);
    assert.equal(adminCalls, 0); assert.equal(calls.length, 0);
  }
});
test("malformed, oversized and unsupported-media bodies produce bounded failures", async () => {
  const malformed = new Request("https://ironpulse.test/api/commands/workout", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal((await POST(malformed)).status, 400);
  assert.equal((await POST(request({}, { "content-type": "text/plain" }))).status, 415);
  assert.equal((await POST(request({ padding: "x".repeat(270000) }))).status, 413);
  assert.equal(adminCalls, 0);
});
test("domain, authorization and transaction failure responses preserve meaningful status", async () => {
  for (const [code, status] of [["invalid_input", 400], ["unauthorized", 403], ["session_not_found", 404],
    ["conflict", 409], ["idempotency_key_reuse", 409], ["operation_not_undoable", 422], ["persistence_failure", 503], ["constraint_failure", 503]]) {
    result = { ok: false, error: { code } };
    const response = await POST(request()); assert.equal(response.status, status, code); assert.deepEqual(await response.json(), result);
  }
});
test("unconfirmed persistence never becomes success or leaks private errors", async () => {
  throws = true;
  const response = await POST(request()); assert.equal(response.status, 503);
  const body = await response.json(); assert.equal(body.ok, false); assert.equal(body.error.code, "persistence_failure");
  assert.doesNotMatch(JSON.stringify(body), /credential|sentinel|Private database/);
});
