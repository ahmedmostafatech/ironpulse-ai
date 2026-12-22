# Phase 5 nutrition architecture audit

Audit baseline: `main`, `d0e8268b6c15de5131366da1b86330a18741242c`. The working tree was clean before this audit. This document records repository inspection before implementation; delivery and verification are recorded separately in PHASE_5_NUTRITION.md.

## Existing application and reusable infrastructure

Next.js 15 App Router uses client feature components behind RouteShell/AppProvider, owner-keyed local state, shared AppShell/AccountMenu, Arabic/English translation helpers, semantic dark/light tokens and logical CSS properties. Dashboard and workout routes have an anonymous offline shell; service worker excludes APIs, Supabase, authenticated responses and private markup. Extend this shell for nutrition rather than caching private pages.

`src/core/contracts` provides strict identifiers, calendar dates, revisions, result types, units and nullable provenance-aware profile fields. `domains/goals-constraints` defines explicit goals/constraints without a nutrition target contract. Profile normalization deliberately avoids making health/eligibility decisions. Training eligibility and workout prescription/execution are separate deterministic domains. Nutrition should likewise be a pure domain, with application, persistence and UI adapters.

Existing nutrition functionality is limited: `daily_trackers` stores manually assigned calories/protein alongside water/creatine; `saveNutrition` synchronizes those assignments via the shared queue. Plan generation produces labeled calorie/protein estimates in plan JSON. Dashboard displays those estimates and manual totals. There are no food catalog, ingredient, recipe, meal, snapshot or food-unit contracts, nutrition pages, food datasets or food images. Preserve legacy tracker rows and plan JSON; do not reinterpret estimates as explicit user goals or add manual totals to meal-derived totals.

## Database audit

All migrations 0001–0010 were inspected. 0001 defines owner-scoped profiles, plans, workout logs, daily trackers/logs, public exercise reads and private RAG storage. 0002 adds curated research/exercise search; 0003 preferences; 0004 media; 0005 offline mutation receipts and tracker RPC; 0006 exercise units; 0007 coach messages. 0008 adds profile command receipts/revisions. 0009 adds workout sessions/operations; 0010 hardens authoritative commands and history.

Reuse authenticated API verification, owner-filtered reads, service-role-only SECURITY DEFINER RPC with empty search_path, payload-sensitive operation receipts, transaction locks, revision checks and owner-only SELECT RLS. Workout commands cannot accept nutrition payloads. Add a separate nutrition command boundary and additive migration 0011; never edit applied migrations, copy workout state-replacement protocols, or permit browser direct writes.

The repository has native isolated embedded-PostgreSQL 17.9 security/concurrency/restart tests, PGlite full-migration regressions, fake IndexedDB and mocked route/repository tests, and a workout PostgreSQL CI workflow. These support real database validation without hosted credentials.

## Offline audit

Dexie `IronPulseAI` is version 8. Existing profiles, readiness, plans, logs, tracker records, coach history, exercise catalog, workout sessions/operations and migrations must survive upgrades. One `sync_queue` already serves profile/workout/tracker work. Its worker provides owner/session-generation fencing, an IndexedDB flush lease, expiring per-row claims, per-record ordering, immutable IDs, retry scheduling, durable receipts and conflict/permanent-failure blocking. Extend this queue with a nutrition command kind. Add one version-9 aggregate store; do not create another queue, scheduler or authentication state.

Optimistic nutrition writes and immutable queued commands must commit together. Receipt acknowledgment must check the active owner, generation, lease, claim, operation identity, entity and revision, preserving later optimistic edits. Pull import must avoid overwriting pending/conflicted work or another account's records. Conflicts retain local document, queue payload and canonical remote document for recovery.

## AI, research and assets

Gemini generation/embedding, evidence retrieval and coach context exist, with server-only credentials and validated outputs. Research chunks concern training/nutrition advice, not authoritative food composition; they are not a food database. Exercise assets/provenance are unrelated to food facts. No AI expansion or estimated nutrition ingestion is needed for this phase. All calculations remain outside the LLM.

## Food source assessment

