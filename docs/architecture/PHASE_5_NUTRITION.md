# Phase 5 — nutrition and food logging

Implementation status: implemented and verified locally. Hosted migration, production release, live-browser interaction and real-device/PWA verification remain pending. See [the prerequisite audit](PHASE_5_AUDIT.md). No hosted Supabase migration, external food import, paid service or production deployment was performed.

## Architecture and boundaries

The pure `src/domains/nutrition` domain owns strict versioned contracts, quantities, deterministic calculations, snapshots, meal transitions and daily summaries. It has no React, database, network or LLM dependency. `domains/goals-constraints` gains an additive nullable nutrition-target contract with explicit `user_reported` provenance; existing profile normalization and training constraints are preserved.

`application/nutrition/service.ts` owns local atomic saves, revision checks, owner fencing, remote import and conflict recovery. `application/nutrition/command-service.ts` validates authenticated commands and computes canonical state on the server. `infrastructure/supabase/nutrition-command-repository.ts` provides explicitly owner-filtered reads and the restricted commit RPC. React components use these services; calculations are never delegated to Gemini.

The existing Dexie database, `sync_queue`, worker, lease, retry scheduler, verified auth generation and receipt acknowledgment are reused. There is no nutrition-specific queue or competing worker. The API follows the existing profile/workout command boundary; workout command contracts remain separate.

## Documents and data model

Every document carries `schemaVersion: 1`, stable UUID `id`, `ownerUserId`, immutable `createdAt` and non-decreasing `updatedAt`, both canonical UTC instants. Aggregate metadata holds revision separately from the domain document.

| Kind | Domain data |
| --- | --- |
| `food` | English/general name, optional Arabic name, category, optional description/image reference, explicit nutrition basis/facts, conversions/density, source reference and quality metadata. |
| `recipe` | Food metadata plus `composition: recipe \| composite`, ingredient IDs/quantities/snapshots, explicit whole yield, optional serving count. Whole-yield nutrition is derived. |
| `meal` | Meal instant, IANA recording timezone, built-in or custom category, optional notes, stable entry IDs, quantities and historical source snapshots. Entry nutrition is derived. |
| `goals` | Nullable calories/protein/carbohydrate/fat/fiber targets and user-reported provenance. The stable goals ID equals the owner UUID, enforcing one goals aggregate per owner. |

Foods, recipes and meals have independent aggregate revisions. A meal aggregate update implements add/edit/remove entry and metadata changes. Empty meals are valid and contribute no intake. A composite is a reusable recipe-like collection of ingredients, distinct from a timestamped meal log. Catalog/ingredient definitions and logged entries are distinct; meal entries retain no live references requiring a catalog join.

There is no independent daily-total table. Existing `daily_trackers` manual calorie/protein values are retained for compatibility and shown as legacy reference values, separate from food-derived summaries. The dashboard now uses logged foods and explicit user goals. Existing plan JSON estimates remain readable in the plan editor and are never adopted as nutrition goals.

## Facts, units and deterministic calculations

Facts are `{ calories, proteinG, carbohydrateG, fatG, fiberG }`, each `number | null`. Calories use kcal; other facts use grams. Zero is an explicit value. Null remains unknown in persistence, calculations, UI and goals.

Every fact set has one explicit `{ value, unit }` measurement basis. Units are `g`, `kg`, `ml`, `l`, `piece`, `serving` or `custom:name`. Kilograms/grams and liters/milliliters convert within their dimensions. Different count units require a food-specific conversion. A food expressed per piece can scale pieces even if piece mass is unknown. Cross-dimension conversion requires the snapshot's explicit grams-per-milliliter density; no universal ml-to-gram assumption exists.

Food serving conversions specify how one named unit relates to an explicit gram or milliliter quantity. Recipes may additionally define serving count relative to their whole yield; scaling uses the exact yield/count ratio without rounding a serving weight first. Conflicting serving definitions fail validation.

