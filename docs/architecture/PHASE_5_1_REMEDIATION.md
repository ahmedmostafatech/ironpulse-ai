# Phase 5.1 — Verification findings remediation

Date: 2026-12-22. Scope: correct confirmed findings F1, F2, and F3 from [the original verification report](PHASE_5_VERIFICATION.md). This is corrective work for Phase 5, not Phase 6.

## A. Baseline and audit preservation

- Branch: `main`.
- Initial HEAD: `9652aed78288f985819b3c5fde3eca7387f1697e`.
- Initial working tree: implementation unchanged; only `docs/architecture/PHASE_5_VERIFICATION.md` was untracked, exactly as expected.
- Read the original verification report, Phase 5 implementation report, Phase 4.1 synchronization/account-fencing contracts, and actual profile/display/auth/layout implementation before changing code.
- Preserved the original report byte-for-byte and included it in this corrective commit. Its SHA-256 remains `E71A2D6253D134C8EDEA80C5012967CB00333491A657102E85AD40F1ADF810DA`. Its historical findings and verdict have not been replaced by remediation claims.

No migration is needed. Existing JSON profile preferences, the `preferred_language` column, owner-keyed Dexie profiles, and existing synchronization support these changes.

## B. F1 — Reachable English and LTR

Root cause: the product already had `ar | en` contracts, translated nutrition components, and document-direction support, but profile cleanup, patch validation, public preferences, and the prepaint bootstrap forced Arabic. The account menu exposed no language selector. An additional lifecycle issue would have seeded a new account from the previous account's current display settings. Remote profile hydration ignored the legacy language column.

After remediation, a signed-in user opens the existing account menu, selects **العربية** or **English**, and sees nutrition and the shared account controls in that language with matching document direction. The selector waits for profile initialization and shows save errors. It calls the existing `updateProfile` path: the owned Dexie profile becomes dirty, remains available offline, and sync writes both `preferences.language` and `preferred_language` using the existing authenticated profile flow. No separate navigation, translation service, queue, dependency, or migration was added.

Actual preference lifecycle:

| Stage | Behavior |
| --- | --- |
| New user/default | Arabic, RTL, dark. First OAuth profile creation explicitly writes Arabic in both profile fields; foundation SQL otherwise defaults its language column to English. Existing/concurrent profiles remain protected by `ignoreDuplicates:true`. |
| Device/public/offline | `publicPreferences` accepts only `ar`/`en`, retains Senior Mode, and keeps the existing dark appearance. `savePublicPreferences` stores only language/theme/Senior Mode, never an account ID, name, medical field, or whole profile. Invalid/blocked storage falls back safely to Arabic. |
| Prepaint/SSR/initial hydration | Generic SSR HTML keeps Arabic defaults; the existing CSP-nonced bootstrap applies validated display-only device settings before paint. AppProvider emits the same locale-neutral placeholder on SSR and the first client render, then applies the same validated snapshot before releasing localized content. Root-only `suppressHydrationWarning` remains limited to intentionally script-owned display attributes. No cookie/private cached shell was introduced. Actual browser DOM hydration remains unverified. |
| Authenticated local hydration | Uses only the selected owner's Dexie profile. Missing data starts from Arabic defaults, not another account's or the public device's language. |
| Authenticated remote hydration | Accepts only the owned remote row. Valid `preferences.language` takes precedence, then valid `preferred_language`, then the owned/default fallback. An old column-only English row is honored; its historical SQL-default versus explicit-selection origin is unknowable, so it is not silently reset. |
| Account A → B → A | The identity boundary immediately clears the prior account's display with a nonpersisting Arabic default, then loads B's own profile. Returning to A restores A's saved language. Delayed A hydration is generation-fenced, including A→B→A. |
| Language updates | Accept only Arabic/English, preserve the existing canonical display-name revision/recovery metadata, persist before publication, and preserve exact-snapshot acknowledgment semantics. |

Key changes:

