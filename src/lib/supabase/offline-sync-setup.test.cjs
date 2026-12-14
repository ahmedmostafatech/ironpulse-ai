// Run: npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node src/lib/supabase/offline-sync-setup.test.cjs
// Actual Postgres + pgvector checks; no live Supabase project or credentials.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const packagePaths = (process.env.PATH ?? "").split(path.delimiter)
  .filter((item) => /node_modules[/\\]\.bin$/.test(item)).map((item) => path.dirname(item));
const dependency = (name) => require(require.resolve(name, {
  paths: [__dirname, ...packagePaths],
}));
const { PGlite } = dependency("@electric-sql/pglite");
const { vector } = dependency("@electric-sql/pglite-pgvector");
const root = path.resolve(__dirname, "../../..");
const readSql = (file) => fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
const setup = readSql(path.join(__dirname, "offline-sync-setup.sql"));
const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
const mutationA = "20000000-0000-4000-8000-000000000001";
const mutationB = "20000000-0000-4000-8000-000000000002";
const day = "2026-12-12";

async function createAuthFixture(pg) {
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    insert into auth.users(id) values ('${ownerA}'), ('${ownerB}');
  `);
}

async function verifyProductionMigrations() {
  const pg = new PGlite({ extensions: { vector } });
  try {
    await createAuthFixture(pg);
    const migrationsDirectory = path.join(root, "supabase/migrations");
    const migrations = [
      "0001_init_security_and_schema.sql", "0002_rag_and_exercises.sql",
      "0003_app_preferences.sql", "0004_exercise_media_catalog.sql", "0005_offline_sync.sql",
      "0006_exercise_rep_units.sql", "0007_coach_chat_history.sql",
    ];
    assert.equal(readSql(path.join(migrationsDirectory, "0005_offline_sync.sql")), setup,
      "the standard migration must preserve the independently applied offline setup SQL");
    for (const migration of migrations) await pg.exec(readSql(path.join(migrationsDirectory, migration)));
    await pg.exec(readSql(path.join(migrationsDirectory, "0005_offline_sync.sql")));
    await pg.exec("grant usage on schema extensions to anon, authenticated, service_role");
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerA]);
    await pg.exec("set role authenticated");

    const inserted = await pg.query("insert into public.profiles(user_id,display_name) values($1::uuid,'Owner A') returning preferences", [ownerA]);
    assert.deepEqual(inserted.rows[0].preferences, {}, "profile preferences default to an object");
    await pg.query("update public.profiles set preferences=$1::jsonb where user_id=$2::uuid", [JSON.stringify({ language: "ar", theme: "dark", senior_mode: true }), ownerA]);
    assert.equal((await pg.query("select preferences->>'theme' as theme from public.profiles")).rows[0].theme, "dark");
    await assert.rejects(pg.query("update public.profiles set preferences='[]'::jsonb where user_id=$1::uuid", [ownerA]), /profiles_preferences_object/);
    await assert.rejects(pg.query("insert into public.profiles(user_id) values($1::uuid)", [ownerB]), /row-level security/);
    const addMessage = (owner) => pg.query(
      "insert into public.coach_messages (user_id,role,content) values ($1::uuid,'user','My question') returning id", [owner]);
    const message = (await addMessage(ownerA)).rows[0];
    await assert.rejects(addMessage(ownerB), /row-level security/);
    await assert.rejects(pg.query("update public.coach_messages set content='changed'"), /permission denied/);

    const apply = (owner, mutation) => pg.query(
      "select public.apply_daily_tracker_mutation($1::uuid,$2::uuid,$3::date,250) as tracker",
      [owner, mutation, day],
    );
    assert.equal((await apply(ownerA, mutationA)).rows[0].tracker.water_ml, 250);
    assert.equal((await apply(ownerA, mutationA)).rows[0].tracker.water_ml, 250, "production migration installs idempotent tracker writes");
    await assert.rejects(apply(ownerB, mutationB), /owner mismatch/);
    await assert.rejects(pg.query("select * from public.offline_mutation_receipts"), /permission denied/);
    await assert.rejects(pg.query("select * from public.consume_ai_rate_limit($1::uuid,'coach',2,3600)", [ownerA]), /permission denied/);
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerB]);
    assert.equal((await pg.query("select * from public.coach_messages")).rows.length, 0);
    assert.equal((await pg.query("delete from public.coach_messages returning id")).rows.length, 0);
    await addMessage(ownerB);
    assert.equal((await pg.query("delete from public.coach_messages returning id")).rows.length, 1);
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerA]);
    assert.deepEqual((await pg.query("select id from public.coach_messages")).rows, [message]);
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerB]);
    assert.equal((await pg.query("select * from public.profiles")).rows.length, 0, "RLS hides another owner's profile/preferences");
    assert.equal((await pg.query("update public.profiles set preferences='{}'::jsonb where user_id=$1::uuid returning user_id", [ownerA])).rows.length, 0,
      "RLS blocks changes to another owner's preferences");
    assert.equal((await pg.query("select * from public.daily_trackers")).rows.length, 0);
    await pg.exec("reset role; set role anon");
    await assert.rejects(pg.query("select * from public.coach_messages"), /permission denied/);
    await assert.rejects(apply(ownerB, mutationB), /permission denied/);
    await pg.exec("reset role");

    const column = await pg.query("select column_default,is_nullable from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='preferences'");
    assert.equal(column.rows[0].is_nullable, "NO");
    assert.match(column.rows[0].column_default, /\{\}/);
    const profileRls = await pg.query("select relrowsecurity from pg_class where oid='public.profiles'::regclass");
    assert.equal(profileRls.rows[0].relrowsecurity, true);
    const mediaColumn = await pg.query("select column_name from information_schema.columns where table_schema='public' and table_name='exercises' and column_name='image_urls'");
    assert.equal(mediaColumn.rows.length, 1, "the media catalog migration applies in sequence");

    const embedding = JSON.stringify(Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0));
    await pg.query(`insert into public.rag_documents(title,content,source,source_chunk_id,content_en,citation_label,embedding_model,embedding)
      values('Curated evidence','Evidence','ACSM','fixture-paper','English evidence','Fixture source','gemini-embedding-001',$1::extensions.vector)`, [embedding]);
    await pg.exec("set role service_role");
    const matches = await pg.query("select * from public.match_rag_documents($1::extensions.vector,6,0.45,null,'gemini-embedding-001')", [embedding]);
    assert.equal(matches.rows[0].content_en, "English evidence", "offline migration preserves the richer pgvector RAG RPC");
    const rate = await pg.query("select * from public.consume_ai_rate_limit($1::uuid,'coach',2,3600)", [ownerA]);
    assert.equal(rate.rows[0].allowed, true);
    await pg.exec("reset role");
    console.log("PASS: migrations 0001–0007 install together, owner-only profile and chat access, media catalog, offline RPC idempotency and permissions, pgvector RAG preservation");
  } finally { await pg.close(); }
}

async function main() {
  const pg = new PGlite({ extensions: { vector } });
  try {
    await createAuthFixture(pg);
    await pg.exec(readSql(path.join(root, "supabase/migrations/0001_init_security_and_schema.sql")));
    await pg.exec(setup);
    await pg.exec(setup); // Setup can be rerun without deleting receipts/data.
    await pg.exec("grant usage on schema extensions to anon, authenticated, service_role");
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerA]);
    await pg.exec("set role authenticated");

    const apply = (owner, mutation, delta = 250) => pg.query(
      "select public.apply_daily_tracker_mutation($1::uuid, $2::uuid, $3::date, $4::integer) as tracker",
      [owner, mutation, day, delta],
    );
    assert.equal((await apply(ownerA, mutationA)).rows[0].tracker.water_ml, 250);
    assert.equal((await apply(ownerA, mutationA)).rows[0].tracker.water_ml, 250, "retry must not double hydration");
    await assert.rejects(apply(ownerA, mutationA, 500), /different payload/);
    await assert.rejects(apply(ownerB, mutationB), /owner mismatch/);
    await assert.rejects(pg.query("select * from public.offline_mutation_receipts"), /permission denied/);
    await assert.rejects(pg.query("select * from public.consume_ai_rate_limit($1::uuid,'coach',2,3600)", [ownerA]), /permission denied/);

    await apply(ownerA, mutationB);
    assert.equal((await apply(ownerA, mutationA)).rows[0].tracker.water_ml, 500, "replay returns current multi-device state");
    const amount = (await pg.query("select water_ml from public.daily_trackers")).rows[0].water_ml;
    assert.equal(amount, 500);
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ownerB]);
    assert.equal((await pg.query("select * from public.daily_trackers")).rows.length, 0, "RLS hides another owner's tracker");
    await pg.exec("reset role");

    await pg.exec("set role service_role");
    const limit = () => pg.query("select * from public.consume_ai_rate_limit($1::uuid,'coach',2,3600)", [ownerA]);
    const decisions = await Promise.all([limit(), limit(), limit(), limit()]);
    assert.deepEqual(decisions.map((result) => result.rows[0].allowed), [true, true, false, false]);
    assert.ok(decisions[2].rows[0].retry_after_seconds > 0);
    await pg.exec("reset role");
    await pg.query("update public.ai_rate_limits set window_started_at=now()-interval '2 hours' where user_id=$1::uuid", [ownerA]);
    await pg.exec("set role service_role");
    assert.equal((await limit()).rows[0].allowed, true, "expired rate window resets");
    await pg.exec("reset role");

    const embedding = JSON.stringify(Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0));
    await pg.query("insert into public.rag_documents(title,content,source,embedding) values('Test evidence','Evidence','Test source',$1::extensions.vector)", [embedding]);
    await pg.exec("set role service_role");
    const matches = await pg.query("select * from public.match_rag_documents($1::extensions.vector,6,0.45,null,'gemini-embedding-001')", [embedding]);
    assert.equal(matches.rows.length, 1);
    assert.equal(matches.rows[0].source, "Test source");
    await pg.exec("reset role; set role authenticated");
    await assert.rejects(pg.query("select * from public.match_rag_documents($1::extensions.vector)", [embedding]), /permission denied/);
    await pg.exec("reset role");

    // When the other branch's richer RPC exists, setup must keep its return type.
    const ragMigration = path.join(root, "supabase/migrations/0002_rag_and_exercises.sql");
    if (fs.existsSync(ragMigration)) {
      await pg.exec("drop function public.match_rag_documents(extensions.vector,integer,double precision,text,text)");
      await pg.exec(readSql(ragMigration));
      await pg.exec(setup);
      const definition = await pg.query("select pg_get_function_result('public.match_rag_documents(extensions.vector,integer,double precision,text,text)'::regprocedure) as result");
      assert.match(definition.rows[0].result, /content_en/);
    }
    console.log("PASS: SQL setup reruns, tracker idempotency and ownership, current-state retries, RLS, shared rate limits, pgvector retrieval and RAG compatibility");
  } finally {
    await pg.close();
  }
}
main().then(verifyProductionMigrations).catch((error) => { console.error(error); process.exitCode = 1; });
