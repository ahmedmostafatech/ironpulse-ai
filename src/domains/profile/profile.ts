import { z } from "zod";
import {
  bodyWeightKgSchema, calendarDateSchema, domainFailure, domainSuccess,
  metresSchema, revisionSchema, userIdSchema, type DomainResult,
} from "../../core/contracts";
import {
  constraintsSchema, goalsSchema, trainingAvailabilitySchema,
  trainingEnvironmentSchema, trainingExperienceSchema,
} from "../goals-constraints";
import { profileFieldSchema, unknownProfileField } from "./fields";

export const reportedAgeSchema = z.strictObject({
  // A broad representation bound, not eligibility for automated recommendations.
  years: z.number().int().min(0).max(120),
  asOf: calendarDateSchema.nullable(),
});
export const heightSchema = z.strictObject({
  value: metresSchema.refine(value => value > 0 && value <= 3, "Height must be positive and no greater than 3 metres."),
  unit: z.literal("m"),
});
export const bodyWeightSchema = z.strictObject({ value: bodyWeightKgSchema, unit: z.literal("kg") });
export const timeZoneSchema = z.string().trim().min(1).max(100).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; }
  catch { return false; }
}, "Use a supported IANA time zone.");

const personalFields = {
  displayName: profileFieldSchema(z.string().trim().min(1).max(200)),
  age: profileFieldSchema(reportedAgeSchema),
  height: profileFieldSchema(heightSchema),
  bodyWeight: profileFieldSchema(bodyWeightSchema),
  preferredLanguage: profileFieldSchema(z.enum(["ar", "en"])),
  measurementSystem: profileFieldSchema(z.enum(["metric", "imperial"])),
  timeZone: profileFieldSchema(timeZoneSchema),
  // Preserve an explicit role, without interpreting it as a diagnosis or UI mode.
  familyRole: profileFieldSchema(z.enum(["adult", "senior", "youth"])),
};
const trainingFields = {
  experience: profileFieldSchema(trainingExperienceSchema),
  environment: profileFieldSchema(trainingEnvironmentSchema),
  availability: profileFieldSchema(trainingAvailabilitySchema),
};

const profileShape = {
  schemaVersion: z.literal(1),
  userId: userIdSchema,
  // null means no persisted revision is known; do not invent revision 0 on import.
  revision: revisionSchema.nullable(),
  personal: z.strictObject(personalFields),
  training: z.strictObject(trainingFields),
  goals: profileFieldSchema(goalsSchema),
  constraints: profileFieldSchema(constraintsSchema),
};

function validateConsistency(value: z.infer<z.ZodObject<typeof profileShape>>, context: z.RefinementCtx) {
  const { age, familyRole } = value.personal;
  if (age.status === "known" && familyRole.status === "known"
    && ((age.value.years < 18) !== (familyRole.value === "youth"))) {
    context.addIssue({ code: "custom", path: ["personal", "familyRole"], message: "Reported age and youth/adult role disagree; review the supplied values." });
  }
}

export const userProfileSchema = z.strictObject(profileShape).superRefine(validateConsistency);
export type UserProfile = z.infer<typeof userProfileSchema>;

// Only absence becomes an explicit unknown. Malformed, null, and unsupported
// supplied values fail validation rather than being replaced with defaults.
const inputSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  userId: userIdSchema,
  revision: revisionSchema.nullable().optional(),
  personal: z.strictObject(personalFields).partial().optional(),
  training: z.strictObject(trainingFields).partial().optional(),
  goals: profileShape.goals.optional(),
  constraints: profileShape.constraints.optional(),
});

export function createUserProfile(input: unknown): DomainResult<UserProfile> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return invalidProfile(parsed.error);
  const value = parsed.data;
  const personal = value.personal;
  const training = value.training;
  const normalized = userProfileSchema.safeParse({
    schemaVersion: 1,
    userId: value.userId,
    revision: value.revision ?? null,
    personal: {
      displayName: personal?.displayName ?? unknownProfileField(),
      age: personal?.age ?? unknownProfileField(),
      height: personal?.height ?? unknownProfileField(),
      bodyWeight: personal?.bodyWeight ?? unknownProfileField(),
      preferredLanguage: personal?.preferredLanguage ?? unknownProfileField(),
      measurementSystem: personal?.measurementSystem ?? unknownProfileField(),
      timeZone: personal?.timeZone ?? unknownProfileField(),
      familyRole: personal?.familyRole ?? unknownProfileField(),
    },
    training: {
      experience: training?.experience ?? unknownProfileField(),
      environment: training?.environment ?? unknownProfileField(),
      availability: training?.availability ?? unknownProfileField(),
    },
    goals: value.goals ?? unknownProfileField(),
    constraints: value.constraints ?? unknownProfileField(),
  });
  return normalized.success ? domainSuccess(normalized.data) : invalidProfile(normalized.error);
}

function invalidProfile(error: z.ZodError): DomainResult<never> {
  return domainFailure({
    code: "invalid_input",
    message: "The supplied profile is invalid. Review the field issues.",
    issues: error.issues.map(issue => ({
      code: issue.code,
      message: issue.message,
      path: issue.path.map(segment => typeof segment === "symbol" ? String(segment) : segment),
    })),
  });
}
