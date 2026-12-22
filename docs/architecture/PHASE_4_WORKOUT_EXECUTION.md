# Phase 4: Durable workout execution

Phase 4 separates a workout plan from the training session that records what
the user actually performed. The execution domain is pure TypeScript and does
not depend on React, Dexie, Supabase, or network state.

## Session contracts and identity

`WorkoutPrescriptionSnapshot` is a versioned (`schemaVersion: 1`) immutable
copy of the selected day. It contains the source plan identity and revision
timestamp when available, title, day number, stable exercise execution IDs,
prescribed sets, repetition or duration bounds, rest, load units, and the
minimum bilingual exercise metadata needed to interpret history. Media remains
in the catalog and is never copied into a session.

`WorkoutSessionState` has its own UUID, owner, revision, timestamps, status,
exercise state, and stable set IDs. The application creates the UUID once and
stores the session, snapshot, create operation, and outbox row in one Dexie
transaction. Reopening the same owner/plan/day reuses the unfinished local or
remote session, including when localStorage is unavailable.

## State machine and execution

The allowed lifecycle is `active -> paused -> active`, `active|paused ->
completed`, and `active|paused -> cancelled`. Completed and cancelled sessions
are terminal. Set completion and edits preserve set identity, validate the
declared repetitions/seconds unit and explicit load unit, and keep actual
performance separate from prescription. Exercises can be skipped or replaced
before logged sets; skipped state and reasons remain visible in the record.

## Operations and undo

Every change has an operation UUID, session and owner IDs, schema version,
creation instant, expected revision, operation type, and payload. The pure
engine returns the next materialized state plus an auditable operation record.
Dexie writes the state, operation, and existing shared sync queue atomically.
Duplicate operation IDs are idempotent at the server receipt and local create
path, so retries do not duplicate sets or transitions.

Undo is a compensating `operation.undo` operation. It names the exact target,
stores the original inverse, and succeeds only while that target is still the
latest change to its entity. A superseded, already undone, terminal, or
unavailable target returns an explicit failure; the original operation remains
auditable.

## Local persistence and recovery

Dexie version 7 adds `workout_sessions` and `workout_session_operations`; the
version 8 additive upgrade corrects operation indexes without clearing older
records. Existing plans, logs, profiles, and profile outbox rows are retained.
Session and queue writes use a single transaction, so reloads and crashes find
either the complete local change or neither. Rows are owner-filtered, and
logout leaves pending records intact rather than assigning them to a later
account.

## Synchronization and conflicts

Phase 4 extends the existing lease-based FIFO sync engine with the
`workout_session_operation` kind. It sends the original operation UUID and the
domain-produced next state to the revision-checked `apply_workout_session_operation`
RPC. The RPC derives ownership from `auth.uid()`, stores a durable operation
receipt, rejects stale revisions, and returns the canonical state. Lost
responses are safe to retry. A conflict leaves both the optimistic local state
and the returned remote state in an explicit conflict record; it is never
silently last-write-wins.

Migration `0009_phase4_workout_execution.sql` creates owner-scoped session and
operation tables, indexes, read-only RLS policies, and the idempotent RPC. It
has **not** been applied to hosted Supabase. Remote synchronization is therefore
ready for controlled deployment and testing, not claimed as production
verified. The RPC validates ownership, identity, schema, status, revision and
operation receipt boundaries; the detailed transition engine remains the pure
TypeScript authority and the RPC currently accepts the client-produced
materialized result after those boundary checks. A future hardening pass should
replay the operation server-side before enabling untrusted clients broadly.

## UI and crash behavior

`WorkoutSession.tsx` now consumes the application service for start/recovery,
set completion, stable-ID edits, compensating undo, pause/resume, and explicit
completion. Existing visual design, rest timer, plan substitution, and owner
checks remain. UI feedback follows successful local persistence; remote sync is
background work. An unfinished session is recoverable after reload, offline
operation, lost response, or device restart.

## Testing and limitations

Domain tests cover snapshot validation, identity stability, transitions, unit
validation, set editing, skip/replacement, idempotent service persistence, and
undo conflicts. The CJS service test runs with the same temporary
`fake-indexeddb`/`tsx` harness as the existing offline tests and covers atomic
creation, compensating undo, and account isolation. Existing Phase 1–3 and
offline sync regressions remain unchanged. No browser automation or hosted
Supabase migration was run in this phase.

Future phases should add a controlled Postgres/PGlite replay test, server-side
operation replay, conflict-resolution UI, and cross-device browser coverage.
