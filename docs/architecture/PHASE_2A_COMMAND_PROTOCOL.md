# Phase 2A: revision-aware server command protocol

Status: implemented and verified locally; migration 0008 has **not** been
applied to a hosted Supabase project. No commit, deployment, visual change,
offline outbox, or Phase 2B implementation is included.

## Repository assessment and scope

Work began on clean branch `main` at
`ece4e07e58ad034ee1b741db3475fc04c7f98f7d` (the Phase 1 foundation commit).
The actual Phase 1 code, documentation, legacy adapters, migrations 0001–0007,
SSR authentication, OAuth callback, API mutations, AppProvider profile writes,
Dexie schemas, mutation queue, and existing tests were inspected before edits.
No applicable AGENTS.md was found in the workspace or inspected parent paths.
No generated Supabase Database types exist in this repository.

Verified facts that shaped the implementation:

- Phase 1 uses branded UUIDs, safe-integer revisions, explicit unknowns, and
  pure Zod validation. A null revision means no persisted revision is known.
- Existing profiles are owner-keyed rows. AppProvider replaces a legacy
  `preferences` snapshot using a direct browser upsert. Neither that JSON nor
  the Dexie `dirty` flag provides concurrency protection.
- Existing profile RLS uses `auth.uid() = user_id`. Migration 0001 grants
  table-wide writes, which would allow bypassing any newly added columns.
- The daily-tracker RPC provides an existing atomic mutation precedent, but
  its receipt table does not establish a profile command/revision protocol.
- Tests use Node's test runner, tsx, fake-indexeddb, and local PGlite. Docker
  was installed but its engine was unavailable during this work.

The pilot is deliberately **one patch operation**,
`profile.update-display-name`, against a canonical Phase 1 overlay on the
existing profiles row. It changes only
`phase1_profile.personal.displayName` and the canonical revision. It never
replaces a complete profile, imports uncertain legacy fields, or modifies
`preferences`, `display_name`, onboarding, UI state, or the OAuth identity.
This additive overlay is not a production profile cutover.

## Architecture and responsibilities

```mermaid
flowchart TD
  HTTP[Profile command HTTP route] --> AUTH[Existing per-request SSR auth.getUser]
  HTTP --> APP[Application profile command use case]
  APP --> CORE[Phase 1 IDs, revisions and instants]
  APP --> DOMAIN[Phase 1 createUserProfile validation]
  APP --> PORT[ProfileCommandRepository port]
  ADAPTER[Supabase adapter] -. implements .-> PORT
  ADAPTER --> RPC[Atomic PostgreSQL apply_profile_command]
  RPC --> PROFILE[Existing profiles row: protected canonical columns]
  RPC --> RECEIPTS[Owner-scoped durable command_receipts]
  READS[Owner-filtered state and receipt reads] --> PROFILE
  READS --> RECEIPTS
```

| Layer | Files and responsibility |
| --- | --- |
| Core | Existing `src/core/contracts`; no new ID/revision system or infrastructure dependency |
| Domain | Existing `src/domains/profile`; validates and normalizes the pilot input |
| Application | `src/application/commands/profile-command.ts`; command schema, trusted owner check, domain validation, repository port, structured results |
| Infrastructure | `src/infrastructure/supabase/profile-command-repository.ts`; one RPC call, strict result parsing and receipt identity checks |
| Infrastructure reads | `src/infrastructure/supabase/profile-command-reads.ts`; owner-filtered canonical state and receipt retrieval, RLS, validation |
| HTTP | `src/app/api/commands/profile/route.ts`; request-origin/body protection, session authentication, HTTP status mapping, no-store responses |
| PostgreSQL | `supabase/migrations/0008_phase2a_command_protocol.sql`; protected persistence, transaction, receipts, concurrency, idempotency, RLS |
| Compatibility | Existing adapters and legacy writers remain unchanged; overlay initialization does not reinterpret legacy defaults |

There is no generic bus, event sourcing system, React business logic, circular
domain/infrastructure dependency, or new production dependency. The route
reuses existing HTTP helpers; it does not invoke Gemini, RAG, AI rate limits,
or a service-role client.

