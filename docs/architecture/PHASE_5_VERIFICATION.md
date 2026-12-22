# Phase 5 verification gate — Nutrition & Food Logging

Audit date: 2026-12-22. Scope: the existing Phase 5 implementation at the commit below. This report records fresh execution and source inspection; previous completion reports are context, not test evidence. No implementation fixes were authorized or made.

## A. Baseline

| Check | Observed result |
| --- | --- |
| Repository | `D:\Coding\ironpulse-ai` |
| Branch: `git branch --show-current` | `main` |
| HEAD: `git rev-parse HEAD` | `9652aed78288f985819b3c5fde3eca7387f1697e`, exactly the requested commit |
| Initial `git status --porcelain=v1` | No output: clean, including untracked files |
| Commit subject | `feat(nutrition): implement offline-first nutrition logging` |
| Runtime | Node `v24.21.0`, npm `11.19.0`; installed Next.js reports `15.5.29` |
| Repository guidance | No applicable `AGENTS.md` found at repository/ancestor paths or in the repository file inventory |
| Documentation read in full | `docs/architecture/PHASE_5_NUTRITION.md`, `PHASE_5_AUDIT.md`, and `PHASE_4_1_WORKOUT_HARDENING.md` |

The implementation report describes local verification and explicitly leaves browser, device, and hosted testing pending. The prerequisite audit describes the pre-implementation baseline; its proposals were checked against the current source. The Phase 4.1 document supplies the shared command, receipt, lease, recovery, and restricted-write requirements.

Exact Phase 5 changed-file inventory, established with `git show --format= --name-only HEAD` (41 files):

```text
.github/workflows/workout-postgres.yml
PROJECT_ROADMAP.md
docs/architecture/PHASE_5_AUDIT.md
docs/architecture/PHASE_5_NUTRITION.md
public/sw.js
src/app/api/commands/nutrition/route.test.cjs
src/app/api/commands/nutrition/route.ts
src/app/nutrition/page.tsx
src/app/offline/page.tsx
src/application/nutrition/command-service.test.ts
src/application/nutrition/command-service.ts
src/application/nutrition/service.ts
src/application/nutrition/time-input.test.ts
src/application/nutrition/time-input.ts
src/components/app/AccountMenu.tsx
src/components/dashboard/CommandCenter.tsx
src/components/nutrition/CatalogPicker.tsx
src/components/nutrition/DashboardNutritionCard.tsx
src/components/nutrition/FoodEditor.tsx
src/components/nutrition/GoalsEditor.tsx
src/components/nutrition/MealEditor.tsx
src/components/nutrition/NutritionFields.tsx
src/components/nutrition/NutritionSpace.tsx
src/components/nutrition/RecipeEditor.tsx
src/components/nutrition/nutrition-ui.test.cjs
src/components/nutrition/nutrition.css
src/domains/goals-constraints/models.ts
src/domains/nutrition/README.md
src/domains/nutrition/contracts.ts
src/domains/nutrition/engine.ts
src/domains/nutrition/index.ts
src/domains/nutrition/nutrition.test.ts
src/infrastructure/supabase/nutrition-command-repository.ts
src/lib/offline/db.ts
src/lib/offline/nutrition-outbox.test.cjs
src/lib/offline/nutrition-shell.test.cjs
src/lib/offline/sync-engine.ts
src/lib/supabase/nutrition.test.cjs
src/lib/supabase/phase2a-command.test.cjs
src/middleware.ts
supabase/migrations/0011_phase5_nutrition.sql
```

Actual routes: `/nutrition` renders `NutritionSpace`; `/offline?space=nutrition` selects it within the generic anonymous shell; dashboard and AccountMenu link to nutrition. Food, recipe, meal, goals, daily summary, and history views are panels within `/nutrition`, not additional routes. `POST /api/commands/nutrition` is the authenticated write boundary. The command is version-1 `nutrition.put`, with food/recipe/meal/goals aggregate type, stable operation/entity/owner IDs, expected revision, timestamp, and document payload. The sole new migration is `0011_phase5_nutrition.sql`; Dexie adds version 9.

Checklist derived from source: strict facts/identity/provenance; explicit quantities/conversions/precision; recipe derivation; immutable meal snapshots; entry editing/removal; timezone/day boundaries; explicit goals; atomic local/outbox saves; delivery/receipt/CAS/recovery fencing; SQL ownership/RLS/grants/atomicity/concurrency/indexes; current regressions/build; rendered UI states; actual browser/device behavior; future hosted contracts. Evidence and remaining gaps follow.

## B. Architecture findings

| Status | Boundary and evidence |
| --- | --- |
| PASS | Pure contracts and deterministic engine are in `src/domains/nutrition/contracts.ts` and `engine.ts`; no React, storage, network, or LLM dependency enters the calculation engine. |
| PASS | `src/application/nutrition/service.ts:23`, `persistNutritionDocument`, owns optimistic local persistence; `:80`, `importRemoteNutritionRecord`, validates remote import; conflict export/acceptance is at `:140` onward. One no-op account-fence exception is documented in D/J. |
| PASS | `src/application/nutrition/command-service.ts:35`, `executeNutritionOperation`, validates the authenticated owner, looks up receipts, loads owned canonical state, applies the shared domain, and requests a restricted SQL commit. `confirmedResult` at `:10` validates the returned result. Browser totals are not trusted. |
| PASS | `src/infrastructure/supabase/nutrition-command-repository.ts:15`, `readReceipt`, and `:21`, `readRecord`, explicitly filter owner even with privileged credentials; `:31` writes through the RPC. |
| PASS | `src/lib/offline/db.ts:318` adds only the aggregate store. `src/lib/offline/sync-engine.ts:681` dispatches nutrition through the existing worker and `sync_queue`; there is no second queue or competing scheduler. |
| PASS | Legacy `daily_trackers` and plan estimates remain separate: `NutritionSpace.tsx:704` labels manual values as Cairo-day references; `GoalsEditor.tsx:51` explains that plan estimates never populate targets. Dashboard derives intake through `DashboardNutritionCard.tsx`. |
| PASS | No external food import, generated nutrient facts, nutrition provider, or new nutrition AI action was found in this implementation. Catalog ownership/provenance does not establish the real-world accuracy of facts supplied by a user. |

