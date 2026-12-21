# Phase 3 pre-implementation audit

Audit completed against Phase 2B commit 846f386 before Phase 3 implementation.

## Catalog structure and quality

The bundled exercises-full.json and generated exercises-index.json each contain 886 records with 886 unique slugs: 880 free-exercise-db records and six retained IronPulse-curated records without an exact upstream match. Slug is the stable bundled identity; records have no canonical id. Supabase rows have UUID IDs and are joined to bundled metadata by slug, then normalized English name, in src/lib/app/plan-generation.ts. Dexie defaults local IDs to slugs while preserving remote IDs and log references.

public/exercises/manifest.json has 1,746 local image entries. 873 records have two associated images and 13 have no photos. scripts/media/fetch-exercises.ts --verify checks paths, associations, and hashes; src/lib/offline/exercise-catalog.test.cjs tests seeding and reference preservation.

| Field | Verified coverage | Quality limit |
| --- | --- | --- |
| Names, slug, primary muscle, pattern, category, difficulty | 886/886 | Values have mixed source quality |
| Equipment | 882/886 populated; 77 use unspecified | Raw vocabulary, not normalized inventory |
| Secondary muscles | Empty for 304 | Empty does not mean none |
| Contraindication tags | Nonempty for 452; empty for 434 upstream | Upstream tags are generated heuristics, not medical contraindications |
| Safe alternatives | 441 upstream rows plus all six curated rows | Generated links do not establish movement equivalence or safety |
| Movement pattern | Present for all rows | 880 upstream values are generated from name/category/muscle heuristics |
| Unilateral/bilateral | No field | Cannot be inferred |
| Images | 1,746 | 13 records intentionally have none |

The original 60 authored movements were reviewed for internal consistency, not clinical validation. Expanded upstream records have not received individual review. Load coefficients are placeholders requiring calibration. Metadata labels are not medical clearance.

## Existing eligibility and filtering

Rules are split across these paths:

- src/lib/app/plan-generation.ts::eligibleForProfile checks difficulty, equipment, contraindication strings, the AI eligibility helper, age/role, and a high blood pressure hold/pattern rule. Equipment is checked only when the array is nonempty, so [] means unrestricted inventory.
- src/lib/ai/loads.ts::isEligibleExercise checks exact injury tags, beginner/advanced, youth, and senior; estimateStartingLoad has separate calibration behavior.
- src/components/workout/WorkoutSession.tsx::eligibleAlternative adds another high blood pressure check and only accepts safe_alternatives edges.
- src/lib/ai/validate.ts::parseRoutineResponse has another eligibility and prescription validator, but no production route was found calling it. The active generation route has separate rules.

These paths lack a shared unknown-data model. Empty inventory, inferred catalog tags, and missing restriction reports can be treated as positive compatibility.

## Plan generation

OnboardingWizard.tsx posts PlanInput to /api/ai/generate-plan. The route validates input and some red-flag phrases, reads active Supabase exercises, filters via eligibleForProfile, adds starting-load suggestions, and sends candidates and RAG evidence to Gemini. It then validates generatedPlan and runs inline checks for IDs, day count, duplicate IDs, rep order, minimum reps, set limits, youth rest, and high-blood-pressure sets. It enriches the draft from the bundled catalog.

Prompt rules, schema bounds, candidate filtering, and output rules overlap without one policy/result contract. Session duration reaches the model, but there is no duration estimator or deterministic duration check. The separate src/lib/ai/prompts.ts and validate.ts routine pipeline has no live route use.

## Preview, editor, substitutions

PlanEditor.tsx serves onboarding draft review and dashboard editing. editablePlan checks structure and numeric bounds but does not validate whole-plan eligibility. src/lib/app/save-plan.ts repeats structural parsing before save and resolves substitution slugs to remote IDs.

