# Phase 2B: durable outbox synchronization

Status: implemented locally. The existing Phase 2A command contract is used without server protocol changes. Migration `0008` is still not confirmed on hosted Supabase, and no hosted migration or production endpoint was exercised.

## 1. Outbox architecture

Phase 2B extends the existing Dexie `sync_queue`; it does not create a second queue. Workout sets, daily tracker changes, and profile display-name commands share the same durable table and worker. The profile pilot remains limited to `profile.update-display-name`.

```mermaid
flowchart LR
  UI[Existing AppProvider updateProfile] --> TX[Dexie transaction]
  TX --> P[profiles local row]
  TX --> Q[sync_queue profile command]
  Q --> W[Existing online sync worker]
  W --> API[POST /api/commands/profile]
  API --> RPC[Phase 2A atomic command RPC]
  RPC --> R[Durable command receipt]
  R --> W
  W --> ACK[Dexie synced state and canonical revision]
```

The Phase 2A contract explicitly equates `MutationId` with `commandId`, so a profile queue item's `client_mutation_id` is the command ID. `receipt_id` stores the separate server `receiptId`. A queue row's auto-incrementing Dexie key remains local storage identity.

## 2. Dexie schema and upgrade behavior

Dexie version 6 adds `command_type` and an owner/status index to `sync_queue`. Existing records are retained. The upgrade maps old `syncing` and `failed` records to `retry_wait`, since a send may have completed before the prior worker stopped. Old `blocked` ownerless records become terminal `cancelled` records. Existing profile rows remain readable; optional canonical revision and display-name compatibility metadata are added to the TypeScript record shape without rewriting stored profile data.

Profile command payloads contain the validated Phase 2A envelope, including stable `commandId`, owner, explicit `expectedRevision`, normalized `createdAt`, command type/version, and `{displayName}`. They contain no session credentials. Sync errors store short classifications and safe revision details, not request bodies or profile data.

Synced, conflict, permanent-failure, and cancelled rows are retained for diagnostics and recovery inspection. No queue pruning policy exists yet, so local queue history grows as commands and existing mutations complete.

## 3. State machine

| Current state | Allowed next states | Meaning |
| --- | --- | --- |
| `pending` | `in_flight`, `cancelled` | Durably queued and not yet claimed |
| `in_flight` | `synced`, `retry_wait`, `conflict`, `permanent_failure` | Claimed by a worker with an expiring lease |
| `retry_wait` | `in_flight`, `cancelled` | Transient or authentication failure; due time controls delivery |
| `synced` | none | A matching successful acknowledgment was verified |
| `conflict` | none | Durable revision conflict retained for explicit future resolution |
| `permanent_failure` | none | Invalid command or unusable response retained for inspection |
| `cancelled` | none | Ownerless legacy mutation is kept local and never assigned to a login |

Transitions are checked in the worker. A conflict or permanent failure blocks later mutations for the same entity stream, including later display-name commands, because they depend on the unresolved revision. It does not block unrelated queue records. The current product has no conflict resolution UI; a future resolution must inspect the latest canonical profile and create a new command ID with a newly captured revision.

## 4. Atomic local profile mutation

The display-name path normalizes the existing `AppProfile`, creates and validates a Phase 2A command, and writes the optimistic profile plus queue row in one Dexie `rw` transaction. If either write fails, both roll back. AppProvider publishes the new value only after the transaction commits.

Existing local profile rows with no canonical revision use an explicit `expectedRevision: null`; no revision zero is synthesized. If the server already has a canonical revision, the server returns a durable conflict and the local edit remains stored. Commands queued behind earlier display-name commands use the preceding command's expected next revision and stay behind an unresolved command.

## 5. Worker lifecycle

The existing `registerOnlineSync` hook starts work at application/PWA readiness, after auth events, after a committed local mutation, on `online`, `focus`, and visibility changes. It schedules one timeout for the next due retry or lease expiry; it does not poll continuously. `navigator.onLine` gates attempts but does not establish server reachability.

Before sending, the worker confirms the current Supabase user, matches that user to the outbox owner, checks the current auth generation, and checks its IndexedDB lease. Profile commands include the captured `userId`, which Phase 2A compares with the verified session owner. Account A's pending command therefore cannot be retargeted under account B's cookies.

The worker claims a record transactionally as `in_flight`, with a 45-second expiry and a 10-second lease heartbeat. On the next run, expired claims return to `retry_wait`. Logout leaves records in IndexedDB for their original owner. Ownerless legacy records remain cancelled/local-only.

## 6. Retry and error classification

- Network failures, request timeouts, HTTP 5xx responses, and Phase 2A `persistence_failure` outcomes enter `retry_wait`.
- Retry delay uses capped exponential backoff with jitter. The delay caps at one hour; a valid `Retry-After` can extend it to 24 hours.
- Authentication failures pause without consuming retry attempts. A later auth event makes that owner's command due again.
- Invalid commands, unauthorized owner metadata, and malformed or inconsistent responses become `permanent_failure`.
- A response with a validated conflict receipt becomes `conflict`.
- A successful response becomes `synced` only after validating the Phase 2A result and receipt identity, owner, command ID/type/time, `applied` outcome, and expected resulting revision.

Every retry reuses the exact stored command ID, timestamp, payload, and expected revision. A lost HTTP response is treated as unconfirmed; retrying the same command allows Phase 2A to return the original receipt without applying the effect twice.

