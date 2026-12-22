# IronPulse AI project roadmap

Updated 22 December 2026 · Branch `main`

## Summary

- **Offline performance** — Opening the library used to start a 1,746-photo download. It now shows 20 cards at a time, loads visible thumbnails and lets people save just their active plan. A local Chrome test went from 1,056 background JPEG requests to zero.
- **Coach reliability** — Two reproducible validation failures can produce the same generic error. The deployed endpoint requires sign-in, and the linked research database passed a retrieval check. The cause of the reported signed-in failure remains open.
- **Workout hardening** — Phase 4.1 passes local domain/offline regressions and native PostgreSQL transaction, concurrency and security tests. Server-authoritative operations, complete available history hydration and compensating undo are implemented; controlled hosted deployment and real-device verification remain pending. See the [Phase 4.1 report](docs/architecture/PHASE_4_1_WORKOUT_HARDENING.md).
- **Nutrition** — Phase 5 implements owner-created foods, deterministic units and recipes/composite meals, immutable meal snapshots, daily history/summaries, explicit optional goals, and shared-outbox offline synchronization. Local automated/domain/database/build checks pass; provider data, live-browser/device checks and hosted release remain pending. See the [Phase 5 report](docs/architecture/PHASE_5_NUTRITION.md) and [architecture audit](docs/architecture/PHASE_5_AUDIT.md).
- **Next priority** — Separately review the pending workout/nutrition migrations and API release, then verify interrupted sessions and nutrition logs on real devices. No hosted migrations or production deployment were performed during Phase 5. The existing coach reliability investigation remains future work.

## What is already in place

Phases 1A and 1B established the dark RTL design system, shared navigation and Senior Mode. Phase 2 simplified the landing and Google sign-in experience in Egyptian Arabic. Phase 3 added plan review before saving, screened exercise swaps, coach context and history, muscle highlighting and YouTube search. Phase 4 adds durable, owner-scoped workout sessions with pinned prescriptions, revisioned operations, compensating undo, Dexie recovery, and an additive Supabase protocol that is awaiting controlled deployment. Phase 5 adds nutrition documents and commands through the same durable queue and owner/session fencing. Legacy workout logs and manual daily totals remain readable; food-derived nutrition summaries and explicit goals are separate from legacy totals and plan estimates.

## Offline performance check

In `012e701`, [PwaRegister](src/components/pwa-register.tsx) sent `CACHE_EXERCISE_MEDIA` on entry to `/exercises` and on reconnect. The [service worker](public/sw.js) read two media manifests and started six parallel downloads across the catalog. The exercise JPEGs alone total **94.1 MiB**. Rendering fewer cards could not stop that independent queue.

The new worker prepares the anonymous shell for the area being used and caches images on request. It ignores the old download message. Supabase, API calls and private page content stay out of Cache Storage. On activation it removes older IronPulse media caches, so people upgrading should save their plan photos again while connected.

| Local Chrome observation | Before | Current build |
| --- | ---: | ---: |
| Worker requests for media manifests | 2 | 0 |
| Worker requests for original JPEGs | 1,056 | 0 |
| Total page and worker request events | 1,138 | 48 |
| Observed encoded response bodies | 61.8 MB | 0.46 MB |

These are two fresh browser runs of the local production build at 1280 × 900, with no scrolling, measured until six seconds after the first card appeared. Request events include page and worker activity. Bytes come from Chrome network logs and exclude headers. The first run ended while downloads were still in progress. Viewport, font availability, connection and caching affect the totals.

- [Exercise library](src/components/exercise-library.tsx) searches all 886 records in the [generated index](src/data/exercises-index.json). **عرض المزيد** adds 20 results. Search and filters reset the count. Four thumbnails loaded in the measured viewport. Details request the original pair and English steps as needed. Local Arabic guidance works offline.
- [Save plan photos](src/lib/offline/plan-photos.ts) runs from **حفظ تمارين خطتي للأوفلاين** in the account menu. It resolves available local photos for the current owner's active plan, removes duplicates and downloads up to four at once. The browser test used 15 exercises with photos, downloaded 30 JPEGs and fetched zero more on repeat. Storage limits or interruptions may leave a partial download.
- **Offline launch** uses the prepared training shell or falls back to the cached library at `/`. Dashboard and workout navigation use `/offline` with the local session. A browser test with the HTTP cache cleared confirmed that the dashboard and coach drawer still opened. A separate test opened a saved workout offline with both photos.

## Root-cause check for `POST /api/ai/coach`

**Status — two local failures reproduced, production attribution pending.** The service worker returns immediately for POSTs and skips `/api/*`. The [drawer](src/components/coach/RagCoachDrawer.tsx) sends the question, language and up to 10 prior messages. It displays a generic error for every unsuccessful HTTP response except 401 and 429, discarding the server's `error.code`. The message alone cannot identify the cause.

The [route](src/app/api/ai/coach/route.ts) authenticates the user and applies the hourly limit. It loads [five context queries](src/app/api/ai/coach/context.ts) alongside query embedding and [research retrieval](src/app/api/ai/_lib/rag.ts). It then checks Gemini's JSON, source IDs and inline citations. Conversation sync uses [coach_messages](supabase/migrations/0007_coach_chat_history.sql) separately, after a successful answer or when refreshing history.

### Evidence collected

