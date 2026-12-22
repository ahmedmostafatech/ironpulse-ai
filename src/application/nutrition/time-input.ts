import { calendarDateSchema, canonicalInstantSchema, instantSchema } from "../../core/contracts";

/** Convert an explicitly selected IANA-zone wall clock into an instant.
 * Reject DST gaps/folds rather than silently moving a historical meal. */
export function mealTimeToInstant(wallTime: string, timeZone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wallTime)
    || !calendarDateSchema.safeParse(wallTime.slice(0, 10)).success)
    throw new Error("invalid_meal_time");
  const reference = Date.parse(`${wallTime}:00.000Z`);
  if (
    !Number.isFinite(reference) ||
    new Date(reference).toISOString().slice(0, 16) !== wallTime
  )
    throw new Error("invalid_meal_time");
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    era: "short",
  });
  const show = (instant: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(instant).map((part) => [part.type, part.value]),
    );
    const year = parts.era === "BC" ? String(1 - Number(parts.year)) : parts.year;
    return `${year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  };
  // Probe offsets on both sides of the date so transitions and half-hour zones
  // are handled without a universal offset or a dependency on the device zone.
  const offsets = new Set<number>();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const probe = reference + hours * 3_600_000;
    const offset = Date.parse(`${show(probe)}:00.000Z`) - probe;
    if (Number.isFinite(offset)) offsets.add(offset);
  }
  const candidates = [...offsets]
    .map((offset) => reference - offset)
    .filter((instant) => show(instant) === wallTime);
  if (candidates.length !== 1)
    throw new Error(
      candidates.length ? "ambiguous_meal_time" : "nonexistent_meal_time",
    );
  const instant = new Date(candidates[0]).toISOString();
  if (!canonicalInstantSchema.safeParse(instant).success) throw new Error("invalid_meal_time");
  return instant;
}

export function mealTimeInput(instant: string, timeZone: string): string {
  const checked = instantSchema.safeParse(instant);
  if (!checked.success) throw new Error("invalid_meal_time");
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      era: "short",
    })
      .formatToParts(new Date(checked.data))
      .map((part) => [part.type, part.value]),
  );
  if (parts.era !== "AD" || Number(parts.year) > 9_999) throw new Error("invalid_meal_time");
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Metadata/quantity edits preserve the exact historical instant, including
 * sub-minute precision and an already recorded ambiguous DST clock time. */
export function mealTimeForEdit(
  wallTime: string,
  timeZone: string,
  existing?: { occurredAt: string; timeZone: string },
): string {
  if (
    existing &&
    timeZone === existing.timeZone &&
    wallTime === mealTimeInput(existing.occurredAt, existing.timeZone)
  )
    return existing.occurredAt;
  return mealTimeToInstant(wallTime, timeZone);
}
