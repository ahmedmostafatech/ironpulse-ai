// npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/coach-history.test.cjs
const assert = require("node:assert/strict");
const path = require("node:path");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter(item => /node_modules[/\\]\.bin$/.test(item)).map(item => path.dirname(item));
const dependency = name => require(require.resolve(name, { paths: [__dirname, ...packagePaths] }));
dependency("fake-indexeddb/auto");
dependency("tsx/cjs/api").register({ tsconfig: "tsconfig.json" });
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
const Dexie = require("dexie").default;
const alice = crypto.randomUUID();
const bob = crypto.randomUUID();
const server = new Map();
let user = alice;
let loseNextResponse = false;
let authReads = 0;
const client = {
  auth: { getSession: async () => {
    authReads++;
    return { data: { session: { user: { id: user } } } };
  } },
  from(table) {
    assert.equal(table, "coach_messages");
    const operation = {
      eq(key, owner) { assert.equal(key, "user_id"); assert.equal(owner, user); return this; },
      lte(key, value) { assert.equal(key, "created_at"); this.cutoff = value; return this; },
      order() { return this; },
      range(start, end) { this.start = start; this.end = end; return this; },
      async abortSignal() {
        if (this.cutoff) {
          for (const row of server.values()) if (row.user_id === user && row.created_at <= this.cutoff) server.delete(row.id);
          return { error: null };
        }
        return { data: [...server.values()].filter(row => row.user_id === user).slice(this.start, this.end + 1), error: null };
      },
    };
    return {
      delete: () => operation, select: () => operation,
      upsert(rows, options) {
        assert.equal(options.ignoreDuplicates, true);
        for (const row of rows) {
          assert.equal("sync_state" in row, false);
          assert.equal(row.user_id, user);
          server.set(row.id, row);
        }
        return { abortSignal: async () => {
          if (loseNextResponse) { loseNextResponse = false; throw new Error("Lost response"); }
          return { error: null };
        } };
      },
    };
  },
};
const browserPath = require.resolve("../supabase/browser.ts");
require.cache[browserPath] = { id: browserPath, filename: browserPath, loaded: true, exports: { createClient: () => client } };
const { db } = require("./db.ts");
const { clearCoachHistory, coachAnswer, coachHistory, recentHistory, recordExchange, syncCoachHistory } = require("./coach-history.ts");

async function run() {
  const legacy = new Dexie("IronPulseAI");
  legacy.version(4).stores({ saved_rag_answers: "id, owner_user_id, created_at" });
  await legacy.open();
  await legacy.table("saved_rag_answers").put({
    id: crypto.randomUUID(), owner_user_id: alice, question: "What is RPE?", answer: "Previous answer", citations: [],
    created_at: "2026-01-01T00:00:00Z",
  });
  legacy.close();
  await db.open();
  const archive = await coachHistory(alice);
  assert.deepEqual(archive.map(row => row.role), ["user", "assistant"]);
  assert.ok(archive.every(row => row.sync_state === "local_only"));
  await syncCoachHistory(alice);
  assert.equal(authReads, 0);

  const result = coachAnswer.parse({ answer: "My answer [1]", grounded: true, citations: [{ document_id: "doc", title: "A study" }] });
  const first = recordExchange(alice, "First question?", result);
  const other = recordExchange(bob, "Private question?", result);
  await db.coach_messages.bulkPut([...first, ...other]);
  loseNextResponse = true;
  await assert.rejects(syncCoachHistory(alice), /Lost response/);
  assert.equal((await coachHistory(alice)).length, 4);
  await syncCoachHistory(alice, true);
  assert.equal(server.size, 2, "retry uses the original UUIDs and leaves legacy messages private");
  const saved = await coachHistory(alice);
  assert.equal(saved.length, 4);
  assert.equal(saved.at(-1).citations[0].id, "doc");
  assert.equal(saved.at(-1).sync_state, "synced");
  const recent = recentHistory([...Array(8).fill(first).flat(), ...other], alice);
  assert.equal(recent.length, 10);
  assert.ok(recent.every(row => row.content !== "Private question?" && !("citations" in row)));

  await db.coach_messages.where("user_id").equals(alice).delete();
  await syncCoachHistory(alice, true);
  assert.equal((await coachHistory(alice)).length, 2, "remote history restored on a fresh device");
  navigator.onLine = false;
  await clearCoachHistory(alice);
  await syncCoachHistory(alice);
  assert.equal(server.size, 2);
  assert.equal((await coachHistory(alice)).length, 0);
  assert.equal((await coachHistory(bob)).length, 2);
  navigator.onLine = true;
  user = bob;
  await assert.rejects(syncCoachHistory(alice), /account changed/);
  user = alice;
  navigator.locks = { request: async (name, callback) => { assert.ok(name.includes(alice)); await callback(); } };
  await syncCoachHistory(alice, true);
  assert.equal(server.size, 0);
  assert.equal(await db.coach_resets.count(), 0);
  assert.equal((await coachHistory(bob)).length, 2);
  console.log("PASS coach history migration, offline mirror, idempotent retry, owner isolation, context limit and offline clear");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  db.close();
  await db.delete();
});
