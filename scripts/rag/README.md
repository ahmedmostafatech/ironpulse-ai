# RAG ingestion

Apply the migrations through `0006_exercise_rep_units.sql` using the linked remote workflow in `supabase/README.md`. Migration 0004 adds verified local image paths, Arabic metadata and source provenance without replacing existing UUIDs. Migration 0006 adds repetition units on installations with an older deployed 0002. Browser roles can read active exercises; they cannot write the catalog, read embeddings, or call the RAG RPC.

First download the complete exercise catalog and its photographs:

```powershell
npm run media:fetch
npx tsx scripts/rag/ingest.ts --exercises-only --dry-run
```

The exercise-only validator checks 870+ records, unique slugs, valid substitutions, bilingual cues, local start/end image paths, and every referenced file's JPEG signature. Source exercises without photography retain an empty image list; no placeholder image is substituted.

To seed exercises using your existing Supabase CLI login, without a service key or Gemini requests:

```powershell
npx tsx scripts/rag/ingest.ts --exercises-only --remote=hlxamsxcbdrqughmoigh
```

This builds a temporary SQL file containing the validated catalog, performs one transactional upsert by `slug`, and removes the file afterward. It preserves existing UUIDs and workout references. The CLI may request database authentication if its cached login has expired. Run CLI database commands sequentially.

From the repository root, validate the entire corpus and catalog without credentials, network access, or database writes:

```powershell
npx tsx scripts/rag/ingest.ts --dry-run
```

Recent Node.js releases can also run this script with `node --experimental-strip-types scripts/rag/ingest.ts --dry-run`. The ingest script itself uses only Node built-ins and REST APIs; it does not need an SDK or a package.json change.

Set these **server-only** values in the root `.env.local` (or the process environment):

```dotenv
GEMINI_API_KEY=your-gemini-api-key
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
# Optional. Use the same model for ingestion and production retrieval.
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
```

Then run:

```powershell
npx tsx scripts/rag/ingest.ts
```

Use `--exercises-only` without `--remote` to upsert through REST using only `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The Gemini key is required only for research-document embeddings. The full command reads `.env.local` using Node's native environment loader without replacing existing process values, validates the complete catalog and research chunks, then requests `RETRIEVAL_DOCUMENT` embeddings at **768 dimensions**. It normalizes every vector and verifies finite values, count, and nonzero norm. Gemini `gemini-embedding-001` otherwise defaults to a larger vector; the explicit output dimensionality is essential. Requests retry rate limits, timeouts, and transient server failures with bounded backoff. Diagnostic messages omit credentials, response bodies, and request URLs.

Document upserts use `source_chunk_id` (the stable JSON `id`); exercise upserts use `slug`. Existing UUID primary keys and workout references remain intact. Re-running updates current rows; it does not delete removed chunks, remove legacy rows, or deactivate exercises outside this catalog. Embedding all documents finishes before database writes. The two table writes are separate REST transactions: if either fails, fix the error and re-run; upserts make recovery idempotent. Do not run competing ingestions with different embedding models.

For retrieval, embed the user's query with **the same model**, `taskType: "RETRIEVAL_QUERY"`, and `outputDimensionality: 768`, and normalize it. Call `match_rag_documents` from server code with a service-role Supabase client:

```typescript
const { data, error } = await supabase.rpc("match_rag_documents", {
  query_embedding: normalizedQueryEmbedding,
  match_count: 6,                  // 1–30
  match_threshold: 0.2,           // cosine similarity, -1 to 1
  filter_topic: null,             // exact topic string, or null
  filter_embedding_model: "gemini-embedding-001",
});
```

The RPC includes `source_chunk_id`, bilingual content, citation metadata, model, and cosine similarity. It excludes legacy rows without a curated ID and filters the model so different embedding spaces cannot be mixed. Safety retrieval should also include the explicitly applicable injury/youth/older-adult rules; similarity ranking alone cannot guarantee that every restriction is included. Use the AI layer's profile and routine validation before presenting a plan.

After switching embedding models, re-ingest every chunk and use the new model for every query. `text-embedding-004` was shut down on January 14, 2026; remove that override and re-ingest with `gemini-embedding-001`. Embeddings from different models are not interchangeable despite sharing a 768-dimensional storage format. No remote ingestion or migration is performed by a dry run.

## Diagnose production plan generation

The plan endpoint runs on Node.js with `maxDuration = 180`. Its own deadline returns a logged `request_timeout` after 150 seconds; individual Gemini requests allow 40 seconds, database requests 15 seconds, and onboarding waits 165 seconds including the response body. Verify the deployed function reports 180 seconds in Vercel and that the project's compute configuration permits it. See [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration).

In Vercel **Settings → Environment Variables → Production**, set `GEMINI_API_KEY`, `SUPABASE_URL=https://hlxamsxcbdrqughmoigh.supabase.co`, and `SUPABASE_SERVICE_ROLE_KEY` for that same project. Keep `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` configured for user authentication. Optional overrides are `GEMINI_GENERATION_MODEL=gemini-3.5-flash-lite` and `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`. Redeploy after changing environment variables. Google client secrets and service credentials are never public variables.