src/lib/app/plan-editor.ts builds PlanInput from legacy AppProfile and inserts experience=beginner, equipment=[], and duration=45. eligibleCatalog calls the app filter. alternatives selects unused same-primary-muscle exercises without considering pattern, role, or explaining differences. editorLimits duplicates generation limits.

WorkoutSession.tsx has another substitution path using safe_alternatives and eligibleAlternative; it stores selected slugs in localStorage and applies loads/reps during workout rendering. The shared substitution decision can be integrated while leaving workout execution state out of Phase 3.

## Profile and constraints

Phase 1 contracts in src/domains/profile and src/domains/goals-constraints/models.ts are suitable pure inputs. They preserve known values with provenance and explicit unknown reasons; experience; bodyweight-only vs gym with unknown/null inventory vs explicit inventory; availability; and reported constraints by kind/status/evidence. A professional-record reference is not verified medical clearance.

Current AppProfile and cleanProfile defaults are legacy UI values. The compatibility adapter treats legacy defaults as ambiguous. Phase 2A's canonical overlay only writes display name, leaving other fields unknown. PlanInput has explicit submitted metrics and equipment, but its API schema defaults omitted values. Medical notes and stored restriction text have no structured catalog mapping. Adapters must distinguish explicit user input from defaults; unknown data stays unknown. A relevant limitation with insufficient exercise metadata returns needs_review. No result is medical clearance.

## Persistence, compatibility, tests

Plans are flexible WorkoutPlanRecord.plan JSON in Supabase and Dexie. Exercise references can be UUIDs or slugs. Editor schemas use passthrough to preserve citations and extra metadata. Validation should adapt existing JSON without stripping fields or silently mutating it. No database migration is needed; Phase 2A/2B auth, profile commands, and sync remain unchanged.

Existing tests: src/lib/app/plan-editor.test.cjs; src/lib/offline/exercise-catalog.test.cjs; src/app/api/ai/_lib/api-security.test.cjs. No dedicated tests were found for src/lib/ai/loads.ts, src/lib/ai/validate.ts, or WorkoutSession substitution. Phase 1, 2A, and 2B suites remain regression requirements.

## Proposed architecture and files

Create pure domain modules under src/domains/training/:

- contracts.ts: normalized exercise metadata with quality/provenance, Phase 1 known/unknown training context, eligibility, plan issues, and substitution results.
- eligibility.ts: sole evaluator returning eligible/ineligible/needs_review with stable reason codes; compare explicit inventory and structured constraints.
- plan-validation.ts: pure session/weekly validator with explicit configurable product bounds; report without mutating.
- substitution.ts: invoke the same evaluator for every candidate, rank eligible candidates with documented factors and stable slug tie-breaking, and separate review candidates.
- index.ts, README.md, and pure domain tests.

Create application adapters under src/application/training/ to normalize bundled metadata, join active Supabase IDs by preserved slug, project only explicit request/profile facts, and adapt existing plan JSON to engine contracts.

Integrate through src/app/api/ai/generate-plan/route.ts, src/lib/app/plan-generation.ts, src/lib/ai/loads.ts, src/lib/app/plan-editor.ts, src/components/plan/PlanEditor.tsx, src/lib/app/save-plan.ts, and the substitution selection portion of src/components/workout/WorkoutSession.tsx. Keep load calculation separate from eligibility. Extend plan-editor and API tests and add domain/adapter/integration tests. Document the engine in docs/architecture/PHASE_3_TRAINING_ENGINE.md; update the roadmap after verification.

## Compatibility risks and decisions

Unknown persisted equipment must not mean all equipment. The catalog's generated patterns, upstream restrictions, and alternatives need provenance and review outcomes. The legacy profile cannot be treated as confirmed; explicit generation input can be projected while persisted values stay unknown. Alternative links may suggest candidates but cannot bypass shared evaluation. Slug is the domain identity, with UUID resolution at adapters. Keep unknown plan JSON properties. No critical decision is blocked; uncertainty remains visible.
