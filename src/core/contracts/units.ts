import { z } from "zod";
import { domainFailure, domainSuccess, type DomainResult } from "./results";

// Representation bounds only: these are not training, nutrition, or medical limits.
const magnitudeSchema = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const countSchema = magnitudeSchema.int();

export const kilogramsSchema = magnitudeSchema.brand<"Kilograms">();
export const bodyWeightKgSchema = kilogramsSchema.refine((value) => value > 0, "Body weight must be greater than zero.")
  .brand<"BodyWeightKg">();
export const metresSchema = magnitudeSchema.brand<"Metres">();
export const secondsSchema = magnitudeSchema.brand<"Seconds">();
export const kilocaloriesSchema = magnitudeSchema.brand<"Kilocalories">();
export const millilitresSchema = magnitudeSchema.brand<"Millilitres">();
export const repetitionsSchema = countSchema.brand<"Repetitions">();
export const setsSchema = countSchema.brand<"Sets">();

export type Kilograms = z.infer<typeof kilogramsSchema>;
export type BodyWeightKg = z.infer<typeof bodyWeightKgSchema>;
export type Metres = z.infer<typeof metresSchema>;
export type Seconds = z.infer<typeof secondsSchema>;
export type Kilocalories = z.infer<typeof kilocaloriesSchema>;
export type Millilitres = z.infer<typeof millilitresSchema>;
export type Repetitions = z.infer<typeof repetitionsSchema>;
export type Sets = z.infer<typeof setsSchema>;

export const canonicalWeightSchema = z.strictObject({ value: kilogramsSchema, unit: z.literal("kg") });
export const canonicalDistanceSchema = z.strictObject({ value: metresSchema, unit: z.literal("m") });
export const canonicalDurationSchema = z.strictObject({ value: secondsSchema, unit: z.literal("s") });

export const weightQuantitySchema = z.strictObject({ value: magnitudeSchema, unit: z.enum(["kg", "lb"]) });
export const distanceQuantitySchema = z.strictObject({ value: magnitudeSchema, unit: z.enum(["m", "cm", "km", "ft"]) });
export const durationQuantitySchema = z.strictObject({ value: magnitudeSchema, unit: z.enum(["s", "min", "h"]) });
export const energyQuantitySchema = z.strictObject({ value: magnitudeSchema, unit: z.enum(["kcal", "kJ"]) });
export const volumeQuantitySchema = z.strictObject({ value: magnitudeSchema, unit: z.enum(["ml", "l"]) });

function invalidQuantity(error: z.ZodError): DomainResult<never> {
  return domainFailure({
    code: "invalid_input",
    message: "Provide a valid numeric quantity with a supported unit.",
    issues: error.issues.map((issue) => ({
      code: issue.code,
      message: issue.message,
      path: issue.path.map((part) => typeof part === "symbol" ? String(part) : part),
    })),
  });
}

/** Convert once at an input boundary. Calculation and storage values are always kilograms. */
export function weightToKilograms(input: unknown): DomainResult<Kilograms> {
  const quantity = weightQuantitySchema.safeParse(input);
  if (!quantity.success) return invalidQuantity(quantity.error);
  const value = kilogramsSchema.safeParse(quantity.data.value * (quantity.data.unit === "lb" ? 0.45359237 : 1));
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}

export function bodyWeightToKilograms(input: unknown): DomainResult<BodyWeightKg> {
  const converted = weightToKilograms(input);
  if (!converted.ok) return converted;
  const value = bodyWeightKgSchema.safeParse(converted.value);
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}

export function distanceToMetres(input: unknown): DomainResult<Metres> {
  const quantity = distanceQuantitySchema.safeParse(input);
  if (!quantity.success) return invalidQuantity(quantity.error);
  const factors = { m: 1, cm: 0.01, km: 1_000, ft: 0.3048 };
  const value = metresSchema.safeParse(quantity.data.value * factors[quantity.data.unit]);
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}

export function durationToSeconds(input: unknown): DomainResult<Seconds> {
  const quantity = durationQuantitySchema.safeParse(input);
  if (!quantity.success) return invalidQuantity(quantity.error);
  const factors = { s: 1, min: 60, h: 3_600 };
  const value = secondsSchema.safeParse(quantity.data.value * factors[quantity.data.unit]);
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}

export function energyToKilocalories(input: unknown): DomainResult<Kilocalories> {
  const quantity = energyQuantitySchema.safeParse(input);
  if (!quantity.success) return invalidQuantity(quantity.error);
  // Thermochemical kilocalorie: 1 kcal = 4.184 kJ.
  const value = kilocaloriesSchema.safeParse(quantity.data.value / (quantity.data.unit === "kJ" ? 4.184 : 1));
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}

export function volumeToMillilitres(input: unknown): DomainResult<Millilitres> {
  const quantity = volumeQuantitySchema.safeParse(input);
  if (!quantity.success) return invalidQuantity(quantity.error);
  const value = millilitresSchema.safeParse(quantity.data.value * (quantity.data.unit === "l" ? 1_000 : 1));
  return value.success ? domainSuccess(value.data) : invalidQuantity(value.error);
}