Inputs are finite, nonnegative facts and strictly positive quantities, bounded through one billion with at most three decimal places. These are representation limits, not dietary recommendations. Internally decimal rational arithmetic uses `BigInt`; each ingredient or meal entry rounds once, half up, to 0.001. Aggregation sums exact milli-units. Unsupported conversions, invalid quantities, division by zero and overflow fail instead of clamping or silently coercing values.

Recipe normalization recomputes nutrition from ingredient snapshots for the full yield. Meal normalization recomputes entry nutrition. Submitted computed totals are not authoritative. Any missing required ingredient value leaves the affected recipe metric null. Aggregations expose complete nullable totals, separate known subtotals, per-metric missing-entry counts and a completeness flag. An empty day has zero entries and known zero recorded intake; this does not assert what the user actually ate.

## Historical snapshots and timezone semantics

Snapshots copy source ID/kind/owner, source version timestamp (`capturedAt`), localized name, source/provenance/quality, explicit basis/facts, serving count/conversions and density. Later food/recipe changes cannot alter those values. Recipe snapshots retain derived historical facts and provenance rather than a second editable recipe. Logs remain readable without the catalog entry. Changing a meal entry quantity uses its original snapshot; changing an existing entry's snapshot is rejected. Explicit food replacement uses a new entry ID. Removing entries is a revisioned edit, not deletion of receipt history.

Each meal stores its UTC instant and IANA recording timezone. The overview groups all instants by the explicitly displayed viewer timezone; initial selection uses the device timezone. Changing that selection changes day grouping, never stored instants or snapshots. Dashboard uses its existing Cairo calendar-day convention and labels it. Legacy manual totals remain Cairo-date records.

The meal form converts the entered wall clock using the chosen IANA timezone, independent of the browser's timezone. New DST gaps/folds are rejected, requiring another unambiguous time or explicit UTC selection. Editing quantities or metadata preserves the exact existing instant when its displayed clock/timezone is unchanged, including sub-minute precision and previously recorded DST folds. Civil date validation rejects rollover dates. Automated tests cover Cairo boundaries, half-hour/quarter-hour offsets, daylight-saving transitions and invalid dates.

## Local persistence and synchronization

Dexie version **9** adds `nutrition_records` with owner/type, owner/updated time and sync-state indexes. Versions 1–8 and their data/queue records are preserved. A local record contains canonical-shaped aggregate metadata, optimistic revision, `remote_revision`, sync state and optional conflict state.

`persistNutritionDocument(owner, kind, document, expectedLocalRevision)` requires the revision captured by the editor (`null` for creation). In one Dexie transaction it verifies owner/auth generation and local revision, rejects unresolved conflicts and oversized UTF-8 commands, normalizes domain state, then writes the optimistic document and immutable shared-queue command. A stale editor on another tab fails without replacing newer local work. The save survives restart before any request is made.

The worker sends commands FIFO per aggregate, while unrelated aggregates/profile/workout work can progress. Operations retain their IDs, expected revisions, document payload and timestamps across retries. Network failures, timeouts, authentication renewal and retryable server failures use existing retry/claim/lease behavior. Known invalid input, snapshot/conversion violations and idempotency-key reuse become permanent failures; stale revisions become conflicts. Neither is silently retried as a new command.

Acknowledgment checks response protocol, full operation payload, owner/entity IDs, deterministic receipt ID, before/after revisions and normalized canonical document. Its IndexedDB transaction rechecks current account generation, flush lease, unexpired exact row claim, queue payload and table/operation identity. An expired/replaced claim or switched account cannot acknowledge. Later optimistic edits remain intact while `remote_revision` advances; the last accepted operation marks the record synced.

The nutrition page refreshes on mount, focus, reconnect, visible-document events, sync notifications and a one-minute interval. Owner-filtered RLS reads use UUID keyset pages of 200; PostgREST timestamp spellings are normalized before validation. Each record is independently revision-fenced. Pull import refuses another owner, malformed facts, older revisions, same-revision mismatches, pending work and unresolved conflicts. This is event-driven pull, not realtime cross-device push or a transactionally anchored multi-aggregate snapshot.