No suitable licensed bundled composition dataset exists in this repository. Egyptian/Arabic prepared dishes cannot be assumed equivalent to international recipe names. Candidate references are [USDA FoodData Central](https://fdc.nal.usda.gov/api-guide), [Open Food Facts terms](https://world.openfoodfacts.org/terms-of-use), and [FAO/INFOODS Africa tables](https://www.fao.org/infoods/infoods/tables-and-databases/africa/en/).

The Open Food Facts terms were read during this audit: database ODbL, individual contents Database Contents License, images CC BY-SA, with attribution and share-alike obligations. It is a collaborative packaged-product source; no Egyptian coverage/completeness guarantee was established. USDA and FAO pages were unavailable during the audit, so their current access terms and any Egyptian dataset redistribution rights were not verified. No data was scraped/imported and no API dependency was introduced. Recommendation: ship owner-created foods with explicit user provenance and nullable facts first. Evaluate provider licensing, API limits, attribution, Egyptian ingredient/dish coverage and maintainability before a separate opt-in integration. Empty catalog is intentional, never filled with fabricated seed nutrition.

## Proposed model and calculation rules

Use independently revisioned food, recipe, meal and nutrition-goal aggregates in a single owner-scoped nutrition_records table/store. A strict versioned `nutrition.put` command identifies entity kind/ID, owner, stable operation ID and expected revision (null creates revision 1). Full small aggregate replacement with compare-and-swap is the smallest reliable mutation model: add/edit/remove entries and metadata are meal aggregate updates. Separate revisions avoid conflicting a recipe edit with an unrelated meal.

Foods record names/localization/category, optional description/image reference, source/provenance/quality, explicit quantity basis and nullable kcal/protein/carbohydrate/fat/fiber facts. Units distinguish mass, volume and counts. Food-specific serving/density conversions must be explicit; no universal ml=g rule. Bounded decimal inputs and fixed-point/rational arithmetic prevent accumulation drift and invalid/overflow results. Unknown inputs stay unknown per metric, with explicit completeness and known subtotals.

Recipes/composite meals contain ingredient snapshots and quantities plus explicit yield/optional servings; totals derive from ingredients, not independently editable authoritative totals. Meals contain category/custom label, timestamp, timezone, multiple stable entry IDs, quantities and immutable source-fact snapshots. Food/recipe edits affect future selections only. Summaries derive from persisted meal entries in an explicitly selected IANA timezone; legacy totals are displayed separately. Nutrition goals extend the goals-constraints contract as user-provided nullable targets, never copied from generated plan suggestions and never assigned defaults.

## Compatibility risks and migration strategy

- Preserve migrations 0001–0010 and all existing tables/data; add 0011 with aggregate/receipt tables, owner indexes, RLS and restricted RPC only.
- Upgrade Dexie additively to version 9, retaining queue rows and all version-8 records; stable UUIDs remain unchanged.
- Browser releases need the reviewed API and 0011 available before remote nutrition synchronization can succeed; local work must remain durable while unavailable.
- Whole-aggregate CAS deliberately surfaces concurrent edits; never silently rebase or overwrite another device. Preserve recoverable local snapshots.
- Keep legacy manual totals and generated suggestions readable and separate; new authoritative daily summary derives only from meal snapshots.
- No external nutrition licensing, account reset, hosted migration, ingestion, production deployment or unrelated profile/coach redesign is authorized by this implementation.

## Implementation sequence

1. Record this audit, align shared command/document contracts and calculation invariants.
2. Implement/test pure nutrition domain and explicit goals contract.
3. Add authoritative command service, restricted transactional RPC/migration, route/repository and real PostgreSQL tests.
4. Extend Dexie/shared outbox, optimistic transactions, acknowledgment, pull synchronization and recovery tests.
5. Build bilingual mobile nutrition overview/history, catalog/custom foods, recipe builder, logging/editor and explicit goal form; connect dashboard and offline shell.
6. Document final contracts/limitations, run all requested quality gates, inspect diff/secrets, then commit/push main only when implementation and verification support the delivery claim. No hosted migrations or production deployment.
