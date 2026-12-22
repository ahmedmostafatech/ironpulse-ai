# Phase 4.1: workout execution hardening

Implemented and verified locally, including isolated native PostgreSQL 17.9.
No hosted Supabase migration, production deployment, or production write was
performed. Phase 5 is outside this change.

## Repository audit and previous protocol

The starting working tree was clean on `main` at
`873fb7aa5ab48e4ec3f22aaf5e1b2c4a2372bd46`; Phase 3 `f2379a7` and Phase 4
`873fb7a` were ancestors. The configured remote was
`https://github.com/ahmedmostafatech/ironpulse-ai.git`. The Phase 1, 2A, 2B, 3,
and 4 architecture documents, roadmap, execution domain, application service,
Dexie schema, worker, UI recovery path, migrations and existing tests were
inspected before implementation.

| Boundary | Phase 4 behavior and gap | Hardened behavior |
| --- | --- | --- |
| Client action | Service creates stable UUID and expected revision; pure engine calculates state and scoped inverse. | Same engine and existing UI; runtime schemas validate network boundaries. |
| Local persistence | State, event and shared outbox commit in one Dexie transaction. Queue includes materialized state. | Same transaction and queue; new envelopes contain operations only. |
| Delivery | Worker invokes browser-accessible `apply_workout_session_operation`. | Worker posts to authenticated `/api/commands/workout`. |
| Server state | 0009 checks owner/revision but accepts client materialization and cannot independently reproduce the transition. | API reads owned canonical state and applies the shared domain; privileged CAS commit rechecks the revision. |
| Idempotency | `workout_session_operations` stores original operation/result. Unique-violation fallback can return a result without checking changed payload. | Operation and session locks precede complete JSON payload comparison; retries return the original result. |
| History | Operation/result survive, but inverse, effect key, accepted revision order and undo links are absent. | Accepted domain events, server revision order, timestamps, inverse and linkage persist with the state and receipt. |
| Recovery | Repository loads snapshot/state only; import never restores operation history. | Revision-anchored history pages and completeness/baseline metadata accompany the canonical session. |
| Undo | Requires a local inverse; unavailable on a recovered second device. Terminal and replacement dependency checks have holes. | Exact target is loaded server-side; terminal and cross-entity dependencies are checked in the shared engine. |
| Acknowledgment | Lease claim is checked, but receipt/state checks are shallow and remote revision can regress. | Full accepted-result identity/schema/revision checks, claim and auth generation inside the acknowledgment transaction; revisions never regress. |
| Authorization | 0009 uses `auth.uid()`, empty search path, owner-only SELECT RLS and no direct browser table writes. | Preserve these table policies; revoke old mutation RPC; grant new commit RPC only to `service_role`. |
| Existing verification | Domain, fake IndexedDB and HTTP mocks; Phase 2A has both PGlite and native harnesses. | New execution integration suite uses native PostgreSQL, multiple connections and observed transaction lock barriers. |

## Server-authoritative processing

1. The route rejects cross-origin cookie writes and bounds JSON input to 256 KiB.
2. A request-scoped SSR client verifies the user with `auth.getUser()`; a supplied
   owner must match. Only then is the existing server-only admin factory used.
3. Strict versioned operation schemas reject unknown commands, malformed
   nested values, unsupported fields and invalid measurements. Old
   `materializedState` predictions are discarded before hardened processing.
4. Owner-filtered receipt lookup handles exact retries before transition checks.
5. The service loads the stored snapshot/state, validates lifecycle and stable
   execution/set slots, and compares the expected revision.
6. `applyWorkoutSessionOperation` computes the transition and inverse from
   trusted state. Create uses `createInitialWorkoutSessionState`. Undo loads the
   owned accepted target event from durable history, never from the request.
7. `commit_workout_session_operation` locks operation identity, then session
   identity, checks duplicate payloads, locks the session row, verifies its owner
   and compares the expected revision again. A concurrent intervening commit
   produces an explicit conflict rather than accepting a stale calculation.
8. The transaction commits canonical state, revision, event, receipt and undo
   relationship together. The API validates its returned accepted result.

The SQL commit function intentionally does not duplicate the TypeScript
transition engine: its callers are restricted to trusted server code. The
browser cannot execute it or supply a materialized state through the HTTP API.
No SQL/TypeScript domain divergence is introduced. Service-role credentials
remain in the existing `server-only` factory and unprefixed environment keys.
The server requires those credentials to be configured for workout sync.

## Persistence, idempotency and transactions

Migration `0010_phase4_1_workout_hardening.sql` extends the existing tables.
It preserves every existing session, operation and receipt. No competing event
store or outbox is created.

- `workout_session_operations` keeps the stable operation/session/owner IDs,
  type and versioned payload inside `operation`, client `created_at`, server
  `processed_at`, outcome and immutable original `result` receipt.
- New columns are `protocol_version`, `revision_before`, `revision_after`,
  `event`, `undo_target_id` and `undone_by`.