## C. Data integrity

All PASS findings here combine actual source inspection with the successful relevant tests included in F. Scope is the implemented domain and local/database harnesses, not real-device behavior.

| Area | Status and concrete evidence |
| --- | --- |
| Food IDs and ownership | PASS. `contracts.ts:46` defines UUID ID/owner and canonical timestamps; `nutritionOperationSchema` at `:93` binds operation, document, kind, owner, and timestamp. `normalizeNutritionDocument` rejects foreign ingredient/entry snapshots (`engine.ts:129`, `:140`). Forms reuse existing IDs or create UUIDs (`FoodEditor.tsx:56`). |
| Measurement basis and provenance | PASS. `nutritionFactsSchema` permits numbers or null per metric (`contracts.ts:26`); food nutrition has an explicit positive quantity basis. `nutritionSourceSchema` (`:38`) requires a reference for label/reference sources. Source kind, source reference, and quality are copied into snapshots. Labels describe user-supplied provenance, not verified laboratory data. |
| Unknown versus zero | PASS. `unknownNutritionFacts` and `zeroNutritionFacts` are separate (`engine.ts:36`); `NutritionFields.tsx:12` initializes all facts to null. Blank form fields map to null (`:47`, `:53`). A default measurement basis of 100 g is a quantity convention, not default nutrient facts. |
| Dimensions and conversions | PASS. `canonicalQuantity` / `quantityRatio` (`engine.ts:40`, `:53`) scale kg/g and l/ml within their dimensions. Count/named-serving conversions are food-specific. Only explicit `gramsPerMilliliter` bridges mass and volume. Unsupported conversions throw `invalid_conversion`; no implicit ml=g rule exists. |
| Fractions and precision | PASS. `nutritionNumberSchema` / positive quantities (`contracts.ts:16`) reject nonfinite, negative, zero quantity, over-limit, and over-precision values. BigInt rational arithmetic (`engine.ts:11`) rounds half-up once to 0.001 per ingredient/entry; aggregation sums milli-units and rejects overflow. The one-billion bound is representational, not a dietary target. |
| Recipe derivation | PASS. `calculateRecipe` (`engine.ts:98`) derives ingredient totals from snapshots. `normalizeNutritionDocument` (`:123`) replaces submitted totals with full-yield facts, binds nutrition basis to yield, and rejects inconsistent serving counts/conversions. Any missing ingredient metric leaves that total null; fractional servings use the exact yield/count relationship. |
| Snapshot history | PASS. `snapshotOf`, `createFoodSnapshot`, and `createRecipeSnapshot` (`engine.ts:102`) deep-copy facts, basis, names, conversions, source, and version timestamp. Existing meal entry IDs cannot receive changed snapshots (`applyNutritionOperation`, `:168`). Updating food/recipe does not join through or rewrite past meals. Explicit replacement uses a new entry ID in `MealEditor.tsx:208`. |
| Meal transitions | PASS. `applyNutritionOperation` (`engine.ts:158`) enforces owner/identity, expected revision, immutable creation time, nondecreasing update time, and derived entry nutrition. `MealEditor.tsx:50` creates/edits metadata and entries; quantity changes retain snapshots; remove-entry controls filter entries from the next aggregate. Empty meals are allowed. No destructive whole-record deletion API/UI is implemented; entry deletion is supported as requested. |
| Time and calendar days | PASS locally for ordinary four-digit-year dates, with the extended-year defect below. `MealDocument` stores a canonical UTC instant plus IANA recording timezone (`contracts.ts:72`). `mealTimeToInstant` (`application/nutrition/time-input.ts:3`) rejects rollover dates and new DST gaps/folds; unchanged time/zone preserves an existing exact instant (`:63`). `dayInTimeZone` / `summarizeDay` (`engine.ts:179`, `:195`) use an explicit viewer timezone, with owner filtering. Cairo boundaries and fractional-hour/DST cases execute in the regression suite. |
| Persisted daily aggregation | PASS. `NutritionSpace.tsx:112` reads owner-scoped saved records; `:159` summarizes persisted meals. `aggregateNutrition` (`engine.ts:85`) returns nullable complete totals, known subtotals, per-metric missing counts, completeness, and entry count. Zero entries yield zero recorded intake; unread/failed storage yields unknown/loading/error, not a false empty day. The dashboard uses the same engine and explicitly labels Cairo grouping. |
| Goals | PASS. `src/domains/goals-constraints/models.ts:104` defines nullable targets with literal `user_reported` provenance. Goals ID must equal owner (`contracts.ts:100`). `GoalsEditor.tsx:18` starts unknown and records user provenance; generated plan estimates have no path into these targets. |

