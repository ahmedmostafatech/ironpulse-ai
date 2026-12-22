# Workout session domain

The session is an execution record with its own UUID and lifecycle, separate from the editable plan. A versioned prescription snapshot is created once and remains unchanged. Session state records actual set performance, skipped exercises, replacements and an explicit revision.

`applyWorkoutSessionOperation` is pure. It rejects invalid transitions, stale revisions, malformed measurements, duplicate set completion and superseded undo targets. Each reversible operation stores a scoped inverse; undo targets the exact operation and only succeeds while that operation remains the latest change to its entity. Completing/cancelling a session is terminal. Set and exercise operations are accepted only while active.

This domain does not know about React, browser persistence, Supabase, network delivery, clocks or UUID generation. Callers supply IDs and timestamps. A successful eligibility decision elsewhere is not represented as medical clearance here.