- `event` contains the trusted operation, scoped inverse, effect key and undo
  relation. An undo updates the target's linkage; it never deletes or replaces
  the original operation or its original result.
- Composite session/owner foreign keys prevent mismatched ownership. Foreign
  keys protect undo identities; partial unique indexes enforce one accepted
  event per session revision and one accepted undo per target.
- Ordering is the unique accepted server revision, independent of client
  timestamps. `processed_at` records acceptance time, not pagination order.
- Valid domain rejections and revision conflicts for existing owned sessions
  are durable outcomes. Invalid envelopes, unauthorized/missing sessions and
  failed creates without a session foreign-key target leave no receipt.
- Equal operation ID and normalized operation JSON replay the exact stored
  result even after newer work. Different payload, session, owner, revision or
  operation timestamp produces `idempotency_key_reuse`. JSON property order is
  irrelevant. The discarded legacy prediction is not command identity.
- Exceptions roll back state, receipt, history and target linkage together.
  Constraint failures return no false success. A committed request whose
  response was lost safely returns its original result on retry.

No new retention policy is needed for this phase. Operations and receipts are
retained under existing account/session lifetime behavior; there is no new
pruning or deletion job. Payloads contain execution metadata, not credentials,
media or extra profile data.

## History hydration and legacy compatibility

The browser reads owner-filtered session/history tables under SELECT RLS.
It anchors the materialized revision `R`, then requests pages of at most 200
accepted protocol-2 events ordered by `revision_after`, using a strict cursor
and upper bound `R`. This remains a coherent prefix while new operations commit.
Mutable `undoneBy` values are reconstructed from undo events inside that prefix,
so an undo accepted after the anchor cannot contaminate older hydration.

The transport exposes `history_start_revision`, `history_revision`,
`history_complete` and `operation_history`. A complete history contains every
accepted revision in `(history_start_revision, history_revision]`. Missing
pages, gaps or invalid history never become complete. Stable receipt identities,
before/after revisions, owners, event status and payload identities are checked.
The session and validated history import in one Dexie transaction; operation
IDs merge without duplication. An incomplete prefix disables undo until a
complete recovery succeeds.

Import refuses to overwrite pending, in-flight, retrying, conflicted or
permanently failed local operations. It compares both local and remote
revisions, preserves newer state/history, and checks account generation inside
the transaction. Focus, reconnect, visibility and sync notifications refresh
the open session, including a session with no local queue work. There is no
continuous server push; another device's change appears on the next refresh.

Hardened sessions start at history boundary zero. For pre-0010 sessions, the
migration sets the boundary to the existing revision without inventing prior
events or inverses. These sessions remain readable. New operations use the
hardened protocol, and their complete recovered suffix is undoable. Operations
inside the unavailable legacy prefix cannot be undone.

An accepted Phase 4 operation whose response was lost keeps its original
receipt. The server validates that receipt against the owned pinned session.
Only an existing legacy local queue row carrying the old projection marker may
acknowledge this result after checking identity, state, revision and receipt.
Its unavailable inverse is cleared, and history stays incomplete until canonical
hydration establishes the baseline. Newly created protocol-2 queue rows reject
legacy-shaped receipts. Original receipts are never upgraded or fabricated.
Malformed legacy canonical state fails closed and needs explicit repair; this
phase does not silently repair historical data.

## Compensating undo and conflicts

Undo is a new `operation.undo` with its own UUID, current expected revision and
exact `targetOperationId`. The server requires an owned accepted target with an
inverse, no prior undo, and an unchanged effect key. Create, complete, cancel and
undo operations have no reversible inverse. Terminal sessions reject all
mutations. Paused sessions retain the existing explicit compensating-undo rule.

Undoing an exercise replacement also rejects any later set dependency, even
when the later set completion was itself undone; changing units/identity under
newer work is unsafe. Unrelated sets can remain independently reversible.
Two devices undoing the same target cannot both advance the revision; a delayed
request conflicts or is explicitly non-applicable. No undo restores a snapshot.

Conflicts preserve optimistic local work and canonical remote state in the
existing conflict record. They block dependent operations rather than rebasing
silently. A manual conflict-resolution interface remains future work. Outbox
claim IDs, leases, retry scheduling, account scoping and auth recovery remain
the existing Phase 2B mechanism. Successful acknowledgment requires the matching
operation, session, owner, receipt and exact revision transition; stale claims
or auth generations cannot acknowledge or mark a newer claim failed.

## Security and migration operations

Both workout tables retain enabled RLS and authenticated owner-only SELECT
policies; browser INSERT/UPDATE/DELETE privileges remain revoked. The legacy
state-replacement RPC is replaced with a fail-closed body and its browser
EXECUTE grants are revoked. The new SECURITY DEFINER commit function has an
empty search path and EXECUTE granted only to `service_role`. Every privileged
API read supplies explicit owner filters, and the transaction verifies owner
again. Unauthorized session requests return no foreign state. Errors contain
stable classifications rather than request bodies, credentials or private SQL.
Unrelated table policies and profile command protocols are unchanged.

