import { domainFailure, domainSuccess, type DomainIssue, type DomainResult } from "../../core/contracts";
import type { ProfileField } from "./fields";
import { createUserProfile, type UserProfile } from "./profile";

export interface PersonalizationInputs {
  profile: UserProfile;
  // Input completeness is not a medical clearance or training-plan approval.
  status: "inputs_present";
}

/** Checks inputs only. No exercise selection, targets, scoring, or safety clearance. */
export function assessPersonalizationInputs(input: unknown): DomainResult<PersonalizationInputs> {
  const parsed = createUserProfile(input);
  if (!parsed.ok) return parsed;
  const profile = parsed.value;
  const issues: DomainIssue[] = [];
  function required(field: ProfileField<unknown>, path: string[]): boolean {
    if (field.status === "unknown" || field.provenance.source !== "user_reported") {
      issues.push({ code: field.status === "unknown" ? "not_provided" : "confirmation_required", path,
        message: "Supply or confirm this input before using it for personalization." });
      return false;
    }
    return true;
  }
  const age = profile.personal.age;
  if (required(age, ["personal", "age"]) && age.status === "known" && age.value.asOf === null) {
    issues.push({ code: "not_provided", path: ["personal", "age", "asOf"], message: "Supply the date to which the reported age applies." });
  }
  required(profile.training.experience, ["training", "experience"]);
  required(profile.training.environment, ["training", "environment"]);
  required(profile.goals, ["goals"]);
  required(profile.constraints, ["constraints"]);
  const availability = profile.training.availability;
  if (required(availability, ["training", "availability"]) && availability.status === "known") {
    if (availability.value.daysPerWeek === null) issues.push({ code: "not_provided", path: ["training", "availability", "daysPerWeek"], message: "Supply the intended weekly training frequency." });
    if (availability.value.preferredSessionDuration === null) issues.push({ code: "not_provided", path: ["training", "availability", "preferredSessionDuration"], message: "Supply the preferred session duration." });
  }
  const environment = profile.training.environment;
  if (environment.status === "known" && environment.value.kind !== "bodyweight_only" && environment.value.equipment === null) {
    issues.push({ code: "inventory_unknown", path: ["training", "environment", "equipment"], message: "A gym label does not establish available equipment." });
  }
  if (issues.length) return domainFailure({ code: "missing_information", message: "Personalization inputs need more information or confirmation.", issues });
  return domainSuccess({ profile, status: "inputs_present" });
}
