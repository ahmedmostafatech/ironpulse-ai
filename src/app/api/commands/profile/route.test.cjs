// Controlled HTTP/auth/Supabase adapter tests. No live database, OAuth, or Gemini.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const sourceRoot = path.resolve(__dirname, "../../../..");
const originalLoad = Module._load;
const originalTs = require.extensions[".ts"];
const owner = "10000000-0000-4000-8000-000000000001";
const commandId = "20000000-0000-4000-8000-000000000001";
const createdAt = "2026-12-20T00:00:00.000Z";
const receipt = { receiptId: "30000000-0000-4000-8000-000000000001", commandId, userId: owner,
  commandType: "profile.update-display-name", outcome: "applied", resultingRevision: 1,
  commandCreatedAt: createdAt, processedAt: createdAt };
const success = { ok: true, value: { receipt } };
let user, rpcResult, rpcError, readData, readError, calls, reads;
const client = {
  auth: { getUser: async () => ({ data: { user: user ? { id: user } : null }, error: null }) },
  rpc: async (name, args) => { calls.push({ name, args }); return { data: rpcResult, error: rpcError }; },
  from: table => {
    const query = { table, filters: {} }; reads.push(query);
    return { select(columns) { query.columns = columns; return this; },
      eq(key, value) { query.filters[key] = value; return this; }, abortSignal() { return this; },
      maybeSingle: async () => ({ data: readData, error: readError }) };
  },
};
Module._load = function(request, parent, main) {
  if (request === "@/lib/supabase/server") return { createClient: async () => client };
  if (request === "@/lib/supabase/server-ai") return { createAdminClient: () => { throw new Error("No service role allowed"); } };
  return originalLoad.call(this, request.startsWith("@/") ? path.join(sourceRoot, request.slice(2)) : request, parent, main);
};
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
}).outputText, filename);
const { POST, GET } = require("./route.ts");
const { createUserProfile } = require("../../../../domains/profile/index.ts");
test.after(() => { Module._load = originalLoad; require.extensions[".ts"] = originalTs; });
test.beforeEach(() => {
  user = owner; rpcResult = success; rpcError = null; readData = null; readError = null; calls = []; reads = [];
});
function command(changes = {}) { return { schemaVersion: 1, commandId, commandType: receipt.commandType,
  createdAt, expectedRevision: null, payload: { displayName: "  Test name  " }, ...changes }; }
function request(value = command(), headers = {}) {
  return new Request("https://ironpulse.test/api/commands/profile", { method: "POST",
    headers: { "content-type": "application/json", origin: "https://ironpulse.test", ...headers }, body: JSON.stringify(value) });
}

test("authenticated POST normalizes through the domain and returns private original receipt", async () => {
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), success);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.p_payload.displayName, "Test name");
  assert.equal("p_user_id" in calls[0].args, false);
});
test("missing authentication and owner spoofing fail before RPC", async () => {
  user = null;
  assert.equal((await POST(request())).status, 401);
  user = owner;
  assert.equal((await POST(request(command({ userId: "10000000-0000-4000-8000-000000000002" })))).status, 403);
  assert.equal(calls.length, 0);
});
test("cross-origin cookie mutation is rejected", async () => {
  assert.equal((await POST(request(command(), { origin: "https://other.test" }))).status, 403);
  assert.equal((await POST(request(command(), { "sec-fetch-site": "cross-site" }))).status, 403);
  assert.equal(calls.length, 0);
});
test("malformed, oversized and unsupported-media bodies return structured errors", async () => {
  const malformed = await POST(new Request("https://ironpulse.test/api/commands/profile", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }));
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).ok, false);
  assert.equal((await POST(request(command(), { "content-type": "text/plain" }))).status, 415);
  const oversized = await POST(request({ padding: "x".repeat(140_000) }));
  assert.equal(oversized.status, 413);
  assert.equal(calls.length, 0);
});
test("invalid commands and missing revisions cannot reach persistence", async () => {
  for (const value of [command({ commandId: "invalid" }), command({ expectedRevision: undefined }), command({ payload: { displayName: "" } })]) {
    assert.equal((await POST(request(value))).status, 400);
  }
  assert.equal(calls.length, 0);
});
test("stale revision and key reuse return distinct 409 error codes", async () => {
  for (const code of ["conflict", "idempotency_key_reuse"]) {
    rpcResult = { ok: false, error: { code, message: "Command rejected" } };
    const response = await POST(request());
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, code);
  }
});
test("RPC/commit failures return no false success and hide internal details", async () => {
  rpcError = { message: "private database failure or credential" };
  const response = await POST(request());
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.doesNotMatch(JSON.stringify(body), /private database failure|credential/);
});
test("GET recovers a durable receipt with explicit owner and command filters", async () => {
  readData = { result: success };
  const response = await GET(new Request(`https://ironpulse.test/api/commands/profile?commandId=${commandId}`));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), success);
  assert.deepEqual(reads[0].filters, { user_id: owner, command_id: commandId });
});
test("unknown receipts and malformed receipt IDs return safe errors", async () => {
  assert.equal((await GET(new Request(`https://ironpulse.test/api/commands/profile?commandId=${commandId}`))).status, 404);
  assert.equal((await GET(new Request("https://ironpulse.test/api/commands/profile?commandId=wrong"))).status, 400);
});
test("GET canonical state preserves null until initialization and validates owner/revision", async () => {
  readData = { phase1_profile: null, phase1_revision: null };
  let response = await GET(new Request("https://ironpulse.test/api/commands/profile"));
  assert.deepEqual(await response.json(), { ok: true, value: { profile: null, revision: null } });
  readData = { phase1_profile: createUserProfile({ userId: owner, revision: 2 }).value, phase1_revision: 2 };
  response = await GET(new Request("https://ironpulse.test/api/commands/profile"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).value.revision, 2);
  readData.phase1_revision = 3;
  assert.equal((await GET(new Request("https://ironpulse.test/api/commands/profile"))).status, 503);
});
test("GET fails closed for missing auth, unavailable database, or another owner's receipt", async () => {
  user = null;
  assert.equal((await GET(new Request("https://ironpulse.test/api/commands/profile"))).status, 401);
  user = owner; readError = { message: "private read failure" };
  assert.equal((await GET(new Request("https://ironpulse.test/api/commands/profile"))).status, 503);
  readError = null; readData = { result: { ok: true, value: { receipt: { ...receipt, userId: "10000000-0000-4000-8000-000000000002" } } } };
  assert.equal((await GET(new Request(`https://ironpulse.test/api/commands/profile?commandId=${commandId}`))).status, 503);
});