Limits: the engine validates supplied snapshots and their ownership, not whether an initial snapshot truthfully describes a catalog source or physical food. Retained-entry immutability compares with the immediately preceding aggregate; removed IDs are not tombstoned globally. Normal UI replacements generate fresh IDs. These are scope boundaries, not evidence of historical rows being rewritten by catalog edits.

Confirmed edge-input defect, FAIL, low severity: nutrition's private canonical-instant validator (`contracts.ts:23`) accepts extended-year ISO timestamps, but summary grouping uses the shared four-digit-year `instantSchema` (`src/core/contracts/time.ts:9`, `engine.ts:179`). A fileless actual-domain probe normalized an otherwise valid empty meal with `occurredAt:'+010000-01-01T00:00:00.000Z'`, then `summarizeDay([meal],'2026-12-22','UTC',owner)` threw `invalid_input: Meal time must be a valid instant with an explicit UTC offset.` The filter evaluates the instant before deciding day membership, so even another day's summary fails for this owned input. The UI catches the error and shows unavailable totals; it does not fabricate zero. Ordinary meal-form four-digit-year inputs avoid this case. A separate fix should align accepted timestamp contracts and chronological comparisons; no fix was made here.

## D. Offline and synchronization

Actual operation lifecycle:

1. `NutritionSpace.save` (`NutritionSpace.tsx:174`) passes the editor's captured revision to `persistNutritionDocument` (`service.ts:23`). The latter normalizes, checks owner/auth generation, rejects stale editors and blocked conflicts, and bounds serialized UTF-8 commands to 512 KiB.
2. One Dexie transaction writes the optimistic `nutrition_records` row and immutable `nutrition_command` into shared `sync_queue` (`service.ts:30`, `:48`). A local save completes before delivery. A no-op identical document produces no new queue row.
3. Shared worker selection respects per-aggregate predecessors (`sync-engine.ts:375`), acquires the global lease, claims a row, and invokes `deliverNutritionCommand` (`:623`). Unrelated aggregates can progress.
4. Delivery posts same-origin JSON to `/api/commands/nutrition`; server Auth verification precedes privileged repository creation (`route.ts:12`). The application computes canonical state; SQL locks/checks owner and revision and commits state plus receipt atomically (E).
5. Delivery verifies the complete echoed operation, receipt identities/revision transition, owner/entity/type, and canonical recomputed state (`sync-engine.ts:623`). Changed payload under the same operation ID is not accepted as replay.
6. `acknowledgeNutritionCommand` (`sync-engine.ts:729`) rechecks account generation, exact row claim and expiry, global lease, queue identity/full payload, receipt, aggregate identity, and revision inside its IndexedDB transaction. It preserves later optimistic edits while advancing `remote_revision`; another account's row cannot be acknowledged.
7. Interrupted in-flight claims become retryable after expiry (`sync-engine.ts:908`); retries retain the operation UUID/payload/revision. A lost committed response can replay its immutable original server receipt. Fake IndexedDB reopen/replay and actual PostgreSQL restart both passed in their respective harnesses.
8. Pull refresh authenticates the current owner, loads 200-row UUID-keyset pages, canonicalizes PostgREST-style timestamps, and calls revision-fenced import (`service.ts:80`, `:111`). Dirty/pending/conflicted records, foreign owners, invalid documents, older revisions, and equal-revision mismatches cannot replace local work.

| Requirement | Result |
| --- | --- |
| Account isolation | PASS for tested save mutations, imports, delivery, acknowledgments, failure writes, and A→B→A generation changes. One confirmed low-severity no-op return exception below. UI subtree is keyed by account (`NutritionSpace.tsx:43`). |
| Claim/lease safety | PASS in controlled local tests: expired/replaced claim, lost lease, payload tamper, and switched auth cannot acknowledge or update another claim. Failure handling repeats the transactional fencing (`sync-engine.ts:960`). |
| Idempotency/duplicates | PASS locally and in native PostgreSQL: exact payload replay returns original result; changed full command under the same ID is rejected; concurrent duplicates produce one accepted revision. |
| Retry classification | PASS. Network/timeouts, authentication, 429 and retryable server responses defer/retry; explicit domain/key-reuse errors stop permanently; stale-revision 409 preserves canonical conflict state. Backoff/jitter/Retry-After are bounded (`sync-engine.ts:390`, `:623`, `:948`). |
| Conflict recovery | PASS within harness scope. Original losing document, commands, blocked successors, and canonical remote state are retained. `exportNutritionConflict` / `acceptRemoteNutritionConflict` (`service.ts:140`) require ownership, reject in-flight replacement, preserve recovery metadata, and cancel unsent dependents. UI acceptance requires a separate confirmation (`NutritionSpace.tsx:340`). |
| Permanent failures | FOLLOW-UP, medium operational impact. Without a canonical `remote_state`, recovery is export-only and the aggregate remains edit-blocked (`service.ts:35`, `:154`; `NutritionSpace.tsx:361`). No in-app repair/import/rebase exists. Export alone does not resolve the failure. |
| Actual offline durability | NOT VERIFIED on browser/device. Fake IndexedDB reopen is not proof of full application termination, storage eviction behavior, service-worker upgrade, expired offline sessions, or cross-tab/mobile Auth behavior. |

Confirmed exception: `persistNutritionDocument` returns `current` for an unchanged document at `service.ts:39` before the final `requireOwner` at `:56`. An isolated supplemental probe switched A→B after the awaited read and repeated an unchanged A save. It returned A's record while B was active:

```json
{"probe":"unchanged-save-account-switch","outcome":"returned","activeOwner":"10000000-0000-4000-8000-000000000002","returnedOwner":"10000000-0000-4000-8000-000000000001","revision":1,"queueBefore":1,"queueAfter":1}
```

