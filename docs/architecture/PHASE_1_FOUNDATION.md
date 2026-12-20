# Phase 1: core contracts and profile foundation

The approved direction is a modular monolith in the existing Next.js project.
The new domain code is an additive foundation, with no production cutover.

```mermaid
flowchart LR
  C[Core contracts] --> G[Goals and constraints]
  C --> P[Profile]
  G --> P
  C --> L[Legacy profile compatibility]
  P --> L
  S[Stored legacy data passed by caller] --> L
  L --> R[Profile plus preserved source and diagnostics]
```

Arrows show contract composition/data flow. Production React components,
authentication, Supabase, Dexie, service worker, and AI endpoints keep their
existing paths. No migration, sync protocol, UI change, or future fitness engine
is implemented. No dependencies are added.

## Repository assessment before implementation

| Source | Verified shape/behavior | Consequence |
| --- | --- | --- |
| `src/lib/app/types.ts` | Flat `AppProfile`; default age 28, 175 cm, 75 kg, adult, muscle gain, 3 days/week, Arabic | Preset values are not evidence of deliberate user input. |
| `src/components/onboarding/OnboardingWizard.tsx` | Draft starts with age 30 and preset measurements; steps save the full profile patch | Completed onboarding does not prove every field was confirmed individually. |
| `src/components/app/AppProvider.tsx` | Cleans/fills profiles, repairs youth role/goal/frequency, forces Arabic/dark, syncs a complete preferences snapshot | New compatibility parsing must not reuse this lossy repair function or change it during Phase 1. |
| `src/lib/offline/db.ts` / `ProfileRecord` | Dexie `{ id, profile, dirty }`; no entity revision or measurement date | Owner mismatch must be rejected. Dirty state is not a revision. |
| Supabase migrations 0001 and 0003 | `profiles` owner, display name, preferred language, weight units kg/lb, high contrast, arbitrary object `preferences` | These are overlapping sources. A weight preference does not prove a whole measurement system preference. |
| `src/app/auth/callback/route.ts` | OAuth creates identity/display/avatar; other values can remain SQL defaults | SQL language/unit defaults are not confirmed personal choices. |
| `medical_profiles`, `health_conditions` | Owner-editable reported restrictions, notes, labels/status; no clinician-verification evidence | Table naming does not establish a medically verified fact. |
| `src/lib/app/plan-editor.ts` | Mapper inserts beginner, unspecified sex, 45 minutes, empty equipment | These request defaults must not enter the new model as actual user information. |
| `src/components/workout/WorkoutSession.tsx` | Separately supplies beginner and fallback body measurements | Existing execution behavior remains outside this phase. |
| `src/lib/ai/schemas.ts` | Separate profile DTO with narrower experience/goals and condition/red-flag fields | Not a persisted product profile or a safe substitute for one. |
| `src/lib/supabase/{client,server}.ts` | Unparameterized clients; no generated Database type file found | New contracts are not asserted to be generated database types. |
| Authentication/RLS | Session adapters establish user identity; stored IDs are ownership checks only | Branding/parsing an ID is never authorization. |

The old models remain available to their existing consumers: onboarding, the
dashboard, editor, workout screen, coach context, profile sync, and display
preferences. None imports the new foundation in this phase.

## Implemented contract groups

- Branded UUID identities for users/entities/plans/sessions/mutations; catalog
  slugs for exercises. No IDs are generated or guessed during legacy import.
- Finite canonical quantities: kg, m, s, kcal, ml; integer repetition/set counts.
  Unit conversion is explicit, without display rounding or numeric coercion.
- Structured domain results for invalid input, missing information, conflict,
  unsupported operations, and unexpected failures.
- Safe integer revisions with compare/expected-revision checks. These do not
  implement atomic persistence or optimistic concurrency by themselves.
- Calendar dates and offset-qualified instants, independent of the system clock.
- Validated partial profiles with explicit unknowns, source provenance, actual
  training experience/environment/availability, ranked goals, and constraints.

See `src/core/contracts/README.md`, `src/domains/profile/README.md`, and the
legacy compatibility README for exact API and mapping details.

## Deliberate remaining limitations

Legacy values cannot be established as measured, individually confirmed, or
clinician-verified from the available schema. Originals and diagnostics must be
reviewed before any future migration. No import establishes an entity revision.
Old profile fields/defaults and direct writes still operate in production.

This phase has no persistence writer or compatibility projection. Future
cutover needs the approved Phase 2 revision/idempotency/ownership protocol and a
strategy for old clients replacing whole preferences objects. New fields must
not be placed under those writers without protection.

Representation bounds are not medical policy. Clinical verification, numerical
training/nutrition limits, eligibility, and action permissions remain future
domain responsibilities. Professional record references are source metadata,
not independently verified evidence.

No additional implementation phase is authorized by completion of this one.
