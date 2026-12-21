import type {
  EligibilityReason,
  ExerciseEligibility,
  ExerciseMetadata,
  TrainingExercise,
  TrainingUserContext,
} from "./contracts";
import type { ProfileConstraint } from "../goals-constraints/models";

const constraintTagByArea: Readonly<Record<string, string>> = Object.freeze({
  ankle: "ankle_achilles",
  achilles: "ankle_achilles",
  balance: "balance_limitations",
  elbow: "elbow_pain",
  hip: "hip_pain",
  knee: "knee_pain",
  lower_back: "lower_back",
  shoulder: "shoulder_impingement",
  wrist: "wrist_pain",
});

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

function addReason(reasons: EligibilityReason[], reason: EligibilityReason): void {
  const key = `${reason.code}:${JSON.stringify(reason.details ?? {})}`;
  if (!reasons.some(existing => `${existing.code}:${JSON.stringify(existing.details ?? {})}` === key)) reasons.push(reason);
}

function unknownMetadataReason<T>(metadata: ExerciseMetadata<T>, field: string): EligibilityReason | null {
  return metadata.quality === "unknown"
    ? { code: "movement_metadata_unknown", messageKey: `training.eligibility.${field}_metadata_unknown`, metadataQuality: "unknown", details: { field, reason: metadata.reason } }
    : null;
}

