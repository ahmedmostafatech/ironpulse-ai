// Local only; no environment DSN, project ID, .env, or live Supabase access.
// PGlite: npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs
// Independent sessions: npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs --native
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { userProfileSchema } = require("../../domains/profile/index.ts");
const { profileCommandResultSchema } = require("../../infrastructure/supabase/profile-command-repository.ts");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter(item => /node_modules[/\\]\.bin$/.test(item)).map(item => path.dirname(item));
const resolve = name => require.resolve(name, { paths: [__dirname, ...packagePaths] });
const read = name => fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", name), "utf8").replace(/^\uFEFF/, "");
const owners = [1, 2, 3].map(n => `10000000-0000-4000-8000-00000000000${n}`);
const [ownerA, ownerB, ownerC] = owners;
const createdAt = "2026-12-20T00:00:00.000Z";
let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log(`PASS ${passed}: ${name}`); }

async function authFixture(db) {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
  `);
  for (const owner of owners) await db.query("insert into auth.users values($1::uuid)", [owner]);
}
async function asOwner(db, owner = ownerA) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner ?? ""]);
  await db.exec("set role authenticated");
}
async function admin(db) { await db.exec("reset role"); }
async function seedLegacy(db) {
  for (const owner of owners) await db.query(
    "insert into public.profiles(user_id,display_name,preferences) values($1::uuid,'Legacy owner',$2::jsonb)",
    [owner, JSON.stringify({ mystery: { preserved: true }, age: 28, unsupported_goal: "original" })]);
}
async function call(db, id = randomUUID(), expected = null, name = "سلمى", overrides = {}) {
  const args = { id, type: "profile.update-display-name", expected, time: createdAt, version: 1,
    payload: { displayName: name }, ...overrides };
  const rows = await db.query("select public.apply_profile_command($1::uuid,$2::text,$3::bigint,$4::timestamptz,$5::integer,$6::jsonb) as result",
    [args.id, args.type, args.expected, args.time, args.version, JSON.stringify(args.payload)]);
  return profileCommandResultSchema.parse(rows.rows[0].result);
}
async function state(db, owner = ownerA) {
  const row = (await db.query("select phase1_revision,phase1_profile,display_name,preferences from public.profiles where user_id=$1::uuid", [owner])).rows[0];
  if (row?.phase1_revision !== null && row?.phase1_revision !== undefined) {
    row.phase1_revision = Number(row.phase1_revision);
    assert.ok(Number.isSafeInteger(row.phase1_revision));
  }
  return row;
}
async function receiptCount(db, id) {
  return (await db.query("select count(*)::int as n from public.command_receipts where user_id=$1::uuid and command_id=$2::uuid", [ownerA, id])).rows[0].n;
}

async function sharedChecks(db) {
  await asOwner(db);
  await check("migration preserves legacy data and does not invent a revision", async () => {
    const row = await state(db);
    assert.equal(row.phase1_revision, null);
    assert.equal(row.phase1_profile, null);
    assert.deepEqual(row.preferences, { mystery: { preserved: true }, age: 28, unsupported_goal: "original" });
  });
  await check("SQL boundary rejects unsupported/malformed commands without receipts", async () => {
    for (const changes of [
      { type: "profile.replace" }, { type: null }, { version: 2 }, { version: null },
      { id: "20000000-0000-0000-0000-000000000001" },
      { payload: {} }, { payload: null }, { payload: { displayName: 1 } },
      { payload: { displayName: "Name", userId: ownerB } },
      { payload: { displayName: "" } }, { payload: { displayName: " Name " } },
      { payload: { displayName: "\u00a0Name" } }, { payload: { displayName: "😀".repeat(101) } },
      { expected: -1 }, { expected: "9007199254740992" }, { time: null },
    ]) {
      const id = randomUUID();
      const result = await call(db, id, null, "Name", changes);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_input");
      assert.equal(await receiptCount(db, id), 0);
    }
    await assert.rejects(db.query("select public.apply_profile_command($1::uuid,'profile.update-display-name')", [randomUUID()]), /does not exist/);
    await assert.rejects(db.query("select public.apply_profile_command('invalid','profile.update-display-name',null,$1::timestamptz,1,'{}')", [createdAt]), /invalid input syntax/);
  });
  await check("known zero is a conflict against uninitialized null", async () => {
    const result = await call(db, randomUUID(), 0);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "conflict");
    assert.equal(result.error.details.currentRevision, null);
    assert.equal((await state(db)).phase1_revision, null);
  });
  const initialId = randomUUID();
  let initial;
  await check("explicit null initializes the canonical overlay once with Phase 1 unknowns", async () => {
    const legacy = await state(db);
    initial = await call(db, initialId);
    assert.equal(initial.ok, true);
    assert.equal(initial.value.receipt.resultingRevision, 1);
    const row = await state(db);
    const profile = userProfileSchema.parse(row.phase1_profile);
    assert.equal(profile.revision, 1);
    assert.equal(profile.personal.displayName.value, "سلمى");
    assert.deepEqual(profile.personal.age, { status: "unknown", reason: "not_provided" });
    assert.deepEqual(profile.training.experience, { status: "unknown", reason: "not_provided" });
    assert.deepEqual(row.preferences, legacy.preferences);
    assert.equal(row.display_name, legacy.display_name);
  });
  await check("replay returns the exact durable result and payload reuse is rejected", async () => {
    assert.deepEqual(await call(db, initialId), initial);
    for (const changes of [
      { payload: { displayName: "Different" } }, { expected: 1 },
      { time: "2026-12-21T00:00:00Z" },
    ]) {
      const result = await call(db, initialId, null, "سلمى", changes);
      assert.equal(result.error.code, "idempotency_key_reuse");
    }
    assert.equal((await state(db)).phase1_revision, 1);
    const stored = (await db.query("select result,payload_fingerprint,outcome from public.command_receipts where command_id=$1::uuid", [initialId])).rows[0];
    assert.deepEqual(profileCommandResultSchema.parse(stored.result), initial);
    assert.equal(stored.payload_fingerprint.length, 64);
    assert.doesNotMatch(JSON.stringify(stored.result), /سلمى|mystery|displayName/);
  });
  await check("patch advances revision and preserves unknown/provenance and legacy information", async () => {
    await admin(db);
    await db.query("update public.profiles set phase1_profile=jsonb_set(phase1_profile,'{personal,age}', $2::jsonb) where user_id=$1::uuid",
      [ownerA, JSON.stringify({ status: "unknown", reason: "legacy_unconfirmed" })]);
    await asOwner(db);
    const before = await state(db);
    const result = await call(db, randomUUID(), 1, "Second name");
    assert.equal(result.ok, true);
    const after = await state(db);
    assert.equal(after.phase1_revision, 2);
    const expected = structuredClone(before.phase1_profile);
    expected.revision = 2;
    expected.personal.displayName.value = "Second name";
    assert.deepEqual(userProfileSchema.parse(after.phase1_profile), expected);
    assert.deepEqual(after.preferences, before.preferences);
    assert.deepEqual(await call(db, initialId), initial, "retry still returns the original receipt after a later edit");
  });
  await check("stale conflicts are durable and retries return that same conflict", async () => {
    const id = randomUUID();
    const stale = await call(db, id, 1, "Stale");
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "conflict");
    assert.deepEqual(stale.error.details, { entityId: ownerA, expectedRevision: 1, currentRevision: 2 });
    assert.deepEqual(await call(db, id, 1, "Stale"), stale);
    assert.equal((await state(db)).phase1_revision, 2);
  });
  await check("lost-response retry applies its effect once and retrieves its original receipt", async () => {
    const id = randomUUID();
    await call(db, id, 2, "After lost response"); // Deliberately discard the response.
    const retry = await call(db, id, 2, "After lost response");
    assert.equal(retry.ok, true);
    assert.equal(retry.value.receipt.resultingRevision, 3);
    assert.equal((await state(db)).phase1_revision, 3);
    assert.equal(await receiptCount(db, id), 1);
  });
  await check("protected columns and established revision cannot be written/reset directly", async () => {
    await assert.rejects(db.query("update public.profiles set phase1_revision=1 where user_id=$1::uuid", [ownerA]), /permission denied/);
    await assert.rejects(db.query("update public.profiles set phase1_profile='{}'::jsonb where user_id=$1::uuid", [ownerA]), /permission denied/);
    await assert.rejects(db.query("insert into public.profiles(user_id,phase1_revision) values($1::uuid,1)", [ownerA]), /permission denied/);
    await assert.rejects(db.query("delete from public.profiles where user_id=$1::uuid", [ownerA]), /cannot be deleted directly/);
    await assert.rejects(db.query("delete from public.command_receipts"), /permission denied/);
    await assert.rejects(db.query("update public.command_receipts set outcome='applied'"), /permission denied/);
    assert.equal((await state(db)).phase1_revision, 3);
  });
  await check("existing AppProvider upserts and OAuth-style column writes remain permitted", async () => {
    const before = (await state(db)).phase1_profile;
    await db.query(`insert into public.profiles(user_id,display_name,preferred_language,high_contrast,preferences)
      values($1::uuid,'Legacy updated','ar',false,$2::jsonb) on conflict(user_id) do update
      set display_name=excluded.display_name,preferred_language=excluded.preferred_language,
      high_contrast=excluded.high_contrast,preferences=excluded.preferences`, [ownerA, JSON.stringify({ legacy_only: true })]);
    assert.deepEqual((await state(db)).phase1_profile, before);
    await db.query("update public.profiles set avatar_url='fixture' where user_id=$1::uuid", [ownerA]);
  });
  await check("RLS hides other owners, command IDs are owner-scoped, missing auth/anon fail closed", async () => {
    await asOwner(db, ownerB);
    assert.equal((await db.query("select * from public.command_receipts")).rows.length, 0);
    assert.equal((await db.query("select * from public.profiles where user_id=$1::uuid", [ownerA])).rows.length, 0);
    assert.equal((await db.query("update public.profiles set display_name='wrong' where user_id=$1::uuid returning user_id", [ownerA])).rows.length, 0);
    assert.equal((await call(db, initialId, null, "Other owner's name")).ok, true);
    await assert.rejects(db.query("insert into public.command_receipts(user_id,command_id,command_type,schema_version,command_created_at,payload_fingerprint,outcome) values($1,$2,'profile.update-display-name',1,now(),repeat('a',64),'processing')", [ownerB, randomUUID()]), /permission denied/);
    await asOwner(db, null);
    assert.equal((await call(db)).error.code, "unauthenticated");
    await admin(db); await db.exec("set role anon");
    await assert.rejects(call(db), /permission denied/);
    await assert.rejects(db.query("select * from public.command_receipts"), /permission denied/);
    await asOwner(db);
  });
  for (const [name, table, timing, event, code, deferred] of [
    ["before mutation / receipt insertion", "command_receipts", "before", "insert", "P0001", false],
    ["before profile persistence", "profiles", "before", "update", "23514", false],
    ["during profile persistence", "profiles", "after", "update", "P0001", false],
    ["during receipt finalization", "command_receipts", "before", "update", "23514", false],
    ["at deferred commit", "command_receipts", "after", "update", "23514", true],
  ]) {
    await check(`transaction rollback ${name} leaves no partial effect or receipt`, async () => {
      await admin(db);
      await db.exec(`create or replace function public.phase2a_test_failure() returns trigger language plpgsql as $$
        begin raise exception 'Private fixture failure' using errcode='${code}'; end; $$;
        create ${deferred ? "constraint " : ""}trigger phase2a_test_failure ${timing} ${event} on public.${table}
        ${deferred ? "deferrable initially deferred " : ""}for each row execute function public.phase2a_test_failure();`);
      await asOwner(db);
      const before = await state(db);
      const id = randomUUID();
      if (deferred) await assert.rejects(call(db, id, 3, "Must roll back"), /Private fixture failure/);
      else {
        const result = await call(db, id, 3, "Must roll back");
        assert.equal(result.ok, false);
        assert.ok(["constraint_failure", "persistence_failure"].includes(result.error.code));
        assert.doesNotMatch(JSON.stringify(result), /Private fixture/);
      }
      assert.deepEqual(await state(db), before);
      assert.equal(await receiptCount(db, id), 0);
      await admin(db);
      await db.exec(`drop trigger phase2a_test_failure on public.${table}`);
      await asOwner(db);
      assert.equal((await call(db, id, 3, "Must roll back")).ok, true, "same ID succeeds after a rolled-back failure");
      // Reset to the fixture baseline administratively, never through the protocol.
      await admin(db);
      await db.query("update public.profiles set phase1_revision=$2,phase1_profile=$3::jsonb where user_id=$1::uuid",
        [ownerA, before.phase1_revision, JSON.stringify(before.phase1_profile)]);
      await asOwner(db);
    });
  }
  await check("no processing reservation can commit", async () => {
    await admin(db);
    await assert.rejects(db.query(`insert into public.command_receipts(user_id,command_id,command_type,schema_version,command_created_at,payload_fingerprint,outcome)
      values($1,$2,'profile.update-display-name',1,now(),repeat('a',64),'processing')`, [ownerA, randomUUID()]), /must be finalized/);
    await asOwner(db);
  });
  await check("missing profile and exhausted safe-integer revision produce durable rejections", async () => {
    await admin(db);
    await db.query("delete from public.profiles where user_id=$1::uuid", [ownerC]);
    await asOwner(db, ownerC);
    const missingId = randomUUID();
    const missing = await call(db, missingId);
    assert.equal(missing.error.code, "profile_not_found");
    assert.deepEqual(await call(db, missingId), missing);
    await admin(db);
    await db.query("insert into public.profiles(user_id) values($1::uuid)", [ownerC]);
    await asOwner(db, ownerC);
    assert.equal((await call(db)).ok, true);
    await admin(db);
    await db.query("update public.profiles set phase1_revision=9007199254740991,phase1_profile=jsonb_set(phase1_profile,'{revision}','9007199254740991') where user_id=$1::uuid", [ownerC]);
    await asOwner(db, ownerC);
    const exhausted = await call(db, randomUUID(), Number.MAX_SAFE_INTEGER);
    assert.equal(exhausted.error.code, "revision_exhausted");
    await asOwner(db);
  });
}

async function pgliteChecks() {
  const { PGlite } = require(resolve("@electric-sql/pglite"));
  const { vector } = require(resolve("@electric-sql/pglite-pgvector"));
  const db = new PGlite({ extensions: { vector } });
  try {
    await authFixture(db);
    const names = fs.readdirSync(path.resolve(__dirname, "../../../supabase/migrations")).filter(name => name.endsWith(".sql")).sort();
    for (const name of names) {
      if (name.startsWith("0008")) await seedLegacy(db);
      await db.exec(read(name));
    }
    await check("all actual migrations 0001–0010 install together in local PostgreSQL/WASM", async () => {
      assert.equal(names.length, 10);
    });
    await sharedChecks(db);
    console.log(`RESULT: ${passed} integration groups passed; PGlite is single-session and does NOT verify concurrent transaction contention.`);
  } finally { await db.close(); }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function wrap(client) { return { query: (sql, args) => client.query(sql, args), exec: sql => client.query(sql) }; }
async function waitForLock(observer, pid) {
  const limit = Date.now() + 5000;
  while (Date.now() < limit) {
    const row = (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0];
    if (row?.wait_event_type === "Lock") return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail("The competing session did not enter a database lock wait");
}
async function contentionChecks(server, observer) {
  const left = server.getPgClient(), right = server.getPgClient();
  await left.connect(); await right.connect();
  const a = wrap(left), b = wrap(right);
  try {
    await asOwner(a, ownerC); await asOwner(b, ownerC);
    const pid = (await right.query("select pg_backend_pid() as pid")).rows[0].pid;
    await admin(observer);
    await observer.query("update public.profiles set phase1_profile=null,phase1_revision=null where user_id=$1::uuid", [ownerC]);
    for (const [label, revision, duplicate, rollback, changed] of [
      ["two initializers", null, false, false, false],
      ["same expected revision", 1, false, false, false],
      ["concurrent duplicate ID", 2, true, false, false],
      ["duplicate ID with different payload", 3, true, false, true],
      ["duplicate after first transaction rolls back", 4, true, true, false],
    ]) {
      await check(`independent PostgreSQL sessions: ${label}`, async () => {
        const id = randomUUID();
        await a.exec("begin; set local statement_timeout='10s'");
        await b.exec("begin; set local statement_timeout='10s'");
        const first = await call(a, id, revision, "Winner");
        assert.equal(first.ok, true);
        // Observe the actual blocked backend before releasing the first commit.
        const pending = call(b, duplicate ? id : randomUUID(), revision, changed ? "Other payload" : "Winner");
        pending.catch(() => {});
        await waitForLock(observer, pid);
        await a.exec(rollback ? "rollback" : "commit");
        const second = await pending;
        await b.exec("commit");
        if (changed) assert.equal(second.error.code, "idempotency_key_reuse");
        else if (duplicate && !rollback) assert.deepEqual(second, first);
        else if (rollback) assert.equal(second.ok, true);
        else assert.equal(second.error.code, "conflict");
        const current = await state(observer, ownerC);
        assert.equal(current.phase1_revision, revision === null ? 1 : revision + 1);
      });
    }
  } finally {
    await Promise.allSettled([left.query("rollback"), right.query("rollback")]);
    await Promise.allSettled([left.end(), right.end()]);
  }
}

async function nativeChecks() {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(resolve("embedded-postgres")).href);
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ironpulse-phase2a-"));
  const server = new EmbeddedPostgres({ databaseDir, port: await freePort(), user: "postgres",
    password: randomUUID(), persistent: true, postgresFlags: ["-h", "127.0.0.1"],
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {}, onError: () => {} });
  let client;
  let started = false;
  try {
    await server.initialise(); await server.start(); started = true;
    client = server.getPgClient(); await client.connect();
    const db = wrap(client);
    console.log(`Native PostgreSQL version: ${(await db.query("show server_version")).rows[0].server_version}`);
    await authFixture(db);
    // Native test needs no vector binaries. Extract the exact production profile
    // table/trigger/policy, then apply the actual additive 0003 and 0008 files.
    const foundation = read("0001_init_security_and_schema.sql");
    for (const pattern of [
      /create or replace function public\.set_updated_at\(\)[\s\S]*?\$\$;/,
      /create table if not exists public\.profiles \([\s\S]*?\n\);/,
      /create trigger profiles_set_updated_at[\s\S]*?;/,
      /create policy "profiles owner access"[\s\S]*?;/,
    ]) {
      const sql = foundation.match(pattern)?.[0]; assert.ok(sql, "production profile schema extract exists");
      await db.exec(sql);
    }
    await db.exec("alter table public.profiles enable row level security; grant select,insert,update,delete on public.profiles to authenticated");
    await db.exec(read("0003_app_preferences.sql")); await seedLegacy(db);
    await db.exec(read("0008_phase2a_command_protocol.sql"));
    await sharedChecks(db);
    await contentionChecks(server, db);
    const id = randomUUID();
    await asOwner(db, ownerB);
    const before = await call(db, id, 1, "Restart persists receipt");
    assert.equal(before.ok, true);
    await client.end(); client = null;
    await server.stop(); started = false;
    await server.start(); started = true;
    client = server.getPgClient(); await client.connect();
    const reopened = wrap(client);
    await asOwner(reopened, ownerB);
    await check("durable receipt survives PostgreSQL process restart", async () => {
      assert.deepEqual(await call(reopened, id, 1, "Restart persists receipt"), before);
      assert.equal((await state(reopened, ownerB)).phase1_revision, 2);
    });
    console.log(`RESULT: ${passed} native integration/concurrency groups passed using separate PostgreSQL sessions and a process restart.`);
  } finally {
    if (client) await client.end();
    if (started) await server.stop();
    // Retain this isolated OS-temp fixture for inspection; no recursive deletion.
    console.log(`Local test data retained at ${databaseDir}`);
  }
}

(process.argv.includes("--native") ? nativeChecks() : pgliteChecks())
  .catch(error => { console.error(error); process.exit(1); });