## Command contract and pilot operation

POST `/api/commands/profile` accepts JSON:

```json
{
  "schemaVersion": 1,
  "commandId": "20000000-0000-4000-8000-000000000001",
  "commandType": "profile.update-display-name",
  "expectedRevision": null,
  "createdAt": "2026-12-20T00:00:00.000Z",
  "payload": { "displayName": "New display name" }
}
```

- `commandId` uses Phase 1 `MutationId`. Receipt identity uses `EntityId`.
- `expectedRevision` is a required `Revision | null`. Omission fails. Explicit
  null requests initialization only when the stored canonical revision is null.
  Zero is never substituted for missing input and does not match null.
- `createdAt` uses the Phase 1 offset-qualified `Instant`, normalized to UTC.
  The timestamp is metadata, not authorization or an observation date.
- Optional `userId` is parsed using Phase 1 `UserId` and must match the trusted
  session. It never chooses the target resource. Payload owner keys fail.
- Envelope and payload objects are strict. Other command types, fields, and
  schema versions fail validation. There is no full-profile replacement API.
- The application calls `createUserProfile` with a user-reported display-name
  field. Phase 1 trims whitespace and enforces 1–200 UTF-16 code units. No
  display name is invented. The provenance observation date stays null.
- The RPC independently requires the normalized supported shape, checks its
  length using UTF-16 units, and rejects surrounding JavaScript trim whitespace.
  This protects direct authenticated PostgREST calls, not only this route.

GET `/api/commands/profile` returns the authenticated owner's canonical
`{ profile, revision }`. Before initialization both values are null. Missing
profile rows return 404 instead of implicitly creating legacy defaults.

GET `/api/commands/profile?commandId=<UUID>` retrieves the original durable
command result for that owner. Missing or other-owner receipts return 404.
Repeated POST requests also return the original result; no special replay
outcome replaces the receipt's original outcome.

## Lifecycle and transaction boundary

1. HTTP enforces the existing same-origin cookie mutation rules, JSON media
   type and a streamed 128 KiB body limit. Responses are private/no-store.
2. A per-request SSR client verifies identity with `auth.getUser()`.
3. The use case validates the envelope, owner metadata, and domain input.
4. The same authenticated Supabase client calls one RPC. There is no client
   read-then-write revision check.
5. PostgreSQL derives the owner from `auth.uid()` and validates its boundary.
6. The transaction reserves `(user_id, command_id)` in `command_receipts`.
   A competing duplicate waits for the first transaction's commit/rollback.
7. Existing receipt plus equal identity returns its original result. Changed
   accepted command data returns `idempotency_key_reuse` without effects.
8. A conditional UPDATE patches the owner row only if the authoritative
   canonical revision matches. PostgreSQL rechecks that predicate after
   waiting for a concurrent writer. The patch and increment happen together.
9. The same transaction finalizes the durable applied/conflict/rejection
   receipt and its safe result. A deferred constraint trigger forbids an
   incomplete processing receipt from committing.
10. Supabase/PostgREST completes the transaction before the RPC response.
    The adapter validates the result and receipt identity before HTTP success.

Constraint failures handled inside PL/pgSQL roll back the function block's
mutation and receipt reservation before producing a safe structured failure.
Unexpected execution errors use the same rollback boundary. Serialization and
deadlock errors propagate as transaction failures; the adapter masks details.
Deferred commit errors also abort the transaction and cannot produce success
through the adapter. No raw database message or stack trace reaches HTTP.

A network error can occur after a successful commit. Such failures mean the
outcome is unconfirmed, not proven rolled back. The caller must retrieve the
receipt or retry the same command ID and data. There is no automatic retry.

## Revision strategy and compatibility

Migration 0008 adds nullable `phase1_profile jsonb` and
`phase1_revision bigint` to the existing profile table, with paired-state,
identity, schema-version, and safe-integer checks. There is no backfill.

An existing legacy row starts with no canonical revision. A successful command
using explicit null creates canonical revision 1 and an explicit Phase 1
profile: the supplied display name is known/user-reported, and all other
canonical fields are unknown/not_provided. Their legacy originals remain in
the original columns and preferences. This is an overlay, not a claim that
legacy data has been imported or confirmed. Future migration/import needs its
own reviewed compatibility operation.