Conflicts retain optimistic local data, the failed command, blocked dependent commands and canonical remote state. The UI offers a JSON recovery download and a separate explicit confirmation to accept the saved server version. Acceptance cancels dependent unsent work, retains original payloads/losing document in durable recovery metadata and permits later edits against the remote revision. Automatic merges are intentionally absent. Permanent failures with no canonical remote version can be exported; an in-app repair/import/rebase workflow remains future work.

## Server-authoritative protocol and API

`POST /api/commands/nutrition` accepts JSON up to **512 KiB**, verifies request origin and the server-authenticated Supabase user before constructing the privileged repository. The same UTF-8 bound is checked locally before saving so an oversized aggregate is not left permanently unsendable.

```ts
{
  schemaVersion: 1,
  type: "nutrition.put",
  operationId: UUID,
  ownerUserId: UUID,
  entityId: UUID,
  entityType: "food" | "recipe" | "meal" | "goals",
  expectedRevision: number | null,
  createdAt: CanonicalUTCInstant,
  payload: { document: NutritionDocument }
}
```

The operation timestamp must match document `updatedAt`; envelope/document owner, ID and kind must agree. Null expected revision creates revision 1; updates require the current positive revision. The application checks strict schemas/ownership, looks up exact previous receipts, reads canonical state, applies deterministic domain rules and asks SQL to commit the computed state. It never accepts a browser materialized total as authority. The SQL lock/revision check closes races after the application read.

Success is `{ ok:true, protocolVersion:1, operation, state, receipt }`; receipt carries operation/owner/entity identity, `revisionBefore`, `resultingRevision`, `processedAt` and `receiptId === operationId`. Conflicts return `{ ok:false, protocolVersion:1, error:{code:"conflict"}, currentRevision, state }` with only owned canonical state. Domain rejections use stable error codes. API status is 400 malformed input, 401 authentication, 403 unauthorized/origin, 404 inaccessible entity, 409 conflict/key reuse, 422 domain violation and 503 unconfirmed persistence. All API responses use the existing private/no-store response helper. Errors do not expose credentials or private database messages.

## Migration, concurrency and RLS

Additive migration: **`supabase/migrations/0011_phase5_nutrition.sql`**. No earlier migration was edited.

| Object | Purpose |
| --- | --- |
| `nutrition_records` | UUID primary key, owner FK to auth.users, kind, bounded revision, document JSON, timestamps and document/aggregate identity constraints. |
| `nutrition_operations` | Immutable command JSON, owner/entity IDs, expected/accepted revisions, applied/conflict/rejected outcome, original result and server processing time. Rejected creates have receipts without requiring a record FK. |
| `nutrition_records_owner_type_updated_idx` | Owner/type/updated ordering. |
| `nutrition_records_owner_goals_idx` | One goals record per owner, partial unique index. |
| `nutrition_operations_owner_entity_idx` | Owner/entity receipt history. |
| `nutrition_operations_accepted_revision_idx` | One accepted operation per entity/revision, partial unique index. |
| `nutrition records owner read` / `nutrition operations owner read` | Authenticated owner-only SELECT policies with RLS enabled. |
| `commit_nutrition_operation(uuid,jsonb,jsonb,jsonb)` | SECURITY DEFINER transaction with empty search_path and fixed UTC, executable only by service_role. |

Browser roles have SELECT only, subject to RLS. Direct writes are revoked from browser roles and service_role; the server commits via the narrowly granted RPC. Privileged repository reads still filter owner explicitly. The RPC checks ownership again and returns no foreign state. No service credential is stored in the browser/outbox.

