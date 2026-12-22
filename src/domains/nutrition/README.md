# Deterministic nutrition domain

This domain has no React, storage, network, AI, or system-clock dependency. Zod
contracts accept explicit user inputs, and the pure engine normalizes persisted
documents and applies compare-and-swap revisions.

- `food` holds catalog facts, an explicit quantity basis, provenance, confidence,
  optional density and serving conversions. Unknown metrics are `null`; zero is
  an explicit measurement.
- `recipe` / `composition: composite` hold immutable ingredient snapshots, yield,
  and optional serving count. Normalization recomputes their whole-yield facts.
- `meal` holds an offset-qualified instant, IANA timezone, explicit category and
  multiple entries. Each entry holds its own food or recipe snapshot and quantity.
  Normalization recomputes entry facts. Updating the quantity preserves the
  snapshot; a replacement food requires a new entry ID.
- `goals` uses the additive Goals and Constraints target contract and explicit
  `user_reported` provenance. No targets are generated or defaulted. Its stable
  record ID is the owner ID.

Quantity and facts inputs permit up to three decimal places and values through
one billion. Quantities must be positive; nutrients can be zero. Exact decimal
rationals use `BigInt`, with one half-up rounding to 0.001 for each logged entry
or recipe ingredient. Aggregation sums milli-units exactly. Overflow fails;
values are never clamped. Recipe totals sum these rounded ingredient values;
logging then scales the persisted recipe total using its exact yield ratio.

Kilograms convert to grams and liters to milliliters. Mass and volume convert
only with explicit `gramsPerMilliliter` for that snapshot. Piece, serving and
`custom:name` units need a measured conversion unless the nutrition basis uses
that identical unit. A recipe's explicit serving count relates one serving to
the whole recipe yield without approximating an intermediate serving weight.

Snapshots copy source identity, source version timestamp (`capturedAt`), basis,
facts, serving conversions, density and provenance. They retain no live catalog
references. A later edit or catalog deletion cannot affect persisted history.
Recipe snapshots preserve calculated nutrition and provenance; they do not
retain a second editable copy of the original recipe.

`aggregateNutrition` returns nullable complete totals and separate known
subtotals, per-metric missing-entry counts, and an overall completeness flag.
An empty day has known zero consumption and zero entries. `summarizeDay` groups
instants into the supplied viewer IANA timezone using `Intl.DateTimeFormat`,
including daylight-saving boundaries. Stored meal timezones preserve the
recording context; changing viewer timezone changes the grouping, not history.
Mixed-owner summaries require an explicit owner filter.

Persisted documents, snapshots, operation envelopes and receipts use the shared
`canonicalInstantSchema`: exact `YYYY-MM-DDTHH:mm:ss.sssZ` instants in years
0001–9999. Their strings are validated without normalization so immutable command
payloads and receipt comparisons are preserved. Offset-qualified input utilities
use the shared `instantSchema` to normalize valid explicit offsets to UTC; both
the input year and resulting UTC year must be supported. Missing offsets, date
rollover, year zero and extended years are rejected. Remote transport-column
normalization does not relax document timestamp validation.

`summarizeDay` defensively excludes rows whose `occurredAt` cannot satisfy that
persisted contract, preventing an unrelated unsupported timestamp in older local
data from breaking a valid day's summary. It still strictly validates the entire
document for every matching-day meal; malformed quantities, facts or snapshots
are not silently ignored. Unsupported timestamp rows must be recovered separately
and cannot be newly persisted or imported.

`applyNutritionOperation` verifies strict envelope/document identities,
ownership, expected revision, immutable creation time, non-decreasing update
time and existing meal-entry snapshots. It returns the next canonical record.
Duplicate operation lookup, durable receipts, transactionality and server
locking belong to the application and infrastructure layers. Same-revision
concurrent replacements conflict; no merge or automatic overwrite occurs.

Run `npx tsx --test src/domains/nutrition/nutrition.test.ts` for calculations,
conversion separation, explicit conversions, fractional precision, incomplete
facts, recipes, snapshots, meal transitions, ownership, timezone and contracts.