Subsequent commands patch only the canonical display name. All other canonical
fields, unknown reasons, provenance, goals, constraints, and original legacy
JSON remain unchanged. Successful patches advance exactly one revision even
when the accepted display-name value happens to be the same.

A stale or future revision returns a durable conflict containing the owner's
entity identity and expected/current revisions. The maximum safe-integer
revision returns `revision_exhausted`, without wrapping or rounding.

**Legacy direct profile writes and all other existing domains remain outside
this concurrency protocol.** They neither modify nor advance canonical overlay
revisions. Existing consumers still read legacy data. This phase does not
pretend their whole preferences snapshots are revision-protected.

## Idempotency and receipt lifecycle

The unique database constraint scopes command IDs to the authenticated owner.
The fingerprint is built inside PostgreSQL using its built-in SHA-256 over
stable JSONB containing the normalized payload, expected revision, command
type, schema version, and UTC creation timestamp. It requires no pgcrypto
extension, in-memory map, raw payload archive, or browser-supplied fingerprint.
Whitespace-equivalent HTTP display names and offset-equivalent instants
normalize to the same command data. Changing accepted data requires a new ID.
Unsupported or malformed commands fail validation rather than enter execution.

Receipts store receipt ID, owner, command ID/type/version, fingerprint, command
creation time, server creation/processing times, final outcome, safe result,
resulting/current revision, and optional structured error code. Results contain
execution metadata only: no name, profile snapshot, notes, credentials,
authentication token, or provider context is retained in a receipt. The
fingerprint is integrity metadata, not encryption or authorization.

| Outcome | Durable? | Reason |
| --- | --- | --- |
| Applied patch | Yes | Recover the committed result without repeating its effect |
| Revision conflict | Yes | The command's final rejection remains stable on retry |
| Missing profile or exhausted revision | Yes | Stable, auditable execution rejection |
| Duplicate accepted command | Returns original | No new receipt or mutation |
| Reused ID with changed accepted data | No replacement | Preserve the original receipt and reject misuse |
| Invalid input/authentication/owner metadata | No | Rejected before executable command acceptance; avoid storing arbitrary input |
| Transaction/constraint/unexpected persistence failure | No partial receipt | Transaction rolls back all command changes; retry remains possible |
| Transport failure after commit | Existing receipt remains | Retrieve or retry to resolve uncertainty |

There is no TTL, deletion job, or automatic pruning. Receipts must outlive every
permitted retry window, including future long-lived offline queues. Cleanup
requires an explicit retention/tombstone design and privacy policy review.
Account deletion through trusted database administration still cascades owner
data; it is not an ordinary client command or a retained replay guarantee.

## Authentication, RLS, and database permissions

The trusted owner comes from SSR authentication and is independently rederived
from the RPC JWT's `auth.uid()`. The RPC has no target-owner argument. All
profile and receipt queries inside it explicitly filter by that owner.

Existing profile RLS remains enabled and unchanged. New receipt RLS permits
authenticated owners to SELECT their own rows only. Browser roles cannot
INSERT, UPDATE, DELETE, or forge receipts. Anonymous users cannot read receipts
or execute the RPC. The definer functions use an empty search path and fully
qualified application objects. The RPC fixes UTC for stable timestamp identity.

To prevent bypassing revision checks, the migration replaces table-wide
profile INSERT/UPDATE grants with grants for existing legacy columns only.
Canonical columns are excluded. Existing AppProvider upserts and OAuth-style
column writes were exercised under authenticated-role permissions in SQL.

A trigger prevents authenticated users from deleting an established canonical
profile and reinserting it to reset revisions. Legacy-only row deletion keeps
its former permission; no current profile-delete application route was found.
Trusted administrative/account-deletion behavior can still remove owner rows.
No broad service-role access is added to a client-facing path.

## Error/result contract