Transactions lock operation identity first (advisory namespace 5101), entity identity second (5102), then the aggregate row. This serializes identical deliveries and concurrent creates before rows exist. Exact JSON command replay returns the immutable original result, even after later updates; changed payload/owner/entity/revision/time with the same ID returns key reuse. Locked compare-and-swap rejects stale work. State and durable applied/conflict/rejection receipt commit atomically; exceptions roll back the whole operation. Receipt history is retained, with no new pruning job. Native database tests observe actual blocking barriers on independent connections.

Apply 0011 only after 0001–0010 in a separately reviewed release. An unavailable hosted schema/API leaves local nutrition work queued; this implementation does not run migrations automatically. Recovery must preserve the additive data, receipt history and restricted write boundary. Code rollback must not drop nutrition data or restore a direct browser write path.

## UI and AI boundaries

`/nutrition` provides a bilingual mobile layout, day/history selection, explicit viewer timezone, nutrient totals/unknown counts, optional user targets, meal metadata and entries, quantity editing/removal, source details and recovery controls. My Foods and Recipes includes search, fact/basis details, custom foods, named serving/density conversions, recipe/composite ingredients, yield, serving count and derived previews. Every save is an explicit user action connected to local persistence. English/Arabic text, RTL-compatible logical properties, theme tokens, semantic labels/fieldsets, status/alert messages, loading, empty, error and offline states follow the existing design system.

AccountMenu and dashboard link to nutrition. The service worker routes offline `/nutrition` navigation to anonymous `/offline?space=nutrition`; only the generic offline shell/static assets are cached. Private nutrition markup, Supabase responses and API requests are excluded. First preparation requires an online visit and available browser storage, as before.

There is no new Gemini/coach action, food parsing or estimated fact generation. No nutrition facts are fabricated, imported from research prose or inferred from names. Source/quality labels describe supplied provenance, not laboratory verification. No calorie/macronutrient defaults, weight-loss assumption or medical prescription is introduced. Optional image references exist in the contract; upload/provider image licensing remains future work.

## Testing and actual verification

All results below are local. Native PostgreSQL uses isolated temporary directories and loopback ports, without loading `.env`, production DSNs or hosted credentials. PGlite validates migration compatibility but is not evidence of multi-connection concurrency. Fake IndexedDB/controlled HTTP test local persistence and delivery; React SSR tests verify actual rendered components with mocked app/session and live-query boundaries.

| Command/check | Actual result |
| --- | --- |
| `node --import tsx --test src/domains/nutrition/nutrition.test.ts` | 15 passed, 0 failed. |
| `node --test src/lib/offline/nutrition-outbox.test.cjs` | 23 passed, 0 failed. |
| `node --test src/lib/offline/nutrition-shell.test.cjs` | 6 passed, 0 failed. |
| `node --test src/components/nutrition/nutrition-ui.test.cjs` | 11 passed, 0 failed. |
| `node --import tsx --test src/application/nutrition/time-input.test.ts` | 4 passed, 0 failed. |
| `node --import tsx --test src/application/nutrition/command-service.test.ts` | 7 passed, 0 failed. |
| `node --test src/app/api/commands/nutrition/route.test.cjs` | 6 passed, 0 failed. |
| All non-database tests under src/scripts, command below | **337 passed, 0 failed, 0 skipped across 32 files**. Some existing CJS harnesses report one Node test per script. |
| `npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/nutrition.test.cjs` | 20 integration groups passed; 5 independent-connection lock races, RLS, ownership, rollback, idempotency, snapshots, recipes/goals and restart. |
| `npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/workout-hardening.test.cjs` | Existing Phase 4.1: 26 groups passed, including 12 concurrency scenarios. |
| `npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs --native` | Existing profile: 24 groups passed, including 5 contention groups and restart. |
| `npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs` | 19 groups passed; actual migrations 0001–0011 install together. |
| `npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node src/lib/supabase/offline-sync-setup.test.cjs` | Existing offline SQL: 2 integration groups passed. |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed, including type validation and all route compilation. Webpack emitted non-failing cache serialization advisories. |
| Local `npm run start -- --port 3105` with Node HTTP assertions | 4 passed: `/nutrition` requires sign-in/private no-store, logged-out API returns 401/private no-store, cross-origin POST returns 403, anonymous `/offline?space=nutrition` returns the generic shell. No authenticated browser/device behavior is inferred. |
| Standalone lint | No lint script or ESLint configuration is configured. |
| `git diff --check` | Passed. |

