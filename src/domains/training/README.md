# Training domain

This package contains pure functions for exercise screening, plan validation and exercise substitution. It accepts normalized profile and catalog data; it does not read application state, mutate inputs, diagnose a condition or provide clinical clearance.

## Metadata and eligibility

Every exercise fact carries provenance quality: `source`, `curated`, `inferred` or `unknown`. Inferred equipment requirements, restriction tags and youth suitability require review; inferred restriction lists require review whenever there is an active or managed reported constraint, even if no listed tag matches. Unknown restriction metadata also requires review when a reported constraint needs that metadata. An empty restriction-tag list requires review for a reported constraint; absence of tags does not establish clearance. Resolved constraints are ignored. An active constraint that cannot be mapped to one of the catalog's screening tags requires review instead of being treated as a match or as clearance.

Environment is explicit. `bodyweight_only` permits exercises whose required-equipment metadata is explicitly empty. `full_gym` and `home_gym` with `equipment: null` have unknown inventory; they do not imply access to all equipment. A known inventory is checked against each exercise's required equipment. An unknown profile environment requires review.

Age and family role are supplied as Phase 1 `ProfileField`s. Unknown or unconfirmed values cause review. The current product policy excludes known advanced movements for profiles marked senior or age 65 and above. Youth exercise screening requires trusted `youthSuitability: bodyweight_technique_only`; an unknown or inferred value requires review, and a trusted `requires_calibration` or `not_suitable` value is ineligible. These are product rules, not medical limits.

`evaluateExerciseEligibility` returns `eligible`, `ineligible` or `needs_review`, with stable reason codes and missing-input keys. An `eligible` result means only that this domain found no listed blocker in the supplied catalog/profile facts; it is not medical advice or a safety guarantee.

## Plan validation

`validateTrainingPlan` validates unique IDs, weekdays and availability, exercise references, exercise eligibility and prescription structure. If `daysPerWeek` is known, the plan must contain exactly that many sessions. A caller may also pass an effective `expectedSessionsPerWeek` when it has a request-scoped frequency but the profile field is unknown. An explicit weekday list rejects sessions placed on unavailable days.

The default policy is an initial product bound: 1–8 sets, 1–50 repetitions or seconds, 15–300 seconds rest, at most 12 exercises per session and 7 sessions per week. Beginner prescriptions start at 6 repetitions. Youth defaults are at most 3 weekly sessions, 3 sets per exercise, 6–15 repetitions and 60 seconds rest. Senior defaults are at most 3 sets and at least 6 repetitions. Reported high blood pressure blocks timed holds and selected trunk patterns and limits an exercise to 3 sets. These values are configurable through `PlanValidationPolicy`; they are product bounds, not medical limits. Review issues do not block saving (`canSave` remains true), while blocking structural or eligibility errors do.

## Substitutions

`findExerciseSubstitutions` evaluates every alternative with the same eligibility function used by plan validation. Callers can exclude exercises already in the session by slug or catalog ID. It returns eligible recommendations and needs-review suggestions in separate lists and counts ineligible exclusions. Candidates receive 16 points for a known primary-muscle match, 8 for movement pattern, 4 for role and 2 for category. Unknown metadata earns no points and is reported in `differences`. Each list sorts by descending points then ascending slug, so ties are deterministic. The optional limit applies separately to each list.