Success is `{ ok: true, value: { receipt } }`. Failure is
`{ ok: false, error: { code, message, details? }, receipt? }`. Conflicts include
`entityId`, `expectedRevision`, and `currentRevision`; another user's metadata
is never consulted or returned. Receipt outcomes remain applied/conflict/rejected.

| Code | HTTP | Meaning |
| --- | --- | --- |
| invalid_input | 400 | Unsupported/malformed command or display name |
| unauthenticated | 401 | No verified session |
| unauthorized | 403 | Client owner metadata disagrees with the session |
| conflict | 409 | Expected canonical revision differs |
| idempotency_key_reuse | 409 | Existing ID with changed accepted command data |
| profile_not_found | 404 | Existing owner profile row is required |
| receipt_not_found | 404 | No receipt visible to the authenticated owner |
| revision_exhausted | 409 | Safe-integer revision cannot advance |
| constraint_failure | 422 | Known database constraint failure, rolled back |
| persistence_failure | 503 | Execution/commit/transport outcome could not be completed or confirmed |

Transport failures additionally use the existing safe origin/media/body codes
and statuses (403/415/413/400), in the same `ok: false` response shape.

## Migration application and rollback considerations

Only new forward migration
`supabase/migrations/0008_phase2a_command_protocol.sql` is added. Previously
applied files are unchanged. It was applied to disposable local databases
only; **no hosted migration, deployment, remote SQL, or destructive production
operation was performed**. Applying it to hosted Supabase requires separate
explicit authorization. Deploy the migration before using the new endpoints.

The migration itself is transactional. If application fails, PostgreSQL rolls
back its changes. Once commands have been processed, do not drop canonical
columns or receipts to roll back application code: that would lose state and
replay guarantees. Disable consumers or revert the new routes while retaining
data, then use a separately reviewed forward corrective migration. New profile
columns introduced later need an explicit grants review because broad profile
writes are intentionally no longer inherited.

## Testing and actual verification

Tests require no live Gemini, OAuth flow, hosted database credentials, or
production writes. Temporary test packages are loaded through npm exec rather
than added to production dependencies or the lockfile.

| Coverage | Executed result | Limits |
| --- | --- | --- |
| Application command and Supabase adapter unit tests | 27 passed | Mocked persistence; not evidence of database locking |
| New HTTP route/auth/read tests | 11 passed | Controlled session/client; no live OAuth or PostgREST |
| Combined core/domain/compatibility/application/adapter/RAG contract tests | 99 passed, 0 failed | Includes the 27 new unit tests |
| Combined HTTP/security/display/editor/PWA/media/photo tests | 80 passed, 0 failed | Includes the 11 new route tests; media/photo scripts count as file-level tests |
| Existing offline sync/history/catalog suites | 3 passed, 0 failed | fake-indexeddb plus controlled network |
| All actual migrations 0001–0008 + command SQL integration in PGlite | 19 assertion groups passed | Single-session WASM PostgreSQL; no contention guarantee claimed |
| Native PostgreSQL 17.9 command SQL integration | 24 assertion groups passed | Uses actual 0008 with the extracted production profile schema; full vector migrations are covered separately in PGlite |
| TypeScript | Passed with incremental disabled | `npm run typecheck -- --incremental false` exited 0 |
| Production build | Passed | `npm run build` exited 0; includes the new dynamic command route and all existing routes |

Native tests create an isolated loopback-only PostgreSQL cluster in OS temp,
use three independent connections, stop its server afterward, and retain its
fixture directory for inspection. They do not load .env or accept a hosted DSN.
Full migration compatibility is exercised separately using PGlite + pgvector.

The shared SQL checks verify invalid input and unsupported commands, missing
revision arguments, null versus zero, owner isolation, direct-write protection,
legacy upserts, revision increments/conflicts, exact original-result retrieval,
key reuse, lost-response retries, maximum revisions and missing rows. They
also parse stored canonical profiles with the real Phase 1 schema.

Failure injection covers receipt insertion, before/during profile persistence,
receipt finalization, and deferred commit failure. Every case asserts no
partial profile change and no partial receipt, then verifies the same command
can succeed after the injected failure is removed. Administrative resets are
test-fixture setup only; the client protocol cannot perform them.