The complete diff and changed-file inventory were reviewed. Credential-pattern scanning found no credential-shaped values in changed files. Package manifests/lockfile, environment files and migrations 0001–0010 are unchanged. Final typecheck and production build were rerun after review fixes. The local production server used only local HTTP smoke requests and was stopped after verification.

Full non-database discovery command (PowerShell):

```powershell
$phase5TestFiles = @(rg --files src scripts | Where-Object {
  $_ -match '[.]test[.](ts|cjs)$' -and
  $_.Replace([char]92, [char]47) -notmatch '^src/lib/supabase/(nutrition|workout-hardening|phase2a-command|offline-sync-setup)[.]test[.]cjs$'
})
if ($phase5TestFiles.Count -ne 32) { throw 'Unexpected test discovery count' }
node --test --import tsx --test-concurrency=4 @phase5TestFiles
```

Tests cover unit/dimension separation, explicit density and named servings, fractional precision, incomplete facts/recipes, invalid/overflow inputs, immutable historical facts, meal mutations/custom categories, timezone boundaries, stale editors, atomic rollback, restart recovery, duplicate/lost delivery, FIFO/retries, concurrent conflicts, owner switches, claim/lease expiry/replacement, payload-sensitive acknowledgment, oversized UTF-8 payloads, owner-filtered pagination and preserving v8 data on upgrade. Existing Phase 1–4.1 regressions are retained. CI extends the existing PostgreSQL workflow with nutrition concurrency/security and the complete migration chain; its first remote execution is separate from these local results.

No pre-existing failing test was observed. During implementation a missing closing JSX tag and tuple spread typing were fixed before successful typecheck/build. An initial direct invocation of the optional SQL harness lacked transient PGlite packages; the exact npm-exec command above passed. One full-test invocation had an incorrectly escaped Windows exclusion pattern and accidentally discovered optional database harnesses without their packages; the corrected, count-guarded command above passed all 337 checks. Browser visual/interaction verification could not start because the installed Chrome plugin runtime references missing `browser/scripts/browser-service.mjs`; no live-browser result is claimed.

## Remaining limitations and future work

- Catalog starts empty and private: owner-entered facts only. No licensed Egyptian dish dataset, public catalog/provider search, barcode scanner, nutrition photo inference or external API dependency is included. Audit licensing/attribution, API access and Egyptian coverage before provider integration.
- Browser/device interaction, actual Supabase/PostgREST transport, hosted RLS/application behavior, interrupted installed-PWA use, accessibility with assistive technology and remote CI execution remain unverified. SSR, fake IndexedDB and native PostgreSQL results do not establish those outcomes.
- Pull refresh is page-driven and per aggregate, not realtime or a coherent whole-ledger snapshot. Other devices' edits appear on a subsequent refresh. Large local histories/catalogs are currently queried in memory for daily summaries.
- Whole-aggregate revision conflicts need explicit recovery; there is no automatic merge, in-app recovery-file importer or permanent-failure repair wizard. Recovery JSON is readable/exportable, and original commands remain durable.
- Aggregate/API bounds are 512 KiB, 200 meal entries, 100 recipe ingredients and 50 serving conversions. Split larger meals/recipes explicitly. No destructive record deletion, retention compaction or public catalog moderation is included.
- Existing plan generation continues to present labeled estimates under its prior behavior. Those suggestions never populate this phase's user goals or logged facts.

Release is intentionally pending: **hosted Supabase migrations and production application deployment were not performed**. Git commit/push delivery is reported separately; pushing source does not apply the migration through these tools.