| Check | Result |
| --- | --- |
| Signed-out POST to the deployed endpoint | HTTP 401 `unauthorized`, private and uncached. This verifies the authentication boundary only. |
| Linked Supabase project, read-only | Migration history through `0007`, history table present, all 24 queried context columns present, service role can execute both rate-limit and retrieval functions. |
| Research data and RPC | All 30 curated documents have nonzero 768-dimensional `gemini-embedding-001` vectors. A stored vector queried at the route's 0.45 threshold returned six schema-valid matches. |
| Gemini model metadata using local configuration | Both default models advertised their required methods, `embedContent` and `generateContent`. Deployment variables, generation quota and request latency remain unverified. |

### Local reproductions

With the [API test fixtures](src/app/api/ai/_lib/api-security.test.cjs), keep one valid retrieved document and vary the simulated model reply.

| Reply or condition | Observed result | Explanation |
| --- | --- | --- |
| One valid ID and marker `[1]` | 200, grounded | The marker maps to the retrieved source. |
| Same ID and marker `[١]` | 502 `ungrounded_ai_response` | The route's marker expression only recognizes ASCII digits. |
| Documents retrieved, model reports insufficient evidence with `source_ids: []` | 502 `invalid_ai_response` | The prompt permits an abstention, but the [schema](src/app/api/ai/_lib/schemas.ts) requires at least one ID. |
| Populated corpus, no match at 0.45 | 200, `grounded: false` | The route returns a predefined insufficient-evidence message before generation. |
| Medical context read fails | 503 `coach_context_unavailable` | The route stops before generating advice with unknown restrictions. |

### How to confirm the production cause

1. Reproduce one signed-in question and a short follow-up. Record the time, HTTP status, JSON `error.code`, elapsed time and request ID. Match them to the Vercel function logs. Exclude prompts, health information, account identifiers, cookies, keys and raw model output. No authenticated failure trace or Vercel runtime logs were available for this review.
2. Follow the code to the failing stage. For 401 check session renewal. For 429 respect `Retry-After`. For 503 inspect the context, rate-limit or retrieval code and compare deployed configuration with the [RAG setup](scripts/rag/README.md). For 502 distinguish provider errors from schema or citation failures. For a timeout compare the drawer's 90-second limit with two sequential Gemini calls of up to 40 seconds each plus database work.
3. If the log has no stage, add sanitized stage reporting for context, validation and unexpected exceptions. The route calls [errorResponse](src/app/api/ai/_lib/http.ts) without a fallback stage. Both local 502 cases returned a code without a diagnostic log. Confirm the fix by repeating the original request and testing a follow-up under the same account.

## Phased plan

Phase 5 nutrition is implemented locally. Later work remains proposed for review; hosted rollout is a separate operation.

| Phase | Work | Completion criteria |
| --- | --- | --- |
| **4 · Durable workout execution** — implemented locally | Separate sessions from plans; persist pinned prescriptions, operations, undo, recovery and revision-aware sync. | Local execution, reload recovery, account isolation and conflict records pass; hosted deployment remains pending. |
| **4.1 · Workout execution hardening** — verified locally, including native PostgreSQL | Server-authoritative shared-domain operations; atomic history/receipts/undo; revision-anchored hydration; strict outbox acknowledgment and owner isolation. | 265 local regression checks, 26 native workout PostgreSQL groups with 12 concurrency scenarios, 24 native Phase 2A groups and 19 PGlite migration groups pass. Migrations 0009/0010 and actual device/hosted behavior await controlled deployment and verification. |
| **5 · Nutrition and food logging** — implemented and verified locally; release pending | Owner-created catalog, explicit bases/provenance, deterministic conversions and recipes/composites, immutable meal snapshots, timezone-aware history/summaries, user goals, shared-outbox CAS synchronization and recovery. | Domain, React rendering, offline persistence, native PostgreSQL concurrency/RLS, full migrations and build pass. No external dataset or automatic targets. Live-browser/device/hosted verification remains pending; see [Phase 5](docs/architecture/PHASE_5_NUTRITION.md). |
| **6 · Coach reliability** — proposed | Confirm the deployed failure. Add stage reporting, normalize Arabic citation digits, define a safe abstention path and align client and server deadlines. | A signed-in Arabic question and follow-up succeed with verified sources. Insufficient evidence returns a fixed message. Unknown IDs and failed restriction reads still block advice. Timeouts preserve the draft. |
| **7 · Plan and workout continuity** — proposed | Handle plan changes on another device, show when saved photos need refreshing and test storage pressure, session changes and interrupted sync. | An edited plan reopens correctly offline. Reconnection syncs each set and tracker change once. Switching accounts never shows another owner's plan or history. |
| **8 · Progress and release checks** — proposed | Add weekly summaries from workout logs, then automate the mobile and offline checks against a production build. | Totals match the logs after edits and undo. Arabic RTL and Senior Mode work on narrow screens. Each release checks network traffic, offline reload and coach failures. |

## Verification

Run [the repository checks](README.md#verification), including `npx tsc --noEmit`, `npm run build`, the worker and plan-photo tests, and `npm run media:verify`. Use `npx tsx scripts/rag/ingest.ts --dry-run` for local corpus validation.

For a browser check, use a clean profile and include worker traffic. Open `/exercises`, reconnect, load 20 → 40 → 60 cards and change a filter. Confirm the reset to 20, open a detail sheet, then reload offline. With a test account, save an active plan twice, disconnect and open the installed app, dashboard, saved workout and chat history. Sending new questions and approving a plan still require a connection.
