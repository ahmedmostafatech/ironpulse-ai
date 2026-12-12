# RAG ingestion

Apply `supabase/migrations/0001_init_security_and_schema.sql`, then `0002_rag_and_exercises.sql`, using the Supabase SQL editor or your normal migration workflow. Migration 0002 preserves the existing UUIDs and offline catalog columns. It enables pgvector, replaces the original IVFFlat index with HNSW, adds the curated fields, and creates the server-only cosine search RPC. Browser roles can read active exercises; they cannot read embeddings or call the RAG RPC.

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
# Optional. Default shown; text-embedding-004 requires provider availability.
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
```

Then run:

```powershell
npx tsx scripts/rag/ingest.ts
```

The script reads `.env.local` using Node's native environment loader without replacing existing process values. It validates all bilingual chunks and exactly 60 exercises, then requests `RETRIEVAL_DOCUMENT` embeddings at **768 dimensions**. It normalizes every vector and verifies finite values, count, and nonzero norm. Gemini `gemini-embedding-001` otherwise defaults to a larger vector; the explicit output dimensionality is essential. Requests retry rate limits, timeouts, and transient server failures with bounded backoff. Diagnostic messages omit credentials, response bodies, and request URLs.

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

After switching embedding models, re-ingest every chunk and use the new model for every query. `text-embedding-004` and `gemini-embedding-001` are not interchangeable despite sharing a 768-dimensional storage format. No remote ingestion or migration is performed by a dry run.