FAIL, low severity: the no-op branch violates the async account-fence contract. There was no write or acknowledgment, the caller already provided the identical A document, and the UI remounts on account change. This does not demonstrate cross-account UI disclosure. A future authorized fix should recheck owner/generation before that early return and cover this interleaving.

Refresh is event-driven (mount/focus/reconnect/visibility/sync plus 60 seconds, `NutritionSpace.tsx:68`), not realtime push. Pull is fenced per aggregate, not a coherent multi-aggregate ledger snapshot. Catalog/history are currently processed in memory; large-history performance is unverified.

## E. Database and security

The actual `0011_phase5_nutrition.sql`, existing migration chain, repository, command service, API, and database harnesses were inspected. Native tests used independent connections and observed lock barriers. PGlite and mocked transport are not used as concurrency proof.

| Requirement | Status and evidence |
| --- | --- |
| Ownership/schema integrity | PASS locally. `0011:6`, `:28` bind owners to `auth.users`; `:14` binds document schema/ID/owner/type to record columns; `:19` binds goals identity to owner. The receipt table deliberately lacks an aggregate FK so rejected creates can have durable receipts. |
| SQL object ownership | PASS in isolated catalog probe: both tables owned by `postgres`. Actual hosted table/function ownership and default privileges are NOT VERIFIED. |
| RLS and historical account isolation | PASS in native PostgreSQL. RLS is enabled on both tables (`0011:47`); owner-only authenticated SELECT policies are at `:51`, `:53`. Native groups 12–14 exercise own/foreign records and receipts and known foreign entity IDs without returning foreign state. |
| Direct writes | PASS. `0011:49` revokes all table privileges from public/anon/authenticated/service_role; `:50` grants authenticated/service_role SELECT only. Native browser-write denial tests and an additional actual-SQL ACL probe confirm restrictions. Privileged server code also cannot directly UPDATE/DELETE these tables under service_role. |
| RPC permissions | PASS. `commit_nutrition_operation(uuid,jsonb,jsonb,jsonb)` (`0011:56`) is SECURITY DEFINER, empty search_path, UTC; EXECUTE is revoked from public/anon/authenticated (`:163`) and granted only to service_role (`:164`). Browser callers cannot submit materialized state to it. |
| API authentication and secrets | PASS in code/tests/local logged-out HTTP scope. Origin and 512 KiB body checks precede request-scoped `auth.getUser`; only an authenticated request constructs the privileged repository (`route.ts:12`). `server-ai.ts:1` is server-only and reads unprefixed service-role configuration. Private/no-store responses and generic persistence errors avoid leaking SQL details (`route.ts:24`, `:27`). Real hosted authenticated transport is unverified. |
| Authoritative calculations | PASS. `executeNutritionOperation` normalizes owned state and applies the shared engine. SQL deliberately trusts the service-role-only application's domain computation; it does not duplicate the entire TypeScript engine. |
| Atomicity | PASS in native PostgreSQL. Record upsert (`0011:141`) and durable result receipt (`:150`) share a transaction; exceptions roll back the block (`:154`). Native group 11 injects receipt-insert failure, observes no state/receipt, and successfully retries the same ID. |
| Idempotency/concurrency | PASS in native PostgreSQL. Operation advisory lock (`0011:94`), entity lock (`:95`), complete JSON duplicate comparison (`:96`), row lock/owner fence (`:104`), and locked revision CAS (`:113`) cover identical and changed duplicate IDs, concurrent create/edit, and stale revision. Native groups 15–19 observe five actual races. Group 20 confirms restart durability. |
| Revision/index constraints | PASS. Receipt PK supports exact operation lookup, record PK supports entity lookup, partial accepted-revision uniqueness (`0011:44`) prevents two accepted operations per entity/revision, and the goals partial unique index (`:23`) prevents multiple goal records per owner. |
| Indexes versus pull queries | FOLLOW-UP, low performance severity. `service.ts:122` filters owner and keyset-orders by `id` across all kinds. `0011:21` defines `(owner_user_id, entity_type, updated_at DESC, id)`, not `(owner_user_id,id)`. Existing indexes may filter or scan the PK, but there is no index directly matching that ordering. Representative query plans and hosted-scale latency remain unverified. |

The complete migration-chain suite installed actual migrations 0001–0011 together successfully in PGlite. Native nutrition/workout/profile harnesses execute their relevant migrations on fresh isolated PostgreSQL 17.9 clusters. Neither result verifies a hosted Supabase migration or PostgREST deployment.

## F. Automated test results

All commands below were actually executed during this audit. No tests were edited. Existing dependencies and already-cached optional database runtimes were used; no install/download/new dependency was performed. No standalone lint script/configuration is supplied by the project.

### Full non-database regression, once

Exact PowerShell discovery/run command:

```powershell
$phase5TestFiles = @(rg --files src scripts | Where-Object {
  $_ -match '[.]test[.](ts|cjs)$' -and
  $_.Replace([char]92, [char]47) -notmatch '^src/lib/supabase/(nutrition|workout-hardening|phase2a-command|offline-sync-setup)[.]test[.]cjs$'
})
if ($phase5TestFiles.Count -ne 32) { throw "Unexpected test discovery count: $($phase5TestFiles.Count)" }
Write-Output "Discovered $($phase5TestFiles.Count) non-database test files"
$phase5TestOutput = & node --test --import tsx --test-concurrency=4 @phase5TestFiles 2>&1
$phase5TestExit = $LASTEXITCODE
$phase5TestOutput | Select-Object -Last 25
if ($phase5TestExit -ne 0) { $phase5TestOutput; exit $phase5TestExit }
```