Apply 0010 only after its prerequisites in a reviewed environment, coordinated
with the API/client release. Old browsers lose their unsafe direct mutation
path and must update. Migration 0008 was neither edited nor applied to hosted
Supabase; isolated migration tests still include it as an existing prerequisite.
This change does not automatically apply any migration.

Recovery should retain the additive columns/history and the revoked unsafe
RPC. A code rollback must keep workout sync disabled or retain the hardened
API; restoring the old browser state-replacement grant would reopen the gap.
Do not drop operation history or rewrite receipts as a rollback shortcut.
Local PostgreSQL test clusters use temporary OS directories and loopback ports,
never production DSNs or `.env` credentials.

## Verification

Native PostgreSQL 17.9 executes the actual 0009 and 0010 migrations and the
production application/domain service through a `pg` transport adapter. The
workout suite passes 26 groups with 12 multi-connection scenarios: ten observed
database lock barriers, stale-after-commit delivery, and overlapping cross-owner
transactions. It tests equal revisions, identical and changed duplicate IDs,
same-set edits/completions, completion/cancellation, concurrent undo, undo/edit,
simultaneous create and rollback recovery. It also verifies 205-entry anchored
history pagination during a newer commit, ownership/RLS/EXECUTE restrictions,
lost responses, legacy preservation, transaction failures and process restart.
The existing Phase 2A native suite passes 24 groups including five contention
groups and restart. These are real PostgreSQL transactions, not PGlite claims.

Run the isolated workout suite and its CI workflow with:

```powershell
npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/workout-hardening.test.cjs
```

`.github/workflows/workout-postgres.yml` runs the same isolated native suite on
Ubuntu for main pushes and pull requests, with read-only repository permission
and no production secrets. Its hosted CI execution is separate from the local
results above.

Domain/application, fake IndexedDB, mocked HTTP and mocked Supabase transport
tests cover the client A completion -> B hydration/undo -> A convergence flow,
partial history, receipt mismatches, account switches, stale claims, recovery
and existing Phase 1–4 regressions. These do not establish real browser or
hosted Supabase behavior. Final local verification:

| Check | Result |
| --- | --- |
| All non-database Node regressions across `src` and `scripts` | 265 passed, 0 failed, 0 skipped (some legacy CJS harnesses report one test per script) |
| Native PostgreSQL 17.9 workout integration | 26 groups passed, including 12 multi-connection scenarios |
| Native PostgreSQL 17.9 existing Phase 2A regression | 24 groups passed, including 5 contention groups |
| PGlite migration/Phase 2A regression | 19 groups passed; actual migrations 0001–0010 install together |
| Existing PGlite offline SQL regression | 2 script-level checks passed (setup rerun and migrations 0001–0007) |
| `npx tsc --noEmit` and `npm run typecheck` | Passed |
| `npm run build` | Passed, including Next build validation |
| Standalone lint | No lint script or ESLint configuration is configured |
| `git diff --check` | Passed |
| `npm run media:verify` | 886 exercises and 1,746 JPEGs verified |

The complete non-database run uses all `*.test.ts`/`*.test.cjs` under `src`
and `scripts`, excluding the three database harnesses above. Test totals are
reported separately because native/PGlite harness groups are not Node test
runner cases.

Remaining verification limits are hosted migration/deployment, actual
Supabase/PostgREST transport, real multi-browser/PWA/device operation, and the
new GitHub workflow's first remote run. The browser pull model refreshes on
events; it is not a realtime subscription. Conflict resolution and retention
compaction remain outside this focused hardening phase.

## Exact change manifest

- `.github/workflows/workout-postgres.yml`
- `PROJECT_ROADMAP.md`
- `docs/architecture/PHASE_4_1_WORKOUT_HARDENING.md`
- `src/app/api/commands/workout/route.ts`
- `src/app/api/commands/workout/route.test.cjs`
- `src/application/workout-sessions/command-service.ts`
- `src/application/workout-sessions/command-service.test.ts`
- `src/application/workout-sessions/service.ts`
- `src/components/workout/WorkoutSession.tsx`
- `src/domains/workout-session/engine.ts`
- `src/domains/workout-session/index.ts`
- `src/domains/workout-session/validation.ts`
- `src/domains/workout-session/workout-session.test.ts`
- `src/infrastructure/supabase/workout-command-repository.ts`
- `src/infrastructure/supabase/workout-session-repository.ts`
- `src/infrastructure/supabase/workout-session-repository.test.cjs`
- `src/lib/offline/db.ts`
- `src/lib/offline/sync-engine.ts`
- `src/lib/offline/workout-outbox.test.cjs`
- `src/lib/supabase/phase2a-command.test.cjs`
- `src/lib/supabase/server-ai.ts`
- `src/lib/supabase/workout-hardening.test.cjs`
- `supabase/migrations/0010_phase4_1_workout_hardening.sql`