## 7. Revision conflicts and reconciliation

Phase 2A's conflict receipt and expected/current revision details are retained on the queue row. The worker does not rebase the command, overwrite newer remote data, or mark it synced. The optimistic local display name stays available in the profile row.

When the existing profile hydration runs online, it requests the Phase 2A canonical profile. A valid canonical profile supplies its revision and known display name; the legacy read path remains the fallback if the endpoint is unavailable or the hosted migration is not deployed. A pending local display-name command is protected from legacy hydration replacing it. After a successful receipt, the local canonical revision advances from the receipt.

This phase reconciles the canonical profile revision and display-name field only. It does not add generic pull synchronization for plans, workouts, nutrition, or other profile fields.

## 8. Idempotency integration

Phase 2A reserves a receipt under `(authenticated owner, commandId)` and applies the profile patch and receipt in one database transaction. Phase 2B stores the command ID before sending and verifies the returned receipt. A successful command advances the local canonical revision to the receipt's `resultingRevision`; an accepted rejection remains durable and is not retried as a new command.

## 9. Authentication and account isolation

Queue rows are indexed and queried by owner. The worker only selects rows for the currently authenticated owner, verifies the session with `auth.getUser()`, and checks ownership again before and after delivery. No token or password is copied into the outbox. Separate local profile records remain keyed by user ID, and logout does not delete them.

On shared browsers, pending rows stay attached to their original account. They wait until that account signs in again. A current session for a different user cannot send or view the other owner's queued profile mutation through the provider's current-profile path.

## 10. Multiple-tab guarantees and limits

The worker uses Web Locks where available and an atomic IndexedDB lease as the fallback. Each claimed row also has an expiry, so a suspended or closed tab does not leave an item permanently in flight. The lease simulation test shows that concurrent claim attempts admit one active tab and that an expired lease can be reacquired.

No real browser multi-tab test was run. A suspended tab can outlive its lease and duplicate an HTTP delivery after another tab recovers the command. Phase 2A idempotency is the final protection against duplicate business effects.

## 11. Profile pilot workflow

1. A caller uses the existing `AppProvider.updateProfile({ display_name })` path.
2. The profile and profile command are committed atomically; the UI receives the local value after commit.
3. The existing worker sends the stored command to `/api/commands/profile` with the same ID on every retry.
4. The route validates the current session and Phase 2A command contract; the database owns the revision check and receipt.
5. The worker validates the receipt and records `synced`, `receipt_id`, and the resulting canonical revision.
6. A timeout or lost response retries the same command. A revision conflict is retained and blocks dependent profile commands.

The current UI has no display-name edit control. This phase adds no visual control. The application provider path and full local-to-mocked-endpoint lifecycle are tested directly.

## 12. Tests and verification level

The repository uses hand-run Node tests with `fake-indexeddb`, `tsx`, controlled auth, and mocked HTTP/route behavior. Tests added for this phase cover Dexie transaction rollback, local value/outbox persistence across reopen, stable command IDs, receipt acknowledgment, retry after a lost response, conflict preservation, unrelated queue progress, account switching, auth recovery, malformed responses, invalid transitions, abandoned in-flight recovery, and concurrent IndexedDB lease acquisition.

These are IndexedDB integration tests with a mocked command endpoint. They are not real browser multi-tab tests or hosted Supabase API tests. The Phase 2A migration test uses local PGlite/PostgreSQL fixtures; it verifies the checked-in migrations and RPC behavior in that harness, not the live project.

Run the focused tests with:

```powershell
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/profile-outbox.test.cjs
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/sync-engine.test.cjs
npm exec --yes --package=@electric-sql/pglite@0.6.3 --package=@electric-sql/pglite-pgvector@0.1.3 -- node --import tsx src/lib/supabase/phase2a-command.test.cjs
```

The first two use fake IndexedDB and mocks. The third runs local migration/RPC checks and does not contact hosted Supabase.

## 13. Production prerequisites

Migration `0008_phase2a_command_protocol.sql` must be reviewed and applied to the target Supabase project before deploying clients that use the profile command endpoint. The repository's hosted migration status is unconfirmed. No `supabase db push --remote`, production migration, hosted write, or production endpoint smoke test was run. Deployment must keep the existing RLS, owner checks, restricted profile column grants, and command receipt retention intact.

## 14. Known limitations

- The display-name pilot has no current interactive editor in the UI.
- The server canonical overlay remains separate from the legacy profile columns. The legacy snapshot writer preserves its prior display name after a canonical command so it cannot become a second write path for that field.
- A locally unknown baseline uses explicit null. If the server is already initialized, the command safely conflicts and waits for future resolution.
- Conflicts and permanent failures need a future inspection and resolution flow. Dependent profile edits stay queued behind them.
- Queue rows are retained without compaction. A reviewed retention strategy will be needed as command and workout/tracker history grows.
- Hosted Supabase and real browser multi-tab behavior were not verified.

## Phase 3 handoff

Phase 3 can reuse the owner-scoped outbox, claim lease, retry scheduler, diagnostics, and verified-receipt acknowledgment. Each future domain operation still needs its own strict command schema, expected revision source, atomic server contract, idempotency semantics, local optimistic mutation transaction, and conflict policy. Training eligibility work must remain outside this profile pilot until its own domain rules and server command boundary are designed.