- `src/components/app/AppProvider.tsx`: validate both languages, owner-isolated fallbacks, remote preference precedence, nonpersisting identity-boundary reset, post-await generation/edit fence, metadata-preserving preference writes, and neutral initial content.
- `src/lib/app/display-preferences.ts`: validated load/save/bootstrap agreement and explicit display-only persistence.
- `src/components/app/AccountMenu.tsx`: actual selector, bilingual navigation/accessibility/status/error labels, existing profile save behavior.
- `src/components/app/AppShell.tsx` and `SiteHeader.tsx`: shared header labels follow the selected language.
- `src/app/auth/callback/route.ts`: explicit Arabic first-account setup, preserving existing/concurrent accounts.
- `src/app/layout.tsx`: document the prepaint/root-attribute and neutral-content ownership contract.

Localization scope is explicit: Phase 5 nutrition forms, search/picker, summaries, goals, history, status/errors, and shared account controls use their existing bilingual strings. This milestone does not claim translation of every legacy page, marketing content, user-entered text, or the entire coach/workout application. Language selection preserves existing nutrition data and workout state. README/design-system guidance now reflects the restored requirement instead of instructing future changes to force Arabic.

F1 tests:

- `src/components/app/app-language.test.cjs`: **17 cases**, executing actual AppProvider, AccountMenu, updateProfile, and translated GoalsEditor with a controlled hook scheduler, fake IndexedDB, and controlled Auth/transport boundaries. Covers defaults, explicit ar/en cached/remote hydration, dirty save/reload, selector reachability, both sync fields, foreign-row rejection, owner isolation, delayed A→B/A→B→A publication, canonical metadata preservation, invalid-language rejection, and identical neutral SSR/first-client output.
- `src/lib/app/display-preferences.test.cjs`: **6 cases**, including malformed/blocked storage and explicit ar/en, bootstrap/live direction agreement, reload, and allowlisted public persistence.
- `src/app/auth/callback/route.test.cjs`: **5 cases**, actual route and Next request/response with controlled OAuth/profile adapter; fresh Arabic setup despite the existing SQL English default, returning ar/en preservation, and concurrent ar/en setup preservation.

The hook scheduler and SSR tests establish component/lifecycle behavior within their boundaries. They are not a browser runtime, actual React DOM hydration, visual layout, device, or hosted Auth test. Guest API tests do not imply that an anonymous account menu exists; the reachable selector remains in the signed-in account experience, and public/offline content respects the last valid display preference.

## C. F2 — Nutrition no-op account fence

Root cause: `persistNutritionDocument` checked owner/generation before async reads and at the end of the write path, but its identical-document early return skipped the final fence.

Change: re-run the existing `requireOwner(ownerUserId,generation)` immediately before returning `current` on that branch. Ownership errors propagate normally. The transaction, no-op return type, local record, operation identity, shared queue, and scheduling behavior remain intact. Legitimate no-op saves do not create commands or write records.

`src/lib/offline/nutrition-outbox.test.cjs` pauses the actual Dexie read before the early return using `Dexie.waitFor`, switches A→B or A→B→A, resumes, and asserts the original operation rejects. It verifies zero record/queue writes, unchanged records and queue, no B data, no delivery, and no receipts/acknowledgments. Same-account pending and already-synced no-ops still succeed without writes or new work.

Red/green evidence: before the fix, the focused new no-op cases produced **1 pass, 2 failures**, both `Missing expected rejection`. After the fix the complete nutrition outbox file passed **25/25**. The full suite retained those passing race checks.

## D. F3 — Consistent timestamp boundaries

Root cause: Nutrition's private `Date.parse`/`toISOString` validator accepted extended-year canonical strings that shared calendar/instant utilities could not group. Remote transport timestamp normalization also used permissive `Date.parse`, allowing missing offsets or rollover before strict validation.

Chosen application contract:

- Supported Gregorian civil years are **0001–9999**, consistent with the shared calendar-date contract. Year zero and extended years are unsupported.
- Shared `instantSchema` accepts valid offset-qualified ISO input, normalizes to UTC, and checks both input and normalized UTC years. Missing offset, invalid rollover, nonfinite dates, and offset crossings outside the supported UTC range fail.
- New shared `canonicalInstantSchema` requires the exact UTC millisecond spelling `YYYY-MM-DDTHH:mm:ss.sssZ`. It validates without rewriting its input. Persisted Nutrition documents, snapshots, operations, state, and receipts use it, preserving immutable payload-sensitive idempotency.
- Offset normalization is confined to utility input and remote `updated_at` transport columns. Offset spellings inside immutable Nutrition documents/commands still fail; the application does not silently rewrite them.
- Chronological string comparisons remain valid over the uniform canonical representation. Creation timestamps remain immutable and updates cannot move backwards.
- `summarizeDay` defensively excludes unsupported/noncanonical `occurredAt` rows so an unrelated old out-of-range timestamp cannot break a supported day's summary. Every matching-day record still undergoes strict full normalization; corrupt quantities, facts, and snapshots are not suppressed. Excluded legacy timestamp rows need separate recovery and cannot be newly saved/imported.
- Meal wall-clock helpers retain IANA timezone and DST gap/fold behavior, pad supported early years, and reject UTC/display-date boundary overflow instead of inventing a date.

Changes: `src/core/contracts/time.ts`, Nutrition contracts/engine, `src/application/nutrition/time-input.ts`, and only the transport-normalization block of `service.ts`. Policy is documented in `src/domains/nutrition/README.md`.

Nine added F3 tests cover normal UTC, explicit offset normalization, canonical wire spelling, missing offsets, rollover, zero/extended years, years 0001/9999 and offset overflow, chronological transitions/ordering, unrelated out-of-range rows versus actual same-day corruption, and persistence/import consistency. The remote import test first reproduced the permissive-normalization defect (**1 pass, 1 fail**) before the boundary parser change; it now passes. Local boundary tests verify rejection occurs before any record/queue write.

## E. Exact verification commands and results

All results below were executed for this milestone. Existing dependencies and cached database runtimes were reused; no installation/download was needed. Controlled adapters/fake IndexedDB are not cited as proof of SQL concurrency or real browser/device behavior.

Focused commands, run before the complete regression:

```powershell
node --test --import tsx --test-name-pattern='unchanged save' src/lib/offline/nutrition-outbox.test.cjs
node --test --import tsx src/lib/offline/nutrition-outbox.test.cjs
node --test --import tsx src/core/contracts/contracts.test.ts src/domains/nutrition/nutrition.test.ts src/application/nutrition/time-input.test.ts src/application/nutrition/timestamp-boundaries.test.cjs src/application/nutrition/command-service.test.ts
node --test --import tsx src/components/app/app-language.test.cjs
node --test src/lib/app/display-preferences.test.cjs
node --test src/app/auth/callback/route.test.cjs
```

Actual outcomes in order: intentional F2 pre-fix **1 pass/2 fail**; post-fix outbox **25 pass**; F3/core/application **48 pass**; final language lifecycle **17 pass**; display preferences **6 pass**; OAuth setup **5 pass**. No failures/skips in the post-fix runs. The language harness was rerun at 17/17 after clarifying its guest API test to avoid implying a logged-out menu exists.

Combined focused regression command:

```powershell
node --test --import tsx src/components/app/app-language.test.cjs src/lib/app/display-preferences.test.cjs src/core/contracts/contracts.test.ts src/domains/nutrition/nutrition.test.ts src/application/nutrition/time-input.test.ts src/application/nutrition/timestamp-boundaries.test.cjs src/application/nutrition/command-service.test.ts src/lib/offline/nutrition-outbox.test.cjs src/components/nutrition/nutrition-ui.test.cjs
```

Result: **107 passed, 0 failed, 0 skipped**, exit 0.

Full non-database discovery/run, including existing profile/workout/security regressions:

```powershell
$phase51TestFiles = @(rg --files src scripts | Where-Object {
  $_ -match '[.]test[.](ts|cjs)$' -and
  $_.Replace([char]92, [char]47) -notmatch '^src/lib/supabase/(nutrition|workout-hardening|phase2a-command|offline-sync-setup)[.]test[.]cjs$'
})
if ($phase51TestFiles.Count -ne 35) { throw "Unexpected test discovery count: $($phase51TestFiles.Count)" }
Write-Output "Discovered $($phase51TestFiles.Count) non-database test files"
$phase51TestOutput = & node --test --import tsx --test-concurrency=4 @phase51TestFiles 2>&1
$phase51TestExit = $LASTEXITCODE
$phase51TestOutput | Select-Object -Last 25
if ($phase51TestExit -ne 0) { $phase51TestOutput; exit $phase51TestExit }
```

