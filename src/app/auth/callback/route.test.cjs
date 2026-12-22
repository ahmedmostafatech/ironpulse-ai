// Real callback route and Next request/response; controlled OAuth/profile adapter.
// These tests do not perform live OAuth, hosted writes, or browser verification.
const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
require("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
const { NextRequest } = require("next/server");

const owner = "10000000-0000-4000-8000-000000000001";
const rows = new Map();
const writes = [];
const reads = [];
let concurrentProfile;
let exchanges;

const client = {
  auth: {
    exchangeCodeForSession: async code => {
      assert.equal(code, "safe-test-code"); exchanges++;
      return { error: null };
    },
    getUser: async () => ({ data: { user: { id: owner, user_metadata: {} } }, error: null }),
  },
  from(table) {
    assert.equal(table, "profiles");
    let filteredOwner;
    const query = {
      select(columns) { assert.equal(columns, "preferences"); return query; },
      eq(column, value) {
        assert.equal(column, "user_id"); filteredOwner = value;
        return query;
      },
      async maybeSingle() {
        assert.equal(filteredOwner, owner);
        reads.push(filteredOwner);
        const row = rows.get(filteredOwner);
        return { data: row ? { preferences: structuredClone(row.preferences) } : null, error: null };
      },
      async upsert(value, options) {
        writes.push({ value: structuredClone(value), options: structuredClone(options) });
        if (concurrentProfile) rows.set(owner, structuredClone(concurrentProfile));
        // The existing foundation column defaults to English. A first sign-in
        // must explicitly supply the Arabic product default in both locations.
        if (!(options?.ignoreDuplicates && rows.has(value.user_id))) {
          rows.set(value.user_id, { preferred_language: "en", preferences: {}, ...structuredClone(value) });
        }
        return { error: null };
      },
    };
    return query;
  },
};
const serverPath = require.resolve("../../../lib/supabase/server.ts");
require.cache[serverPath] = { id: serverPath, filename: serverPath, loaded: true,
  exports: { createClient: async () => client } };
const { GET } = require("./route.ts");
const request = () => new NextRequest("https://ironpulse.test/auth/callback?code=safe-test-code&next=/nutrition");

beforeEach(() => { rows.clear(); writes.length = 0; reads.length = 0; exchanges = 0; concurrentProfile = undefined; });

test("first OAuth sign-in explicitly creates Arabic preferences without relying on the English database default", async () => {
  const response = await GET(request());
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "https://ironpulse.test/onboarding");
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(exchanges, 1); assert.deepEqual(reads, [owner]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].value.user_id, owner);
  assert.equal(writes[0].value.preferred_language, "ar");
  assert.equal(writes[0].value.preferences.language, "ar");
  assert.deepEqual(writes[0].options, { onConflict: "user_id", ignoreDuplicates: true });
  assert.equal(rows.get(owner).preferred_language, "ar");
  assert.equal(rows.get(owner).preferences.language, "ar");
});

for (const language of ["en", "ar"]) {
  test(`returning OAuth account retains its explicit ${language} profile without an upsert`, async () => {
    const existing = { user_id: owner, preferred_language: language,
      preferences: { language, onboarding_completed: true, preserved: "owned setting" },
      display_name: "Existing athlete" };
    rows.set(owner, structuredClone(existing));
    const response = await GET(request());
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), "https://ironpulse.test/nutrition");
    assert.deepEqual(reads, [owner]); assert.equal(writes.length, 0);
    assert.deepEqual(rows.get(owner), existing);
  });

  test(`concurrent first-sign-in setup preserves an existing ${language} profile using ignoreDuplicates`, async () => {
    const existing = { user_id: owner, preferred_language: language,
      preferences: { language, onboarding_completed: true, preserved: "concurrent setting" },
      display_name: "Concurrent athlete" };
    concurrentProfile = existing;
    const response = await GET(request());
    assert.equal(response.status, 307);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].options, { onConflict: "user_id", ignoreDuplicates: true });
    assert.equal(writes[0].value.preferences.language, "ar");
    assert.deepEqual(rows.get(owner), existing);
  });
}