The native concurrency cases explicitly observe the second backend waiting on
a PostgreSQL lock before committing/rolling back the first transaction:

1. Competing null-baseline initializers: one applied, one conflict.
2. Different IDs with the same known revision: one applied, one conflict.
3. Same ID and data concurrently: exactly the original result, one increment.
4. Same ID with changed payload: idempotency-key reuse, one increment.
5. Duplicate after the first transaction rolls back: waiting request applies.
6. A PostgreSQL process restart: receipt survives and retry does not reapply.

Reproduction commands from the repository root:

```powershell
node --import tsx --test src/application/commands/profile-command.test.ts src/infrastructure/supabase/profile-command-repository.test.ts
node --test src/app/api/commands/profile/route.test.cjs
npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs
npm exec --yes --package=embedded-postgres@17.9.0-beta.17 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs --native
npm run typecheck -- --incremental false
npm run build
```

The native test package launches a local PostgreSQL executable; if unavailable
on another machine, do not substitute mocked concurrency tests or claim its
checks ran. PGlite alone is insufficient for that claim.

## Known limitations and affected existing functionality

- Pilot coverage is display-name patches only. Other personal, training,
  goals, and constraint writes require their own validated commands.
- The new overlay is intentionally not hydrated into current React/Dexie
  consumers. There is no visual change or legacy profile cutover.
- Legacy defaults/original data remain legacy. They are neither silently
  converted to confirmed Phase 1 facts nor copied into receipts.
- Existing preferences and other legacy/domain mutations retain their current
  behavior, including their pre-existing concurrency limitations.
- Database superusers and trusted administrators can alter state outside the
  protocol; the guarantee covers supported authenticated command execution.
- Hosted Supabase/PostgREST, browser OAuth, and manual end-to-end UI behavior
  were not exercised. Native SQL and controlled HTTP tests are distinct from
  a hosted deployment smoke test.
- No command-specific distributed rate limit, retention job, outbox,
  background sync, conflict UI, or automatic retry has been introduced.
- Test fixtures are retained under OS temp; test server processes are stopped.

## Phase 2B handoff (recommendations only)

1. Require review/approval before starting Phase 2B. Apply and verify 0008
   separately under explicit deployment authorization.
2. Persist one stable command ID, type/version, normalized payload,
   expectedRevision and createdAt before attempting transport. Never generate
   a replacement ID merely because a response was lost.
3. Bind every local queue item and acknowledgement to the authenticated owner.
   Never send or apply one account's commands under another account's session.
4. Load canonical state through the read boundary. Preserve explicit null
   until a successful initialization receipt establishes revision 1.
5. Acknowledge only the matching committed receipt. Retrieve by command ID or
   retry the exact command when a transport/commit outcome is uncertain.
6. Treat durable conflicts as final for that ID. A reviewed rebase/merge is a
   new command with a new ID and newly observed revision, not silent overwrite.
7. Design queue ordering, local transactions, backoff and terminal/error states
   separately; no Dexie queue redesign has been performed here.
8. Resolve canonical-overlay/legacy-writer cutover and explicit compatibility
   import before claiming whole-profile synchronization or adding more fields.
9. Preserve receipt retention across permitted offline replay windows.
10. Keep native contention and transaction failure tests as regression gates
    when adding additional command operations.

## Files delivered

All delivered files are new. No tracked pre-existing source, dependency, UI,
Dexie, or previously applied migration file was modified or removed.

- `docs/architecture/PHASE_2A_COMMAND_PROTOCOL.md`
- `src/application/commands/index.ts`
- `src/application/commands/profile-command.ts`
- `src/application/commands/profile-command.test.ts`
- `src/infrastructure/supabase/profile-command-repository.ts`
- `src/infrastructure/supabase/profile-command-repository.test.ts`
- `src/infrastructure/supabase/profile-command-reads.ts`
- `src/app/api/commands/profile/route.ts`
- `src/app/api/commands/profile/route.test.cjs`
- `src/lib/supabase/phase2a-command.test.cjs`
- `supabase/migrations/0008_phase2a_command_protocol.sql`