Result: **371 passed, 0 failed, 0 skipped/cancelled**, 35 files, exit 0, Node duration 11,381 ms. This includes Nutrition domain 18, time-input 6, timestamp-boundary 2, command-service 7, outbox 25, UI 11, shell 6, and API 6 cases, plus the new shared language/OAuth/time tests and all other discovered regressions. Some legacy CJS harnesses report script-level cases.

All existing database suites were then executed once against the remediated source, each in its own PowerShell process:

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/nutrition.test.cjs
```

PASS, exit 0: native PostgreSQL 17.9, **20 groups**, including 5 observed-lock independent-connection races.

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/workout-hardening.test.cjs
```

PASS, exit 0: native Phase 4.1, **26 groups**, including 12 concurrency scenarios.

```powershell
$env:PATH = 'D:\npm-cache\_npx\9269b2286f58824f\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/phase2a-command.test.cjs --native
```

PASS, exit 0: native profile, **24 groups**, including 5 contention scenarios and restart.

```powershell
$env:PATH = 'D:\npm-cache\_npx\21d76f5434f8ecae\node_modules\.bin;' + $env:PATH
node --import tsx src/lib/supabase/phase2a-command.test.cjs
```

PASS, exit 0: PGlite migration/profile, **19 groups**, actual migrations 0001–0011 installed together. This is migration/SQL compatibility evidence, not independent-session concurrency evidence.

```powershell
$env:PATH = 'D:\npm-cache\_npx\21d76f5434f8ecae\node_modules\.bin;' + $env:PATH
node src/lib/supabase/offline-sync-setup.test.cjs
```

PASS, exit 0: offline SQL, **2 groups**. Cached packages were the existing embedded-postgres 17.9.0-beta.17 and PGlite 0.6.3/vector 0.1.3 runtimes. Fresh isolated OS-temp clusters and loopback ports were used; no hosted DSN or existing database was loaded/reset. PostgreSQL processes were stopped and test fixture directories retained. Synthetic reset calls in test harnesses affect only fake IndexedDB in that isolated process, never browser/user Dexie storage.

```powershell
npm run typecheck
```

PASS, exit 0. An initial development invocation caught one tuple-spread TypeScript error in localized photo status; it was corrected with explicit tuple indexing before the successful check/build. No regression was hidden or test weakened.

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = 'phase51-verification-placeholder'
$env:SUPABASE_URL = 'http://127.0.0.1:9'
$env:SUPABASE_SERVICE_ROLE_KEY = 'phase51-verification-placeholder'
npm run build
```

PASS, exit 0: Next.js 15.5.29 production compilation, type validation, route generation, optimization and traces completed. Process-scoped Supabase overrides prevent hosted use; no environment file was edited. Next reported existing `.env.local` presence. No hosted/data call was performed.

Additional local production HTTP smoke: a fileless Node here-string (`@' ... '@ | node`) launched `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3105` with the same four overrides, waited for readiness, and used `fetch`/`node:assert/strict` at `http://localhost:3105`. **4 passed**, exit 0: protected `/nutrition` login redirect/private-no-store; logged-out command 401/private-no-store; cross-origin command 403; anonymous `/offline?space=nutrition` 200 with the neutral SSR placeholder and bilingual bootstrap. The server was stopped in `finally`. This establishes neither browser interaction nor authenticated/hosted integration. The known loopback-origin alias behavior was not changed.

`git diff --check` passed. Full diff and new files were reviewed, including a scan for credential-shaped material. No migration, environment, dependency manifest/lockfile, generated artifact, or temporary test file is included. Existing security/regression assertions were retained; the obsolete display-preference expectation that treated English as invalid was replaced with the explicitly required bilingual contract and additional validation coverage.

## F. Documentation and changed-file inventory

