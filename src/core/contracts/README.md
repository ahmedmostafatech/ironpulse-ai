# Shared domain contracts

These contracts have no React, Next.js, Supabase, Dexie, or Gemini dependency.
Zod validates input boundaries. Branded values protect TypeScript callers against
mixing unrelated identifiers or units; they are not ownership or authorization.

Personal/entity/plan/session/mutation IDs use UUIDs, normalized to lower case.
`ExerciseId` is the existing catalog's canonical slug. Remote exercise UUIDs must
be resolved by an infrastructure/compatibility adapter instead of being cast to a
catalog key. An ID parser does not create an entity or establish its existence.

Canonical calculation/storage units are kilograms (body mass and external weight),
metres, seconds, kilocalories, millilitres, and integer repetition/set counts.
Body mass must be greater than zero. Other magnitudes and counts can be zero;
specific future domain operations must enforce their own positive prescription
requirements. All values must be finite, nonnegative, and within JavaScript's
safe numeric range. These bounds are representation constraints, not medical or
fitness recommendations.

Use the explicit quantity conversion functions once at an external input
boundary. Inputs are strict `{ value, unit }` objects; strings such as `"75 kg"`
and implicit string-to-number coercion are rejected. Conversion does not round.
Display adapters may round for presentation without replacing the calculation
value. The supported conversions use 1 lb = 0.45359237 kg, 1 ft = 0.3048 m, and
1 kcal = 4.184 kJ. Quantity converters return structured `invalid_input` results
for invalid inputs or a result beyond the safe numeric range.

`DomainResult<T>` distinguishes success from invalid input, missing information,
conflict, unsupported operation, and unexpected failure. Error codes and issue
paths are machine-readable; application adapters decide localization and HTTP/UI
representation. Exceptions from external providers must not become raw domain
errors containing secrets or private request bodies.

Revisions are nonnegative safe integers. Equality is the optimistic-concurrency
precondition; comparison alone provides no concurrency protection. A future
persistence adapter must check the expected revision and commit in one atomic
transaction. No synchronization protocol, persistence, increment strategy, or
database migration is implemented here.

Calendar dates are validated Gregorian `YYYY-MM-DD` values (years 0001–9999),
without an implicit timezone. Instants must include a UTC marker or numeric
offset and normalize to UTC. Local dates and instants have distinct brands.
Neither schema supplies the current time or guesses the user's timezone.
