Run these steps after installing the root project dependencies. API validation has a scoped dependency manifest so this work does not change the shared root package files:

```powershell
npm ci --prefix src/app/api
```

Set these values in `.env.local`, then restart Next.js:

```dotenv
# Required for Google OAuth and all authenticated requests.
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-or-publishable-key

# Required for the AI endpoints. Keep both values server-side.
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
GEMINI_API_KEY=your-gemini-api-key

# Optional canonical origin for OAuth redirects; defaults to the request origin.
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Optional model overrides. Corpus and query embeddings must use the SAME model
# and 768 dimensions. Defaults are shown here.
GEMINI_GENERATION_MODEL=gemini-3.5-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
```

Configure Google's client ID and secret in **Supabase Authentication > Providers > Google**. The application does not read `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET`; they do not need to be in `.env.local`. Configure Google's authorized redirect URI as `https://<project-ref>.supabase.co/auth/v1/callback`. In Supabase's URL Configuration, set the Site URL to `http://localhost:3000` and allow `http://localhost:3000/auth/callback` (plus production equivalents). The existing Google sign-in button starts PKCE; the callback creates a profile without resetting an existing profile.

Apply the project's schema migrations first, including the AI/RAG migration if present. Then run [offline-sync-setup.sql](./offline-sync-setup.sql) in the Supabase SQL editor. This file stays here to respect this branch's permitted paths. It adds mutation IDs, an atomic tracker RPC and receipt ledger, a shared rate limiter, and a service-only vector search function when the RAG branch has not already supplied it. Keep this SQL as the last setup step after migrations: the richer RAG function has a different return shape, and both are supported by the API. No schema changes run automatically on an application request.

Populate `exercises` and embed `rag_documents` before testing generation. RAG access uses the service-role client on the server; workout-plan writes use the authenticated user's SSR client and RLS. Curated bilingual RAG results and the original `content`/`source` results are both supported. Without relevant evidence, the coach returns `grounded: false` and an empty citation list; plan generation returns 422.

Both endpoints accept same-origin JSON POST requests with the signed-in browser's cookies. The server uses shared database limits of **5 plan requests/hour/user** and **30 coach requests/hour/user**, returning 429 and `Retry-After` when exceeded. A missing limiter fails closed with 503. Error responses omit secrets and database/provider details.

```ts
await fetch("/api/ai/generate-plan", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    metrics: { age: 30, height_cm: 175, weight_kg: 75, experience: "beginner" },
    goal: "strength", // muscle_gain | fat_loss | strength | general_fitness
    injuries: ["knee pain"],
    equipment: ["dumbbell"],
    days_per_week: 3,
    session_minutes: 60,
    language: "en", // en | ar
  }),
});

await fetch("/api/ai/coach", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ question: "How should I increase my training volume?", language: "en" }),
});
```

The existing `registerOnlineSync()` startup hook initializes the offline owner from Supabase auth events and starts sync on initial load, local writes, reconnection, and auth changes. Before enabling owner-specific controls, initialize auth (or call `setOfflineOwner(user.id)` from a known session); `getOfflineOwner()` exposes the current local owner. Writes made as a guest stay local and are never silently attached to a later account. Scope IndexedDB reads to `owner_user_id` in consuming UI code.

```ts
import { incrementWater, toggleCreatine, logWorkoutSet } from "@/lib/offline/sync-engine";

await incrementWater(); // +250 ml
await toggleCreatine(); // toggles between 0 and 5 g
await logWorkoutSet({ exercise_name_en: "Goblet squat", set_number: 1, weight_kg: 12, reps: 10 });
```

Each local record and queue entry commits in one IndexedDB transaction, without a network or auth wait. Sub-10ms completion is a performance target, dependent on device/storage contention; it is not a browser timing guarantee. Immutable queue entries preserve order within the same record stream. Stable mutation IDs prevent duplicate sets, while the tracker RPC applies water deltas once across devices. Nutrition assignments follow commit order. A failed mutation waits with capped exponential backoff; unrelated records can continue while a dependent record stays behind its predecessor. The durable outbox retains synced, conflict, and permanent-failure records for diagnostics. Cross-tab Web Locks and an IndexedDB lease prevent overlapping flushes. Keep server receipt rows while offline retries remain possible.

Verification:

```powershell
npx tsc --noEmit
node --test src/app/api/ai/_lib/api-security.test.cjs
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/sync-engine.test.cjs
npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node src/lib/supabase/offline-sync-setup.test.cjs
```

The offline tests use Dexie with `fake-indexeddb`; the SQL tests run actual Postgres and pgvector in memory. These test-only dependencies resolve from npm's cache and do not change the root manifest. Live OAuth, Gemini, and hosted Supabase integration require a configured project and credentials.
