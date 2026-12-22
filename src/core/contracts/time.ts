import { z } from "zod";

/** Calendar date without an implied timezone. Year zero is not a supported civil date. */
export const calendarDateSchema = z.iso.date()
  .refine((value) => !value.startsWith("0000-"), "A calendar date must have a year from 0001 through 9999.")
  .brand<"CalendarDate">();

/** Offset-qualified instant, normalized to UTC within supported civil years. */
export const instantSchema = z.iso.datetime({ offset: true })
  .refine((value) => !value.startsWith("0000-") && Number.isFinite(Date.parse(value)),
    "An instant must have a valid year from 0001 through 9999.")
  .transform((value) => new Date(value).toISOString())
  .refine((value) => /^(?!0000)\d{4}-/.test(value),
    "The normalized UTC instant must have a year from 0001 through 9999.")
  .brand<"Instant">();

/** Exact persisted/wire spelling; validation never rewrites an immutable payload. */
export const canonicalInstantSchema = z.string().refine((value) => {
  const parsed = instantSchema.safeParse(value);
  return parsed.success && parsed.data === value;
}, "Use a canonical UTC instant with a year from 0001 through 9999.");

export type CalendarDate = z.infer<typeof calendarDateSchema>;
export type Instant = z.infer<typeof instantSchema>;