| Files | Purpose |
| --- | --- |
| `docs/architecture/PHASE_5_VERIFICATION.md` | Original audit preserved byte-for-byte; newly tracked in corrective commit. |
| `docs/architecture/PHASE_5_1_REMEDIATION.md` | This remediation record, test evidence, accepted timestamp/language policies, and remaining blockers. |
| `.agent/DESIGN_SYSTEM.md`, `README.md` | Remove contradictory forced-Arabic guidance; document account-menu bilingual scope and unchanged dark appearance. |
| `src/app/auth/callback/route.ts`, `route.test.cjs` | First-account Arabic and existing/concurrent preference preservation. |
| `src/app/layout.tsx` | Explain prepaint root attributes and neutral hydration content. |
| `src/components/app/AppProvider.tsx`, `AccountMenu.tsx`, `AppShell.tsx`, `SiteHeader.tsx`, `app-language.test.cjs` | Reachable language selection, safe lifecycle/persistence/ownership, shared localization, and controlled component/race tests. |
| `src/lib/app/display-preferences.ts`, `display-preferences.test.cjs` | Bilingual device load/save/bootstrap and display-only validation. |
| `src/application/nutrition/service.ts`, `src/lib/offline/nutrition-outbox.test.cjs` | No-op owner/generation fence and exact interleaving tests; strict remote timestamp parsing. |
| `src/core/contracts/time.ts`, `contracts.test.ts` | Shared supported-year and exact canonical timestamp contracts. |
| `src/domains/nutrition/contracts.ts`, `engine.ts`, `nutrition.test.ts`, `README.md` | Reuse shared policy, defensive invalid-time filtering, chronology/data-validation tests, and documented boundaries. |
| `src/application/nutrition/time-input.ts`, `time-input.test.ts`, `timestamp-boundaries.test.cjs` | Wall-clock boundary consistency and local/remote rejection before persistence. |

## G. Git delivery

The requested delivery is a normal corrective commit on `main` with subject `fix(nutrition): resolve phase 5 verification findings`, including the original audit report, followed by a non-force push to `origin/main`. The initial remote hash was independently checked and equaled the baseline implementation commit. Final delivery hash, push result, equality with `refs/heads/main`, and clean working-tree status are reported in the accompanying completion message after execution; they are not guessed inside their own commit.

No previous commit was rewritten. No deployment workflow was added or invoked; the existing repository workflow runs isolated database tests.

## H. Remaining blockers and follow-ups

These original audit findings remain open and were not implemented around:

- Browser runtime: `D:\.codex\plugins\cache\openai-bundled\browser\26.1215.61830\scripts\browser-service.mjs` remains absent (filesystem existence check was false). No replacement dependency/runtime was installed. No new browser session, visual interaction, actual DOM hydration, or screenshot evidence is claimed.
- Actual mobile/installed-PWA offline create/close/reopen/reconnect, storage eviction, real multi-tab account transitions, and accessibility/device layout checks remain unperformed. The original report supplies the manual plan.
- Hosted Supabase Auth/PostgREST, deployment role/default-ACL checks, migrations, authenticated HTTP transport, and production-scale behavior remain unverified. Use the original readiness checklist for a separately authorized safe test project.
- Permanent-failure recovery without remote state remains export-only/edit-blocked; this milestone does not add repair/import/rebase.
- Owner/ID pull-index alignment, representative query plans, large-history performance, local proxy/origin handling, and remote CI verification remain follow-ups.
- Language scope does not imply translation of unrelated legacy/marketing application areas. Existing column-only English preferences are honored rather than overwritten despite historical ambiguity.

## I. Updated verification verdict

**NOT VERIFIED.**

F1, F2, and F3 are remediated and covered by fresh local focused/full regressions. Local calculations, snapshots, ownership, receipt idempotency, claims/leases, SQL transactions, and Phase 4.1 regressions still pass within their test boundaries. The complete Phase 5 gate remains open because browser/device/PWA and hosted requirements are still unproven. These three fixes do not turn simulated adapters or SSR into external verification.

## J. Deployment and data status

No hosted migration, production deployment, production-data mutation, Supabase reset, persistent user Dexie reset, user-data deletion, new dependency, or destructive history operation was performed. All database work used isolated test fixtures. No migration or environment file changed.
