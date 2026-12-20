# Profile, goals, and constraints foundation

This is the Phase 1 model. It is deliberately not connected to the current
application, onboarding, Supabase, Dexie, or Gemini. Existing production readers
and writers remain unchanged. Use `createUserProfile(unknown)` at future input
boundaries and `userProfileSchema` for complete canonical records.

## Ownership and API

- `profile.ts`: identity, revision, personal attributes, canonical profile parsing.
- `fields.ts`: explicit known/unknown values and observation provenance.
- `personalization.ts`: missing/confirmation diagnostics for foundational
  personalization inputs. This checks data completeness, not fitness, medical
  clearance, or suitability of any training or nutrition recommendation.
- `../goals-constraints/models.ts`: experience, equipment environment,
  availability, ranked goals, and reported constraints. Profile composes these
  contracts; goals/constraints do not depend on Profile or application storage.
- `../../compatibility/legacy-profile`: the only interpretation boundary for
  legacy stored profiles. It preserves original source data and diagnostics.

`createUserProfile` returns `DomainResult<UserProfile>`. Input values are not
coerced. Malformed enums, numeric strings, nonfinite quantities, unknown keys,
null field objects, and inconsistent supplied age/role return `invalid_input`
with field paths. A partial profile is valid: absent fields become an explicit
`{ status: "unknown", reason: "not_provided" }`.

A known value has this shape:

```text
{ status: "known", value: ..., provenance: {
  source: "user_reported" | "legacy_import",
  recordedOn: "YYYY-MM-DD" | null
} }
```

`known` means a value is available and structurally valid. It does not mean it
is verified. Legacy values require confirmation before the completeness helper
accepts them. `recordedOn` is an observation/report date supplied by the caller;
the domain never invents a timestamp. Record update times are not measurement
dates. Revisions are null until a real persisted revision is known.

## Representation choices

| Attribute | Representation and validation |
| --- | --- |
| Age | Integer years 0–120 and explicit as-of date or null. This is a representation bound, not eligibility for automated advice. No date of birth is collected or inferred. An undated age is incomplete for personalization. |
| Height | Positive metres, at most 3 m; a broad plausibility boundary. No training or clinical conclusion follows from passing it. |
| Body weight | Positive finite kilograms within the core numeric representation bound. No universal healthy-weight range is implied. |
| Language/system | Explicit `ar`/`en` and `metric`/`imperial`, otherwise unknown. Canonical calculation/storage units remain metric in either display system. |
| Timezone | Explicit supported IANA timezone. No Cairo or device-timezone fallback is inserted. |
| Family role | Explicit adult/senior/youth; youth must agree with a supplied under-18 age. Senior role does not imply a diagnosis or enable Senior Mode. |
| Experience | Beginner/intermediate/advanced, or an unknown field. No beginner fallback. |
| Environment | Bodyweight-only; full gym; home gym; custom inventory; or an unknown field. A gym label never implies all equipment. |
| Availability | Weekly frequency 0–7 or null, distinct ISO weekdays (Monday=1) or null, positive duration in seconds up to one day or null, fixed/flexible preference or null. Entirely absent availability stays unknown. |
| Goals | One to six distinct supported goals with distinct priorities 1–6; input ordering is preserved. No goal or priority is invented. |
| Constraints | Explicit reported limitations, injury context, health restrictions, equipment exclusions, or other limitations. `known []` means an explicit empty report; unknown means no report. |

Availability checks reject a weekly frequency greater than the supplied
available weekdays, duplicate weekdays, and fixed-day scheduling without days.
No weekday is inferred from weekly frequency. Explicit zero frequency and an
empty available-day list are valid information; whether a requested future
operation is feasible belongs to that operation.

Equipment keys normalize by trimming, lowercasing, and converting spaces or
underscores to hyphens. Duplicate normalized keys are rejected, rather than
silently removed. Full/home gym inventories may be null (unknown) or an explicit
list, including an empty list. Custom inventory requires at least one key;
bodyweight-only is a separate choice. The vocabulary is not yet a substitute
for catalog eligibility or an assertion that a particular machine is present.

Text normalization trims outer whitespace; it does not translate, rewrite
medical notes, strip Arabic diacritics, change goals, or repair conflicting age
and role. Unknown canonical fields are rejected rather than silently discarded.
The legacy boundary retains unsupported historical fields separately.

## Source and trust boundaries

Constraint evidence distinguishes a user report from a supplied professional
record reference (issuer, reference, date required). A reference is **not**
independent verification, a diagnosis, or medical clearance. There is no
`medically_verified` output or permission to claim verification in this phase.
Authentication and evidence verification must be implemented by future trusted
application adapters; a parsed user ID or provenance object is not authorization.

`assessPersonalizationInputs` checks confirmed age/date, experience, explicit
equipment inventory (or bodyweight-only), frequency, session duration, goals,
and a constraints report. It does not require weight/height for every future
use case, infer missing days, check clinical symptoms, or calculate anything.
Each future operation must define its own additional required inputs and safety
policy. `inputs_present` must never be displayed as “safe to train”.

## Dependencies and next-phase boundary

Only Zod and shared core contracts are used by domain code. There is no storage
interface without an implementing use case, database access, synchronization,
planner, nutrition calculator, readiness score, or AI action layer here. Phase 2
can define concrete profile repository ports alongside its approved transaction
and compatibility contract. Existing application defaults and direct legacy
writes are intentionally not changed by this isolated Phase 1 implementation.

Run the independent tests:

```powershell
node --import tsx --test src/core/contracts/contracts.test.ts src/domains/profile/profile.test.ts src/compatibility/legacy-profile/inspect.test.ts
npm run typecheck -- --incremental false
```