function reportedConstraintTags(constraint: ProfileConstraint): readonly string[] {
  if (constraint.status === "resolved" || constraint.kind === "equipment_limitation") return [];
  const candidates = [constraint.code, constraint.affectedArea]
    .filter((value): value is string => value !== null)
    .map(value => value.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const matched = new Set<string>();
  for (const candidate of candidates) {
    if (Object.values(constraintTagByArea).includes(candidate)) matched.add(candidate);
    else if (constraintTagByArea[candidate]) matched.add(constraintTagByArea[candidate]);
  }
  return [...matched].sort();
}

/**
 * Screens catalog and explicitly reported profile constraints. This is a deterministic
 * planning aid only; it does not diagnose, assess symptoms, or provide clinical clearance.
 */
export function evaluateExerciseEligibility(
  exercise: TrainingExercise,
  context: TrainingUserContext,
): ExerciseEligibility {
  const reasons: EligibilityReason[] = [];
  const missingInformation: string[] = [];
  const matchedConstraintCodes = new Set<string>();
  let ineligible = false;
  let needsReview = false;

  const environment = context.environment;
  if (environment.status === "unknown") {
    needsReview = true;
    missingInformation.push("training.environment");
    addReason(reasons, { code: "environment_unknown", messageKey: "training.eligibility.environment_unknown" });
  } else if (environment.provenance.source !== "user_reported") {
    needsReview = true;
    addReason(reasons, { code: "environment_unknown", messageKey: "training.eligibility.environment_requires_confirmation" });
  } else {
    const required = exercise.requiredEquipment;
    if (required.quality === "unknown") {
      needsReview = true;
      missingInformation.push("exercise.requiredEquipment");
      addReason(reasons, { code: "equipment_metadata_unknown", messageKey: "training.eligibility.equipment_metadata_unknown", metadataQuality: "unknown", details: { reason: required.reason } });
    } else {
      const requiredKeys = required.value.map(normalizeKey);
      if (required.quality === "inferred") {
        needsReview = true;
        missingInformation.push("exercise.requiredEquipment");
        addReason(reasons, { code: "equipment_metadata_inferred", messageKey: "training.eligibility.equipment_metadata_inferred", metadataQuality: "inferred" });
      }
      if (environment.value.kind === "bodyweight_only") {
        if (requiredKeys.length > 0) {
          if (required.quality === "inferred") {
            needsReview = true;
            addReason(reasons, { code: "equipment_metadata_inferred", messageKey: "training.eligibility.bodyweight_equipment_requires_review", metadataQuality: "inferred", details: { requiredEquipment: requiredKeys.join(",") } });
          } else {
            ineligible = true;
            addReason(reasons, { code: "equipment_incompatible", messageKey: "training.eligibility.bodyweight_only_incompatible", metadataQuality: required.quality, details: { requiredEquipment: requiredKeys.join(",") } });
          }
        }
      } else if (environment.value.equipment === null) {
        if (requiredKeys.length > 0) {
          needsReview = true;
          missingInformation.push("training.environment.equipment");
          addReason(reasons, { code: "equipment_inventory_unknown", messageKey: "training.eligibility.equipment_inventory_unknown", metadataQuality: required.quality, details: { requiredEquipment: requiredKeys.join(",") } });
        }
      } else {
        const available = new Set(environment.value.equipment.map(normalizeKey));
        const absent = requiredKeys.filter(key => !available.has(key));
        if (absent.length > 0) {
          if (required.quality === "inferred") {
            needsReview = true;
            addReason(reasons, { code: "equipment_metadata_inferred", messageKey: "training.eligibility.equipment_conflict_requires_review", metadataQuality: "inferred", details: { missingEquipment: absent.join(",") } });
          } else {
            ineligible = true;
            addReason(reasons, { code: "equipment_incompatible", messageKey: "training.eligibility.equipment_incompatible", metadataQuality: required.quality, details: { missingEquipment: absent.join(",") } });
          }
        }
      }
    }
  }

  const constraints = context.constraints;
  if (constraints.status === "unknown") {
    needsReview = true;
    missingInformation.push("training.constraints");
    addReason(reasons, { code: "restriction_report_unknown", messageKey: "training.eligibility.restriction_report_unknown" });
  } else {
    if (constraints.provenance.source !== "user_reported") {
      needsReview = true;
      addReason(reasons, { code: "restriction_report_unknown", messageKey: "training.eligibility.restriction_report_requires_confirmation" });
    }

    const relevant = constraints.value.filter(constraint => constraint.status !== "resolved");
    const restrictionMetadataMissing = exercise.movementRestrictions.quality === "unknown" || exercise.movementRestrictions.value.length === 0;
    if (relevant.length > 0 && restrictionMetadataMissing) {
      needsReview = true;
      missingInformation.push("exercise.movementRestrictions");
      addReason(reasons, {
        code: "restriction_metadata_unknown",
        messageKey: "training.eligibility.restriction_metadata_unknown",
        metadataQuality: exercise.movementRestrictions.quality,
        details: { reason: exercise.movementRestrictions.quality === "unknown" ? exercise.movementRestrictions.reason : "empty_not_proof" },
      });
    }
    if (relevant.length > 0 && exercise.movementRestrictions.quality === "inferred") {
      needsReview = true;
      missingInformation.push("exercise.movementRestrictions");
      addReason(reasons, { code: "restriction_metadata_inferred", messageKey: "training.eligibility.restriction_metadata_inferred", metadataQuality: "inferred" });
    }

    for (const constraint of relevant) {
      if (constraint.kind === "health_restriction" && constraint.code?.trim().toLowerCase().replace(/[\s-]+/g, "_") === "high_blood_pressure") {
        const pattern = exercise.movementPattern.quality === "unknown" ? null : exercise.movementPattern.value.trim().toLowerCase();
        if (exercise.repetitionUnit.quality === "unknown" || exercise.repetitionUnit.value === "seconds"
          || pattern === null || /^(anti_|trunk_)/.test(pattern)) {
          ineligible = true;
          matchedConstraintCodes.add("high_blood_pressure");
          addReason(reasons, {
            code: "restriction_match",
            messageKey: "training.eligibility.high_blood_pressure_hold_or_pattern",
            details: { movementPattern: pattern, repetitionUnit: exercise.repetitionUnit.quality === "unknown" ? "unknown" : exercise.repetitionUnit.value },
          });
        }
        continue;
      }
      if (constraint.kind === "equipment_limitation") {
        if (exercise.requiredEquipment.quality === "unknown") {
          needsReview = true;
          missingInformation.push("exercise.requiredEquipment");
          addReason(reasons, { code: "equipment_metadata_unknown", messageKey: "training.eligibility.equipment_metadata_unknown_for_constraint", metadataQuality: "unknown", details: { constraintKind: constraint.kind } });
          continue;
        }
        if (exercise.requiredEquipment.quality === "inferred") {
          needsReview = true;
          missingInformation.push("exercise.requiredEquipment");
          addReason(reasons, { code: "equipment_metadata_inferred", messageKey: "training.eligibility.equipment_metadata_inferred_for_constraint", metadataQuality: "inferred" });
          continue;
        }
        const excluded = new Set(constraint.excludedEquipment.map(normalizeKey));
        const conflict = exercise.requiredEquipment.value.map(normalizeKey).filter(item => excluded.has(item));
        if (conflict.length) {
          ineligible = true;
          matchedConstraintCodes.add(constraint.code ?? "equipment_limitation");
          addReason(reasons, { code: "equipment_incompatible", messageKey: "training.eligibility.excluded_equipment", metadataQuality: exercise.requiredEquipment.quality, details: { equipment: conflict.join(",") } });
        }
        continue;
      }

      const tags = reportedConstraintTags(constraint);
      if (tags.length === 0) {
        needsReview = true;
        addReason(reasons, { code: "unmapped_reported_constraint", messageKey: "training.eligibility.unmapped_reported_constraint", details: { kind: constraint.kind, code: constraint.code, affectedArea: constraint.affectedArea } });
        continue;
      }
      if (restrictionMetadataMissing) continue;
      const exerciseTags = new Set(exercise.movementRestrictions.value.map(tag => tag.trim().toLowerCase().replace(/[\s-]+/g, "_")));
      for (const tag of tags) {
        if (!exerciseTags.has(tag)) continue;
        matchedConstraintCodes.add(constraint.code ?? tag);
        if (exercise.movementRestrictions.quality === "inferred") {
          needsReview = true;
          addReason(reasons, { code: "inferred_restriction_match", messageKey: "training.eligibility.inferred_restriction_match", metadataQuality: "inferred", details: { tag } });
        } else {
          ineligible = true;
          addReason(reasons, { code: "restriction_match", messageKey: "training.eligibility.restriction_match", metadataQuality: exercise.movementRestrictions.quality, details: { tag } });
        }
      }
    }
  }

  const experience = context.experience;
  if (experience.status === "unknown") {
    needsReview = true;
    missingInformation.push("training.experience");
    addReason(reasons, { code: "experience_unknown", messageKey: "training.eligibility.experience_unknown" });
  } else if (experience.provenance.source !== "user_reported") {
    needsReview = true;
    addReason(reasons, { code: "experience_unknown", messageKey: "training.eligibility.experience_requires_confirmation" });
  }
  if (exercise.experienceLevel.quality === "unknown") {
    needsReview = true;
    missingInformation.push("exercise.experienceLevel");
    addReason(reasons, { code: "experience_metadata_unknown", messageKey: "training.eligibility.experience_metadata_unknown", metadataQuality: "unknown", details: { reason: exercise.experienceLevel.reason } });
  } else if (exercise.experienceLevel.quality === "inferred") {
    needsReview = true;
    addReason(reasons, { code: "experience_metadata_unknown", messageKey: "training.eligibility.experience_metadata_inferred", metadataQuality: "inferred" });
  } else if (experience.status === "known" && exercise.experienceLevel.value === "advanced" && experience.value !== "advanced") {
    needsReview = true;
    addReason(reasons, { code: "advanced_for_reported_experience", messageKey: "training.eligibility.advanced_for_reported_experience", metadataQuality: exercise.experienceLevel.quality, details: { reportedExperience: experience.value } });
  }

  const age = context.age;
  if (age.status === "unknown") {
    needsReview = true;
    missingInformation.push("personal.age");
    addReason(reasons, { code: "age_unknown", messageKey: "training.eligibility.age_unknown" });
  } else if (age.provenance.source !== "user_reported") {
    needsReview = true;
    addReason(reasons, { code: "age_requires_confirmation", messageKey: "training.eligibility.age_requires_confirmation" });
  }
  const familyRole = context.familyRole;
  if (familyRole.status === "unknown") {
    needsReview = true;
    missingInformation.push("personal.familyRole");
    addReason(reasons, { code: "family_role_unknown", messageKey: "training.eligibility.family_role_unknown" });
  } else if (familyRole.provenance.source !== "user_reported") {
    needsReview = true;
    addReason(reasons, { code: "family_role_requires_confirmation", messageKey: "training.eligibility.family_role_requires_confirmation" });
  }

  const reportedAge = age.status === "known" ? age.value.years : null;
  const role = familyRole.status === "known" ? familyRole.value : null;
  const isYouth = role === "youth" || (reportedAge !== null && reportedAge < 18);
  const isSenior = role === "senior" || (reportedAge !== null && reportedAge >= 65);
  if (isSenior && exercise.experienceLevel.quality !== "unknown" && exercise.experienceLevel.value === "advanced") {
    if (exercise.experienceLevel.quality === "inferred") {
      needsReview = true;
      addReason(reasons, { code: "advanced_for_senior", messageKey: "training.eligibility.advanced_for_senior", metadataQuality: "inferred" });
    } else {
      ineligible = true;
      addReason(reasons, { code: "advanced_for_senior", messageKey: "training.eligibility.advanced_for_senior", metadataQuality: exercise.experienceLevel.quality });
    }
  }
  if (isYouth) {
    const suitability = exercise.youthSuitability;
    if (suitability.quality === "unknown") {
      needsReview = true;
      missingInformation.push("exercise.youthSuitability");
      addReason(reasons, { code: "youth_suitability_unknown", messageKey: "training.eligibility.youth_suitability_unknown", metadataQuality: "unknown", details: { reason: suitability.reason } });
    } else if (suitability.quality === "inferred") {
      needsReview = true;
      addReason(reasons, { code: suitability.value === "requires_calibration" ? "youth_requires_calibration" : "youth_exercise_unsuitable", messageKey: "training.eligibility.youth_suitability_inferred", metadataQuality: "inferred", details: { suitability: suitability.value } });
    } else if (suitability.value === "requires_calibration") {
      ineligible = true;
      addReason(reasons, { code: "youth_requires_calibration", messageKey: "training.eligibility.youth_requires_calibration", metadataQuality: suitability.quality });
    } else if (suitability.value === "not_suitable") {
      ineligible = true;
      addReason(reasons, { code: "youth_exercise_unsuitable", messageKey: "training.eligibility.youth_exercise_unsuitable", metadataQuality: suitability.quality });
    }
  }

  return {
    exerciseId: exercise.slug,
    decision: ineligible ? "ineligible" : needsReview ? "needs_review" : "eligible",
    reasons,
    matchedConstraintCodes: [...matchedConstraintCodes].sort(),
    missingInformation: [...new Set(missingInformation)].sort(),
  };
}
