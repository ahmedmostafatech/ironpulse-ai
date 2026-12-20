# Legacy profile inspection boundary

These pure adapters inspect caller-supplied records. They perform no storage,
authentication, network, synchronization, or production model changes.

The expected owner must come from a trusted application identity context.
Matching a stored UUID is a consistency check, not authorization to read it.

## Entry points

- `inspectLegacyAppProfile(rawProfile, expectedUserId)` accepts the stored flat
  `AppProfile` shape, including its required `user_id`.
- `inspectLegacyDexieProfile(rawRecord, expectedUserId)` accepts
  `{ id, profile, dirty? }`; wrapper and inner ownership must agree.
- `inspectLegacySupabaseProfile(rawBundle, expectedUserId)` accepts
  `{ profile, medicalProfile?, healthConditions? }`. `profile` is the
  `profiles` row, `medicalProfile` is a row or null, and `healthConditions` is
  an array of owner-bound rows. Omission does not assert that a table is empty.

Every function returns `DomainResult<LegacyProfileInspection>`. Successful
inspection contains a validated new profile, structured diagnostics, and a
detached `original` JSON snapshot preserving unsupported and unknown data.
Malformed containers or ownership claims fail; conflicting owners return
`conflict`. Invalid individual profile values become explicitly unknown with
diagnostics, while their originals remain available. No invalid value is
replaced with an application default.

The snapshot can contain private health information. Do not include it in
diagnostic logs. Non-JSON values, cycles, getters, sparse/custom arrays, and
snapshots beyond 64 nesting levels or 20,000 values are rejected rather than
silently truncated or serialized lossily.

## Mapping and uncertainty

| Legacy source | New representation |
| --- | --- |
| `user_id`, Dexie `id` | Validated expected-owner match; no new identity generated |
| `display_name`, `language` | Normalized known fields with legacy provenance |
| `age` | Reported years with unknown `asOf` |
| `height_cm`, `weight_kg` | Metres and kilograms; observation dates unknown |
| `family_role` | Explicit role, unless inconsistent with reported age; no inference from Senior Mode |
| Single supported `goal` | One goal with priority 1; other goals preserved without substitution |
| `days_per_week` | Partial availability; weekdays, session duration, and schedule preference remain null |
| `injuries`, nonempty `medical_notes` | Reported health restrictions; mixed legacy injury/condition tags are not diagnosed |
| Medical injury/coaching notes and movement restrictions | Reported injury, other, and exercise-limitation entries |
| Condition label/code/area/status | Reported health restriction; no professional verification inferred |
| `preferred_units: kg/lb` | Preserved only: weight display units do not establish a whole measurement system |
| `dirty`, `updated_at`, `created_at` | Preserved only; not a domain revision or observation date |
| `senior_mode`, `high_contrast`, `theme`, onboarding flag | Preserved application metadata; not age, health, or confirmation evidence |
| Unknown nested fields, condition notes/severity, source extras | Preserved in the original snapshot with diagnostics |
| Request-only `experience`, `equipment`, `session_minutes`, metrics, AI conditions/red flags | Unsupported for these stored-profile formats; preserved without becoming profile facts |

Every mapped field carries `{ source: "legacy_import", recordedOn: null }`
and requires confirmation before its use as a current user choice. Numbers
matching old defaults receive additional ambiguity diagnostics. Completed
onboarding does not prove that prefilled inputs were edited.

Missing experience, equipment, and availability remain unknown. Empty request
equipment never becomes unlimited equipment or bodyweight-only access.
The adapter never applies the production `cleanProfile` repair function.

Duplicated Supabase display/language sources are compared after normalization.
Disagreement leaves the new field unknown and preserves both originals.
Conflicting high-contrast/Senior Mode metadata is also reported without mapping
either to a coaching fact. An age-role mismatch leaves the role unresolved;
it does not change the age, goal, or frequency.

Empty/absent/null medical sources do not establish no restrictions. A valid
empty legacy `injuries` list can be retained as an unconfirmed legacy report,
never medical clearance. If any supplied restriction is malformed, the
aggregate restriction field remains unknown and all source reports stay in
the snapshot for review.

`revision` is always null. No timestamp, clock, clinical status, medical
verification, or new identifier is invented during import.

## Verification

```text
node --import tsx --test src/compatibility/legacy-profile/inspect.test.ts
```
