# Phase 3: deterministic training and exercise eligibility

Status: implemented and verified as a separate phase. Phase 2B is committed as `846f386`. This phase does not add or apply a database migration.

## Purpose and boundaries

Phase 3 centralizes exercise screening, prescription validation, and substitution ranking in a pure domain engine. AI text is still useful for evidence-based plan composition, but the model does not decide whether an exercise reference, profile constraint, equipment fact, or prescription passes deterministic checks. The engine is a planning aid; `eligible` is not medical clearance or a safety guarantee.

No server or database write occurs during AI plan generation. Generation still returns an in-memory draft. Plan confirmation keeps the existing online Supabase save path. Workout-set mutation and sync remain Phase 2B behavior.

## Architecture map

```mermaid
flowchart LR
  Input[Plan request and legacy profile] --> Adapter[application/training adapters]
  Catalog[Supabase candidate rows and bundled metadata] --> Adapter
  Adapter --> Context[Known/unknown context and metadata quality]
  Context --> Eligibility[domains/training eligibility]
  Context --> Validate[domains/training plan validation]
  Context --> Substitute[domains/training substitution ranking]
  Eligibility --> Filter[AI candidate filtering]
  Filter --> Gemini[Gemini plan composition]
  Gemini --> Validate
  Validate --> Preview[Validated draft plus review reasons]
  Validate --> Editor[PlanEditor and savePlan]
  Substitute --> Editor
  Substitute --> Workout[WorkoutSession]
```

The domain package has no React, Supabase, IndexedDB, network, or AI dependencies. `src/application/training/adapters.ts` is the compatibility boundary for PlanInput, stored plan JSON, the bundled catalog, Supabase candidates, and the legacy workout profile. Existing JSON fields survive editor parsing through passthrough schemas.

## Module responsibilities

| File | Responsibility |
| --- | --- |
| `src/domains/training/contracts.ts` | Metadata quality, known/unknown user context, normalized exercise and plan contracts, stable issues and configurable product policy. |
| `src/domains/training/eligibility.ts` | Single deterministic evaluator for equipment, reported restrictions, experience, age/role, youth suitability, and the high-blood-pressure hold/pattern screen. |
| `src/domains/training/plan-validation.ts` | Session count/day, duplicate identity, catalog reference, eligibility, and prescription validation. Review issues remain visible and nonblocking; hard failures block saving. |
| `src/domains/training/substitution.ts` | Same evaluator applied to every candidate; eligible and review-only lists are separately ranked by movement intent, then stable slug. |
| `src/application/training/adapters.ts` | Input presence handling, catalog provenance, legacy stored context and workout restriction overlay, and lossless editable-plan projection. |
| `src/lib/app/plan-generation.ts` | Catalog joining and the single eligibility bridge used before AI generation. Load estimation stays separate from eligibility. |
| `src/app/api/ai/generate-plan/route.ts` | Input/context construction, filtered candidates, model composition and deterministic output validation before draft response. |
| `src/lib/app/plan-editor.ts`, `PlanEditor.tsx`, `save-plan.ts` | Shared substitution result, editor bounds and whole-plan validation before save; UUID/slug resolution remains at the persistence boundary. |
| `src/lib/ai/loads.ts` | Existing load estimate plus a compatibility boolean adapter around the shared evaluator. |
| `src/components/workout/WorkoutSession.tsx` | Shared per-slot substitution results, filtered selectable alternatives, and existing local session swap state. |

## Context and metadata semantics

Profile fields preserve provenance and unknown states. In the request, absent experience, family role, injury report, medical notes, or frequency is distinguished from an explicitly submitted value. Omitted equipment remains unknown; an empty array is not treated as access to all equipment. An explicit inventory is normalized and compared with normalized catalog requirements. A gym label without inventory does not grant every machine or free weight.

Exercise fields carry `source`, `curated`, `inferred`, or `unknown` quality. Missing and empty restriction tags do not prove that a movement is clear. Inferred restriction metadata with an active reported constraint requires review. Unknown catalog rows retain identity but do not gain invented movement facts. Remote UUIDs remain accepted at the adapter boundary; bundled slug is the stable catalog identity.

Workout substitutions use the context stored with the generated plan and overlay newly present legacy-profile restrictions with `legacy_import` provenance. This can make a candidate review-only; it does not turn legacy data into a confirmed fact. Old plans without a saved context remain unknown and may have no immediately selectable alternatives until their context is confirmed.

## Validation and substitution behavior

The initial product bounds are configurable, not medical limits: 1–8 sets, 1–50 repetitions/seconds, 15–300 seconds rest, up to 12 exercises per session and 7 sessions per week. Generation additionally requires its requested session count and unique session weekdays. Youth and senior bounds remain policy values. Beginner prescriptions use a six-repetition minimum. A reported high-blood-pressure constraint blocks static hold/timed or selected trunk-pattern exercises and limits each exercise to three sets, preserving the legacy planner guardrail.

Substitution intent ranking uses known primary muscle (16 points), movement pattern (8), role (4), and category (2). These are ordering points, not safety or similarity probabilities. Every candidate still passes through the shared evaluator. Review-only candidates are presented separately; selection requires an eligible result. Generation and replacement load estimates use the same context as validation; unknown or legacy/unconfirmed facts produce a calibration placeholder. Replacement slugs remain available for later remote-ID resolution.

Plan generation treats `needs_review` as a surfaced draft condition but rejects hard domain errors. The output validator checks session count, weekdays, repetitions/unit, set/rest bounds, duplicate references, and every exercise's eligibility. The draft stores the structured context and validation result so the editor applies the same rules. Save revalidates independently before making the existing authenticated Supabase mutation.

## Verification

Focused Phase 3 tests cover domain eligibility, unknown inventory and provenance, substitutions, plan validation, blood-pressure bounds, generation frequency, adapters, plan editing, and API output validation. Phase 1, 2A, 2B, and existing app/offline suites remain regression checks. The repository has no `lint` script; typecheck and build are the configured static checks.

Checks are local only. Hosted Supabase is not contacted by the migration tests. Migration `0008_phase2a_command_protocol.sql` is not applied by Phase 3 and remains outside this work.

## Known limitations

- Catalog restriction and movement-pattern metadata includes inferred upstream values; recommendations can therefore require review and the source data is not medical validation.
- Session duration and weekly muscle-volume limits are not deterministically estimated because the current editable plan does not contain a reviewed duration or volume model.
- A `needs_review` plan can still be saved after its review reasons are shown. The current editor explains missing profile/catalog facts but has no workflow to enrich the source data.
- Existing workout substitution choices remain local to that workout session. Phase 3 does not persist a changed plan or add a database command.
- No dedicated browser test exercises the React workout dialog. Domain tests plus production build cover the current implementation; real-device behavior remains unverified.