Actual result: **337 passed, 0 failed, 0 skipped, 0 cancelled**, 32 files, exit 0 (Node duration 10,328 ms). Some legacy CJS scripts expose one Node runner case for multiple internal assertions.

Nutrition cases included in that one run, not rerun separately:

| File | Passed cases |
| --- | --- |
| `src/domains/nutrition/nutrition.test.ts` | 15 |
| `src/application/nutrition/time-input.test.ts` | 4 |
| `src/application/nutrition/command-service.test.ts` | 7 |
| `src/lib/offline/nutrition-outbox.test.cjs` | 23 |
| `src/lib/offline/nutrition-shell.test.cjs` | 6 |
| `src/components/nutrition/nutrition-ui.test.cjs` | 11 |
| `src/app/api/commands/nutrition/route.test.cjs` | 6 |

The remaining cases include the existing profile, workout domain/application/outbox/API/repository, offline engine, training, AI/security, and legacy compatibility regressions.

### Existing database suites

Each command ran from the repository in its own PowerShell process. The PATH prefixes expose already-existing npm-cache runtimes to the harness; they do not change project dependencies.

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/nutrition.test.cjs
```

PASS, exit 0: **20 native PostgreSQL integration groups**, including 5 observed-lock independent-connection races, RLS/ownership, recipes/goals/snapshots, receipt rollback, and process restart.

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/workout-hardening.test.cjs
```

PASS, exit 0: **26 native Phase 4.1 groups**, including 12 concurrency scenarios, history, rollback, ownership, and restart.

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/phase2a-command.test.cjs --native
```

PASS, exit 0: **24 native profile groups**, including 5 contention groups and restart.

```powershell
$env:PATH = 'D:\npm-cache\_npx\21d76f5434f8ecae\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/phase2a-command.test.cjs
```

PASS, exit 0: **19 PGlite migration/profile groups**, actual migrations 0001–0011 installed together. This engine is not multi-connection concurrency evidence.

```powershell
$env:PATH = 'D:\npm-cache\_npx\21d76f5434f8ecae\node_modules\.bin;' + $env:PATH
node src/lib/supabase/offline-sync-setup.test.cjs
```

PASS, exit 0: **2 PGlite offline SQL groups**, setup rerun/idempotency, RLS/rate limits, pgvector compatibility, and migrations 0001–0007.

Cached versions: `embedded-postgres@17.9.0-beta.17`, `@electric-sql/pglite@0.6.3`, `@electric-sql/pglite-pgvector@0.1.3`. Native clusters used random OS-temp directories and loopback ports, without loading `.env`/DSNs. The harnesses stopped their PostgreSQL processes and retained test fixture directories; no existing/user database was reset. Synthetic fake IndexedDB resets inside existing tests affect that process's in-memory test backend only.

### TypeScript, production build, and supplemental checks

| Exact command/check | Actual outcome |
| --- | --- |
| `npm run typecheck` | PASS, exit 0; runs `tsc --noEmit`. |
| `npm run build`, with the four environment overrides below | PASS, exit 0; Next.js 15.5.29 compiled all routes, checked types, and completed optimization/traces. `/nutrition`, `/offline`, and `/api/commands/nutrition` are present. |
| `git diff --check` | PASS before and after report creation. |
| Browser runtime setup, exact import below | BLOCKED before browser discovery; missing `browser-service.mjs`. No browser assertions or screenshots. |
| Supplemental actual-SQL ACL/catalog probe, PowerShell here-string piped to `node -`, existing PGlite runtime, fresh role fixture plus actual 0011 | PASS: 36 denied write privileges across 3 roles × 2 tables × 6 write privileges; only authenticated/service_role SELECT; only service_role RPC EXECUTE; actual service-role UPDATE/DELETE denied; both tables RLS-enabled; SECURITY DEFINER/empty search_path/UTC verified. This is permission evidence, not concurrency evidence. |
| Supplemental no-op/account-switch probe, here-string piped to `node`, existing `fake-indexeddb/auto` + `tsx/cjs/api` | Probe process exit 0, but required rejection FAILS: A record returns after A→B switch, queue stays 1→1. D records actual output and impact. |
| Supplemental English-preference probe in the same fileless process | Required English selection FAILS: input `{language:'en'}` yields `{language:'ar',theme:'dark',senior_mode:false}` from `publicPreferences()`. G describes the production-shell evidence. |
| Supplemental extended-year domain probe, here-string piped to `node`, existing `tsx/cjs/api` | Probe process exit 0; normalization accepts `+010000-01-01T00:00:00.000Z`, but `summarizeDay` rejects the same meal with `invalid_input`, including when requesting a different day. FAIL for accepted-input/summary consistency (C). |

Build-only process overrides (no environment file edited):

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = 'phase5-verification-placeholder'
$env:SUPABASE_URL = 'http://127.0.0.1:9'
$env:SUPABASE_SERVICE_ROLE_KEY = 'phase5-verification-placeholder'
npm run build
```

Next reports that `.env.local` exists; process overrides win for Supabase configuration. No hosted Supabase connection or user-data request was made.

