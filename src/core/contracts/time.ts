import { z } from "zod";

/** Calendar date without an implied timezone. Year zero is not a supported civil date. */
export const calendarDateSchema = z.iso.date()
  .refine((value) => !value.startsWith("0000-"), "A calendar date must have a year from 0001 through 9999.")
  .brand<"CalendarDate">();

/** Offset-qualified instant, normalized to UTC without consulting the system clock. */
export const instantSchema = z.iso.datetime({ offset: true })
  .transform((value) => new Date(value).toISOString())
  .brand<"Instant">();

export type CalendarDate = z.infer<typeof calendarDateSchema>;
export type Instant = z.infer<typeof instantSchema>;
