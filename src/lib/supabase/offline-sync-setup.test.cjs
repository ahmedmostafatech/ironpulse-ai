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

async function main() {
  const pg = new PGlite({ extensions: { vector } });
  try {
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
main().catch((error) => { console.error(error); process.exitCode = 1; });