Supplemental probes used no files and no persistent browser storage. To reproduce the no-op issue in an isolated process: load `fake-indexeddb/auto`, register `tsx/cjs/api` with `tsconfig.json`, stub the browser Supabase factory to throw if called, set offline owner A, persist one valid food, wrap `db.nutrition_records.get` to switch to B after awaiting the original read, then call `persistNutritionDocument(A,'food',first.document,1)`. It returns instead of throwing. Close only the fake database; do not run this probe against real browser storage. The preference probe supplies a fake localStorage `getItem` returning English preferences and calls the actual `publicPreferences()`.

### Local production HTTP smoke

A fileless Node harness (`@' ... '@ | node`) used `child_process.spawn(process.execPath, ['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3105'], {env,...})`, with the same four loopback/placeholder overrides. It awaited server readiness, used `fetch` with `node:assert/strict`, and stopped its server in `finally`.

Fresh requests to `http://localhost:3105` actually passed all four checks:

1. `GET /nutrition`, redirect manual: 307 to `/login?next=%2Fnutrition`, private/no-store.
2. `POST /api/commands/nutrition`, JSON `{}`, Origin `http://localhost:3105`, no cookies: 401 `unauthenticated`, private/no-store.
3. Same POST with Origin `https://phase5-untrusted.invalid`: 403 `origin_not_allowed`.
4. `GET /offline?space=nutrition`: 200 generic shell, document `lang="ar" dir="rtl"`, no fixture meal content.

First attempt used `http://127.0.0.1:3105` as both URL and Origin: check 1 passed, then expected 401 actually returned **403**, aborting that attempt (exit 1). A second diagnostic confirmed `origin_not_allowed` for the IP-origin request while localhost returned 401. Next's installed `server/web/next-url.js:15` normalizes loopback IP URLs to localhost; the app compares Origin strictly to `request.url` in `src/app/api/ai/_lib/http.ts:57`. This is a local host-alias limitation, not an authenticated/hosted integration pass. Use localhost for this local smoke and verify deployment/proxy origin handling separately. No application code was changed to obtain the passing run.

The server was stopped; there was no authenticated HTTP test, visual test, or real network-disconnect test.

## G. UI inspection

Actual inspected components: `NutritionSpace`, `CatalogPicker`, `FoodEditor`, `RecipeEditor`, `MealEditor`, `GoalsEditor`, `NutritionFields`, `DashboardNutritionCard`, nutrition CSS, route/offline selection, AppProvider/display preferences, AccountMenu, middleware, and service worker.

| Requested check | Evidence and current status |
| --- | --- |
| Arabic RTL | Arabic strings and real SSR components pass tests; root markup is Arabic/RTL (`src/app/layout.tsx:36`), confirmed by local HTTP. Logical CSS properties and bdi/dir=auto are present. Actual rendered RTL geometry is NOT VERIFIED. |
| English LTR | FAIL, medium, production reachability. Components contain English strings and the SSR test replaces useApp with English; `applyDisplayPreferences` can set LTR in isolation. Actual `AppProvider.cleanProfile` forces `language:'ar'` (`:66`), `assertPatch` accepts only Arabic (`:103`), `publicPreferences` forces Arabic (`display-preferences.ts:18`), and bootstrap does likewise. AccountMenu exposes no language selector. English SSR is not proof that a user can reach an English nutrition screen. This is pre-existing app-shell behavior, not introduced by the Phase 5 commit. |
| Responsive layout | Source includes wrapping controls, adaptive fields, and summary grids at 900/560 px (`nutrition.css:40`). Browser viewport/layout/touch-target verification BLOCKED. |
| Empty/loading/error | PASS SSR/source scope: empty-day/no-catalog messages, opening/storage loading, local-storage failure, unknown totals, editor errors, remote-refresh warning, and dashboard storage failures are exercised or inspected. No visual claim. |
| Offline | Offline/queue status (`NutritionSpace.tsx:301`), durable save message (`:174`), and server-refresh warning (`:317`) are present. Six executed worker tests verify shell routing, no private-cache fallback, and API/Supabase bypass. Actual offline browser startup/restart is NOT VERIFIED. |
| Search | `CatalogPicker.tsx:37` normalizes names, Arabic diacritics, and category, limits visible results to 30, and exposes no-match/empty messages; main catalog search at `NutritionSpace.tsx:774` is a simpler name substring filter. Actual typing/selection/search interaction is NOT VERIFIED. |
| Food/recipe creation | Forms capture names, explicit basis/provenance/conversions and nullable facts; recipe form has ingredient snapshots, yield/count validation, derived preview, and explicit save. SSR checks form controls and empty-state disabled recipe save. Interactive save path is NOT VERIFIED in a browser. |
| Meal editing/history | Form preserves stable IDs and snapshots, recalculates quantity, supports entry removal and time/category/notes editing. History details at `NutritionSpace.tsx:676` display saved facts and historical source. SSR confirms historical values survive catalog changes. Browser editing/details interaction is NOT VERIFIED. |
| Summary/goals | Persisted summaries, missing subtotals, target-unset labels, user goals, and separated legacy totals have SSR/domain coverage. Browser interaction and accessibility with assistive technology are NOT VERIFIED. |

Browser setup actually attempted through the listed Chrome skill:

```javascript
const { setupBrowserRuntime } = await import("D:/.codex/plugins/cache/openai-bundled/chrome/26.1215.61830/scripts/browser-client.mjs");
const agent = await setupBrowserRuntime();
```

Actual blocker:

```text
Cannot find module 'D:\.codex\plugins\cache\openai-bundled\browser\26.1215.61830\scripts\browser-service.mjs'
imported from C:\Users\AH-75\AppData\Local\Temp\.tmpkdsLLx\trusted-worker.js
```