The former generation default, `gemini-2.5-flash`, is deprecated. Google's [deprecation page](https://ai.google.dev/gemini-api/docs/deprecations) states that requests now route to `gemini-3.5-flash-lite`; its [model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) confirms structured outputs. The helper uses that replacement explicitly and omits deprecated sampling parameters, as required by the [migration guide](https://ai.google.dev/gemini-api/docs/whats-new-gemini-3.6#migrate-to-gemini-3-5-flash-lite). `gemini-embedding-001` remains supported; changing its embedding space requires a complete re-ingest.

Originally, `ai_unavailable` meant either a non-timeout network failure or any non-2xx HTTP response from Gemini, during query embedding or generation. Missing keys, catalog errors, and missing knowledge used other codes. Vercel runtime logs now record `[ai] request failed` with a stage and stable code. Gemini failures include only the HTTP status and canonical provider status (for example `PERMISSION_DENIED`, `NOT_FOUND`, or `RESOURCE_EXHAUSTED`). Logs never include prompts, health answers, document text, model output, user IDs, credentials, or provider error messages.

| Code | Stage / action |
| --- | --- |
| `ai_key_missing` | Add the server-only Gemini key in Production and redeploy. |
| `supabase_url_missing`, `supabase_service_key_missing`, `supabase_config_invalid` | Correct the server project URL/service key and redeploy. The URL can fall back to `NEXT_PUBLIC_SUPABASE_URL`. |
| `catalog_query_failed`, `invalid_catalog` | Check migrations, table access, and the logged SQLSTATE/PostgREST code. |
| `catalog_empty` | Ingest the exercise catalog. |
| `retrieval_rpc_failed`, `knowledge_query_failed` | Check the match function, pgvector, migrations and service-role privileges. |
| `embeddings_missing` | Ingest non-null curated embeddings with the same production embedding model. |
| `insufficient_knowledge` | Embeddings exist, but none meet the route's 0.45 similarity threshold. |
| `upstream_error` | Check the logged stage, HTTP status, and provider status; verify Gemini API access, model, billing and quota in Google AI Studio. |
| `upstream_network_error`, `upstream_timeout` | Network failure or a 40-second Gemini deadline, including body reads. Retry without re-entering answers. |
| `embedding_invalid` | Gemini returned an invalid/non-768-dimensional query vector. |
| `invalid_output`, `exercise_ids_invalid`, `ungrounded_ai_response` | Output parsing, schema/routine validation, exercise IDs, or source IDs failed. No plan is saved. |
| `request_timeout` | Check the logged stage at the overall deadline. |

`POST /api/ai/generate-plan` returns an unsaved draft with HTTP 200. The plan editor writes the confirmed plan to the user's Supabase account and caches it in IndexedDB. If confirmation fails, check the browser's `workout_plans` requests and site storage. Retrying confirmation reuses the draft ID.

Paste these read-only checks into the Supabase SQL editor. Missing tables/functions or vector errors indicate missing migrations; an empty result/count indicates missing data. The full bundled corpus currently contains 886 exercises and 30 research chunks. Counts may differ if the project contains additional data.

```sql
select count(*) as exercises,
       count(*) filter (where is_active) as active_exercises
from public.exercises;

select e.extname, e.extversion, n.nspname as extension_schema
from pg_extension e
join pg_namespace n on n.oid = e.extnamespace
where e.extname = 'vector';

select embedding_model,
       count(*) as documents,
       count(*) filter (where embedding is not null) as embedded,
       count(*) filter (
         where embedding is not null and source_chunk_id is not null
           and extensions.vector_dims(embedding) = 768
           and (embedding operator(extensions.<#>) embedding) < 0
       ) as retrievable
from public.rag_documents
group by embedding_model;

select p.oid::regprocedure as signature,
       pg_get_function_result(p.oid) as result,
       has_function_privilege('service_role', p.oid, 'EXECUTE')
         as service_role_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('match_rag_documents', 'consume_ai_rate_limit');

-- Run after verifying a compatible embedding exists. This uses a stored
-- document vector and makes no Gemini request or database mutation.
select count(*) as matches
from public.match_rag_documents(
  query_embedding => (
    select embedding from public.rag_documents
    where embedding is not null and source_chunk_id is not null
      and embedding_model = 'gemini-embedding-001'
    limit 1
  ),
  match_count => 6,
  match_threshold => 0.45,
  filter_topic => null,
  filter_embedding_model => 'gemini-embedding-001'
);
```

Migration `0002` creates `public.match_rag_documents(extensions.vector, integer, double precision, text, text)`. Migration `0005` preserves it and adds the server-only `consume_ai_rate_limit` RPC. Exercises live in `public.exercises`; research text and its vector live together in `public.rag_documents` (there is no separate embeddings table). Browser roles cannot read the research table or execute either RPC.

Apply missing migrations **sequentially**, following [`supabase/README.md`](../../supabase/README.md), then perform the full ingestion with the server credentials above in `.env.local`:

```powershell
npx supabase db push --remote=hlxamsxcbdrqughmoigh --dry-run
npx supabase db push --remote=hlxamsxcbdrqughmoigh --yes
npx supabase db lint --remote=hlxamsxcbdrqughmoigh --schema public --fail-on error
npx tsx scripts/rag/ingest.ts --dry-run
npx tsx scripts/rag/ingest.ts
```

`--exercises-only` does not create research embeddings. Ingestion and migrations are deployment operations to run deliberately; the app does not perform them or substitute sample AI responses. Onboarding commits the complete profile draft locally before requesting generation, retains it after failure, and re-enables the same button for retry.