No browser session was established, no alternative runtime/dependency was installed, and no visual/browser-interaction verification is claimed. An authenticated safe test environment would also be required for complete interactive testing.

Manual browser checklist, **not executed**: use a dedicated test account in a safe local/staging environment; inspect `/nutrition` at 360/390, 768, and 1280 px; verify Arabic control order, text wrapping, focus, and numeric isolation; record English as unavailable until the app-shell language contract is resolved, then test English/LTR. Inspect empty/loading/storage-error/remote-error/offline states. Search Arabic/English names and no-match results, create a food with one blank and one zero metric, create a fractional-ingredient recipe, add/edit/remove meal entries, inspect saved historical details, change summary timezone across midnight, and set/clear optional goals. Confirm status/error announcements and keyboard/touch usability. Do not clear storage to manufacture a state; use disposable test fixtures and non-destructive network throttling/fault injection in the test environment.

## H. Manual real-device checklist

**Human interaction required; none of these steps was executed during this audit.** Use two dedicated accounts A/B and a safe test environment with reviewed schema/API already provisioned. Record browser/OS, viewport, app version, test IDs, instants/timezones, and observed queue state. Preserve existing device storage and recovery copies.

1. Online as A, open `/nutrition` and allow initial offline-shell preparation. Create a clearly named test food using a real package label/reference, an explicit basis, a fractional quantity if appropriate, and one intentionally unknown metric. Record its ID and entered facts.
2. Log a meal using that food. Check scaled facts against label × quantity/basis, null versus zero, timezone, daily total, and eventual sync status. Create a small recipe too; verify full yield and half-serving arithmetic and incomplete ingredient facts.
3. Disconnect all network paths (airplane mode; disable Wi-Fi). Confirm the page reports offline. Do not sign out, clear site data, reinstall, or reset storage.
4. Add another meal entry offline, then edit its fractional quantity and remove a separate disposable entry. Record IDs/counts and expected totals; confirm saved-on-device status.
5. Fully close the tab/app or installed PWA and terminate it through the device's normal UI. Reopen while still offline through the prepared route/shell.
6. Confirm the offline meal, edits, IDs, historical sources, unknown metrics, and daily total remain visible once local auth/storage initializes. Reopening should not create an extra meal/entry.
7. Reconnect; wait for verified Auth and shared outbox processing. If a session expired, renew it normally without deleting the local draft.
8. Confirm the queue drains without duplicate entities or entries. Reopen and refresh; use a second safe session to confirm the same IDs and accepted revision. Exercise a lost-response/retry only through controlled staging network fault injection.
9. Edit the catalog food's facts/name/source and update the recipe separately. Reopen the original meal details: its saved snapshot/facts must remain unchanged. New selections should capture the updated version.
10. Switch to B. Confirm A's catalog, meals, goals, summaries, and recovery exports are unavailable. Create B-only data, then switch back to A and verify correct isolation. Repeat an account switch while work is pending without clearing either owner's storage.
11. In a safe test environment, open the same saved aggregate in two devices/sessions. Keep A's second editor offline at revision R; commit an edit from the first session; reconnect/send the stale edit. Expect conflict, preserved draft/dependents, and no silent overwrite. Export recovery, then explicitly accept the server version; confirm recovery remains available and a subsequent fresh edit syncs. Do not induce this against production records.
12. Verify Arabic RTL on the device in portrait/landscape, including long names, details, errors and numeric units. English selection is currently unavailable through the app shell: record this failure; after a separately authorized fix/requirement decision, repeat the whole flow in English LTR and confirm direction, wrapping, and labels.

## I. Hosted integration readiness

**Hosted integration is NOT VERIFIED. No hosted connection, migration, deployment, or data mutation occurred.** This is a future controlled-test checklist, not authorization to execute it.

- [ ] Use an explicitly authorized isolated Supabase test project/environment, two dedicated accounts, disposable nutrition entities, and reviewed backup/recovery procedures. No production-user fixtures.
- [ ] Inspect the target's actual migration history before changes. Required order: `0001_init_security_and_schema.sql` → `0002_rag_and_exercises.sql` → `0003_app_preferences.sql` → `0004_exercise_media_catalog.sql` → `0005_offline_sync.sql` → `0006_exercise_rep_units.sql` → `0007_coach_chat_history.sql` → `0008_phase2a_command_protocol.sql` → `0009_phase4_workout_execution.sql` → `0010_phase4_1_workout_hardening.sql` → `0011_phase5_nutrition.sql`. Reconcile existing applied versions; do not blindly rerun or edit applied migrations.
- [ ] Validate required extensions/auth schema/roles from the chain, actual object owners/default ACLs, SELECT grants/RLS on both nutrition tables, table-write revocations including service_role, SECURITY DEFINER/empty search_path/UTC, and service-role-only EXECUTE on `commit_nutrition_operation(uuid,jsonb,jsonb,jsonb)`.
- [ ] Preserve existing profile `apply_profile_command`, tracker `apply_daily_tracker_mutation`, and hardened workout `commit_workout_session_operation` contracts. The old workout replacement RPC must remain revoked/fail-closed after 0010.
- [ ] Configure matching `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, server-only `SUPABASE_SERVICE_ROLE_KEY`, and optional server `SUPABASE_URL` fallback. Verify no service key enters a public bundle/outbox. Use approved Auth redirect/cookie/origin configuration and the actual proxy/deployment URL; localhost smoke does not prove proxy origin behavior.
- [ ] Coordinate reviewed migration/API/client availability; refresh the PostgREST schema cache as required. Confirm actual JSONB/revision/timestamp serialization, owner-filtered pagination, RPC resolution, and API error/no-store behavior through real authenticated HTTP.
- [ ] As A/B, verify foreign aggregate and receipt SELECT denial, known-ID isolation, direct table-write denial, browser RPC denial, and safe server-only commit permissions using actual hosted roles.
- [ ] Exercise exact replay, changed-payload same-ID rejection, concurrent creates/edits, stale revisions, rollback, lost responses, restart/retry, snapshot stability, conflict export/acceptance, and account switches through the real transport; then complete H on an installed PWA/mobile browser.
- [ ] Check representative owner/ID pagination query plans and latency, data volumes, request-size/timeout limits, Auth expiration, network interruption, and mobile storage constraints. Local harnesses do not establish these properties.
- [ ] Define recovery before testing: retain additive tables/records and immutable receipt history, keep losing drafts/export files, and preserve pending commands. Roll back application availability or disable incompatible sync if necessary; do not drop nutrition data, reset Dexie, rewrite receipts, or restore direct browser writes. Permanent failures without remote state need an explicit repair procedure.
- [ ] Resolve the English app-shell requirement and the no-op account-fence finding, record browser/device evidence, and re-evaluate this gate. Remote CI execution was not checked in this audit and is separate from local suite success.

## J. Findings and blockers

Severity reflects the observed impact; PASS rows identify the importance of the verified property. NOT VERIFIED does not imply a confirmed defect.

| ID | Classification | Severity | Evidence / required next step |
| --- | --- | --- | --- |
| P1 | PASS | High correctness/security importance | 337/337 non-DB cases; native nutrition 20, workout 26, profile 24; migration 19; offline SQL 2 groups; typecheck/build all passed. Actual RLS, receipt atomicity, and independent-session lock races executed (C–F). |
| F1 | FAIL | Medium functional | English/LTR cannot be selected in actual AppProvider: `cleanProfile:66`, `assertPatch:103`, forced Arabic device preferences/bootstrap, no selector. Supplemental English preference probe returns Arabic. Existing mocked-English SSR does not close the requirement (G). Resolve in a separate authorized change or explicitly revise scope. |
| F2 | FAIL | Low | Unchanged-save early return bypasses final owner/generation fence (`service.ts:39`, `:56`); reproducible isolated A→B interleaving returns A document; no write/ack and no demonstrated UI disclosure (D/F). Add final fence and meaningful race coverage in a separate change. |
| F3 | FAIL | Low functional edge | Nutrition document normalization accepts an extended-year meal instant that summary grouping rejects (`contracts.ts:23`; shared `time.ts:9`; `engine.ts:179`). Actual probe shows one such owned input prevents even a different day's summary. Ordinary form inputs avoid this case; align timestamp contracts in a separate change (C/F). |
| B1 | BLOCKED | High verification importance | Browser runtime setup fails on the missing `browser-service.mjs` path quoted in G. Responsive rendering, real event handlers, accessibility, and actual browser offline flow were not run. Restore runtime and execute G/H. |
| N1 | NOT VERIFIED | High verification importance | Hosted Auth/PostgREST/roles/default ACLs/schema cache, authenticated transport, mobile/PWA restart and storage behavior, and live account switches remain unproven. I defines the controlled readiness work. |
| U1 | FOLLOW-UP | Medium operational | Permanent-failure/no-remote-state aggregates are edit-blocked and export-only; export does not repair/rebase them (`service.ts:35`, `:154`; UI `:361`). Document/implement an authorized support/recovery path. |
| U2 | FOLLOW-UP | Low performance | Owner/ID pull ordering lacks a directly matching composite index (`service.ts:122`; `0011:21`). Validate query plans/scale before choosing an additive index change. |
| U3 | FOLLOW-UP | Low local integration | First HTTP smoke expected 401 but got 403 for a 127.0.0.1 Origin; localhost four-check run passed. Next normalizes loopback URL host and Origin comparison is strict (F). Use localhost locally and test actual deployed proxy/origin handling. |
| N2 | NOT VERIFIED | Medium scale/operations | Large-history in-memory UI work, cross-aggregate coherence, remote CI execution, storage eviction, and long-lived recovery/receipt growth lack validation. Pull's per-aggregate/event-driven behavior is intentional; no realtime/coherent-ledger claim is made. |

No confirmed critical defect was found in the tested nutrition calculations, historical snapshots, server ownership, RLS, CAS/idempotency, or transactional persistence. This does not erase F1–F3 or establish the unexecuted external criteria.

## K. Phase 5 verdict

**NOT VERIFIED: important correctness or security requirements remain unproven.**

The current implementation has substantial passing local domain, offline-harness, and real PostgreSQL evidence. It cannot yet satisfy this complete verification gate: actual authenticated browser/device/PWA/account-switch behavior and hosted integration remain unproven, the browser runtime is blocked, and English/LTR is unreachable through the current app shell. The no-op account-fence and extended-year summary defects are confirmed but low impact; no critical defect was established. The requested local suites have been executed within the stated boundaries; keep the overall Phase 5 gate open before treating it as fully verified for Phase 6.

Final Git state: branch/HEAD unchanged. `git diff --exit-code` shows no tracked-file changes; `git diff --check` passes. The only untracked/new file is `docs/architecture/PHASE_5_VERIFICATION.md`. No source, tests, migrations, dependency manifests/lockfile, environment files, or production data were changed; no commit, push, deployment, hosted migration, or persistent user-storage reset was performed. Build/typecheck produced only ignored tooling output. Local test servers/processes were stopped.
