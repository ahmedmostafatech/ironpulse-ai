import {
  domainFailure, domainSuccess, userIdSchema, type DomainResult, type UserId,
} from "../../core/contracts";
import { createUserProfile, unknownProfileField, type UserProfile } from "../../domains/profile";

export type LegacyJson = null | boolean | number | string | LegacyJson[] | { [key: string]: LegacyJson };
type JsonObject = { [key: string]: LegacyJson };
type Path = readonly (string | number)[];

export interface LegacyProfileDiagnostic {
  readonly code: "unknown_field" | "unsupported_value" | "malformed_value" | "default_ambiguity"
    | "conflicting_sources" | "legacy_confirmation_required" | "missing_observation_date";
  readonly path: Path;
  readonly message: string;
}

export interface LegacyProfileInspection {
  readonly source: "app_profile" | "dexie_profile" | "supabase_profile";
  readonly profile: UserProfile;
  /** Detached JSON snapshot, including fields that cannot be mapped. Not safe for logs. */
  readonly original: LegacyJson;
  readonly diagnostics: readonly LegacyProfileDiagnostic[];
}

const has = (object: JsonObject, key: string) => Object.hasOwn(object, key);
const objectValue = (value: LegacyJson | undefined): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function invalid(message: string, path: Path = []): DomainResult<never> {
  return domainFailure({ code: "invalid_input", message, issues: [{ code: "malformed_legacy_data", path, message }] });
}

/** Reject lossy/non-JSON values before making a snapshot; never JSON.stringify away data. */
function snapshot(input: unknown): DomainResult<JsonObject> {
  const ancestors = new Set<object>();
  let count = 0;
  function copy(value: unknown, depth: number): LegacyJson {
    if (++count > 20_000 || depth > 64) throw new Error("The legacy snapshot exceeds inspection limits.");
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (!value || typeof value !== "object") throw new Error("Legacy data must contain only JSON values.");
    if (ancestors.has(value)) throw new Error("Cyclic legacy data cannot be inspected.");
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
      throw new Error("Legacy records must be plain JSON objects.");
    }
    if (Object.getOwnPropertySymbols(value).length) throw new Error("Symbol keys are not JSON data.");
    ancestors.add(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    let result: LegacyJson;
    if (Array.isArray(value)) {
      if (value.length > 20_000) throw new Error("The legacy snapshot exceeds inspection limits.");
      if (Object.entries(descriptors).some(([key, descriptor]) => key !== "length"
        && (!/^(0|[1-9]\d*)$/.test(key) || !Number.isSafeInteger(Number(key))
          || Number(key) >= value.length || !descriptor.enumerable))) {
        throw new Error("Custom array properties are not JSON data.");
      }
      result = Array.from({ length: value.length }, (_, index) => {
        const descriptor = descriptors[index];
        if (!descriptor || !("value" in descriptor)) throw new Error("Sparse or accessor arrays are not JSON data.");
        return copy(descriptor.value, depth + 1);
      });
    } else {
      const entries = Object.entries(descriptors).map(([key, descriptor]) => {
        if (!("value" in descriptor) || !descriptor.enumerable) throw new Error("Legacy object properties must be JSON data.");
        return [key, copy(descriptor.value, depth + 1)] as const;
      });
      result = Object.fromEntries(entries);
    }
    ancestors.delete(value);
    return result;
  }
  try {
    const value = copy(input, 0);
    return objectValue(value) ? domainSuccess(value) : invalid("A legacy profile container must be an object.");
  } catch (error) {
    return invalid(error instanceof Error ? error.message : "The legacy snapshot could not be inspected.");
  }
}

function expectedOwner(input: unknown): DomainResult<UserId> {
  const parsed = userIdSchema.safeParse(input);
  return parsed.success ? domainSuccess(parsed.data) : invalid("Supply the expected owner UUID.", ["expectedUserId"]);
}

function checkOwner(record: JsonObject, key: string, owner: UserId, path: Path, optional = false): DomainResult<true> {
  if (!has(record, key) && optional) return domainSuccess(true);
  const parsed = userIdSchema.safeParse(record[key]);
  if (!parsed.success) return invalid("A legacy ownership field is missing or malformed.", [...path, key]);
  if (parsed.data !== owner) return domainFailure({
    code: "conflict", message: "The legacy record belongs to a different owner.",
    issues: [{ code: "owner_mismatch", path: [...path, key], message: "Stored ownership does not match the expected owner." }],
  });
  return domainSuccess(true);
}

const legacyKnown = (value: unknown) => ({ status: "known", value,
  provenance: { source: "legacy_import", recordedOn: null } });

const profileKeys = new Set([
  "user_id", "display_name", "family_role", "age", "height_cm", "weight_kg", "goal",
  "days_per_week", "injuries", "medical_notes", "senior_mode", "theme", "language", "onboarding_completed",
]);
const requestOnlyKeys = new Set(["metrics", "experience", "equipment", "session_minutes", "sex", "sex_for_load_estimate", "conditions", "red_flags"]);

interface MedicalSources { medical?: JsonObject; conditions?: JsonObject[]; }

function inspect(
  data: JsonObject, owner: UserId, original: JsonObject, source: LegacyProfileInspection["source"],
  prefix: Path, remote?: JsonObject, health: MedicalSources = {}, initialDiagnostics: LegacyProfileDiagnostic[] = [],
): DomainResult<LegacyProfileInspection> {
  const diagnostics = [...initialDiagnostics];
  const base = createUserProfile({ userId: owner });
  if (!base.ok) return base;
  const profile = base.value;
  const note = (code: LegacyProfileDiagnostic["code"], path: Path, message: string) => diagnostics.push({ code, path, message });
  const confirm = (path: Path) => note("legacy_confirmation_required", path, "The stored value is retained as a legacy report, not a confirmed current user choice.");
  const malformed = (path: Path) => note("malformed_value", path, "The supplied value cannot be mapped; it remains in the original snapshot.");

  function personal<K extends keyof UserProfile["personal"]>(key: K, value: unknown, path: Path) {
    const parsed = createUserProfile({ userId: owner, personal: { [key]: legacyKnown(value) } });
    if (parsed.ok) { profile.personal[key] = parsed.value.personal[key]; confirm(path); }
    else { profile.personal[key] = unknownProfileField("unusable_legacy_value"); malformed(path); }
  }
  function personalSource<K extends keyof UserProfile["personal"]>(key: K, legacyKey: string, remoteKey?: string) {
    const localPresent = has(data, legacyKey);
    const remotePresent = remote && remoteKey && has(remote, remoteKey) && remote[remoteKey] !== null;
    if (localPresent) personal(key, data[legacyKey], [...prefix, legacyKey]);
    if (remotePresent) {
      const candidate = createUserProfile({ userId: owner, personal: { [key]: legacyKnown(remote[remoteKey]) } });
      if (localPresent && (!candidate.ok || profile.personal[key].status !== "known"
        || JSON.stringify(candidate.value.personal[key]) !== JSON.stringify(profile.personal[key]))) {
        profile.personal[key] = unknownProfileField("unusable_legacy_value");
        note("conflicting_sources", ["profile", remoteKey], "Duplicated profile sources disagree or are invalid; neither value was selected.");
      } else if (candidate.ok) { profile.personal[key] = candidate.value.personal[key]; confirm(["profile", remoteKey]); }
      else { profile.personal[key] = unknownProfileField("unusable_legacy_value"); malformed(["profile", remoteKey]); }
    }
  }

  personalSource("displayName", "display_name", "display_name");
  personalSource("preferredLanguage", "language", "preferred_language");
  if (has(data, "age")) {
    personal("age", { years: data.age, asOf: null }, [...prefix, "age"]);
    note("missing_observation_date", [...prefix, "age"], "The age observation date is unknown; record timestamps are not observation dates.");
  }
  if (has(data, "height_cm")) {
    personal("height", { value: typeof data.height_cm === "number" ? data.height_cm / 100 : data.height_cm, unit: "m" }, [...prefix, "height_cm"]);
    note("missing_observation_date", [...prefix, "height_cm"], "The measurement observation date is unknown; no current observation is inferred.");
  }
  if (has(data, "weight_kg")) {
    personal("bodyWeight", { value: data.weight_kg, unit: "kg" }, [...prefix, "weight_kg"]);
    note("missing_observation_date", [...prefix, "weight_kg"], "The measurement observation date is unknown; no current observation is inferred.");
  }
  if (has(data, "family_role")) personal("familyRole", data.family_role, [...prefix, "family_role"]);
  const { age, familyRole } = profile.personal;
  if (age.status === "known" && familyRole.status === "known" && ((age.value.years < 18) !== (familyRole.value === "youth"))) {
    profile.personal.familyRole = unknownProfileField("unusable_legacy_value");
    note("conflicting_sources", [...prefix, "family_role"], "Age and family role disagree. The original role is preserved without an automatic correction.");
  }
  if (has(data, "goal")) {
    if (typeof data.goal === "string" && ["muscle_gain", "strength", "fat_loss", "general_fitness"].includes(data.goal)) {
      const parsed = createUserProfile({ userId: owner, goals: legacyKnown([{ kind: data.goal, priority: 1 }]) });
      if (parsed.ok) { profile.goals = parsed.value.goals; confirm([...prefix, "goal"]); }
    } else {
      profile.goals = unknownProfileField("unusable_legacy_value");
      note("unsupported_value", [...prefix, "goal"], "This legacy goal cannot be mapped reliably; it is preserved without substituting another goal.");
    }
  }
  if (has(data, "days_per_week")) {
    const parsed = createUserProfile({ userId: owner, training: { availability: legacyKnown({
      daysPerWeek: data.days_per_week, weekdays: null, preferredSessionDuration: null, schedulingPreference: null,
    }) } });
    if (parsed.ok) { profile.training.availability = parsed.value.training.availability; confirm([...prefix, "days_per_week"]); }
    else { profile.training.availability = unknownProfileField("unusable_legacy_value"); malformed([...prefix, "days_per_week"]); }
  }

  let constraintsPresent = false;
  let constraintsInvalid = false;
  const constraints: unknown[] = [];
  function constraint(kind: string, description: LegacyJson | undefined, path: Path,
    code: LegacyJson = null, affectedArea: LegacyJson = null, status: LegacyJson = "unspecified") {
    constraintsPresent = true;
    const item = { kind, description, code, affectedArea, status, evidence: { kind: "user_reported" } };
    const parsed = createUserProfile({ userId: owner, constraints: legacyKnown([item]) });
    if (parsed.ok && parsed.value.constraints.status === "known") constraints.push(parsed.value.constraints.value[0]);
    else { constraintsInvalid = true; malformed(path); }
  }
  if (has(data, "injuries")) {
    constraintsPresent = true;
    if (!Array.isArray(data.injuries)) { constraintsInvalid = true; malformed([...prefix, "injuries"]); }
    else data.injuries.forEach((value, index) => constraint("health_restriction", value, [...prefix, "injuries", index],
      typeof value === "string" && value.trim().length <= 200 ? value : null));
  }
  if (has(data, "medical_notes")) {
    if (typeof data.medical_notes !== "string") { constraintsPresent = true; constraintsInvalid = true; malformed([...prefix, "medical_notes"]); }
    else if (data.medical_notes.trim()) constraint("health_restriction", data.medical_notes, [...prefix, "medical_notes"]);
  }
  if (health.medical) {
    const medical = health.medical;
    for (const [key, kind] of [["injury_notes", "injury"], ["coaching_notes", "other"]] as const) {
      if (has(medical, key) && medical[key] !== null) {
        if (typeof medical[key] === "string" && !medical[key].trim()) continue;
        constraint(kind, medical[key], ["medicalProfile", key]);
      }
    }
    if (has(medical, "movement_restrictions")) {
      if (!Array.isArray(medical.movement_restrictions)) { constraintsPresent = true; constraintsInvalid = true; malformed(["medicalProfile", "movement_restrictions"]); }
      else medical.movement_restrictions.forEach((value, index) => constraint("exercise_limitation", value, ["medicalProfile", "movement_restrictions", index]));
    }
    for (const key of Object.keys(medical)) if (!["user_id", "injury_notes", "coaching_notes", "movement_restrictions"].includes(key)) {
      note("unknown_field", ["medicalProfile", key], "This medical-source field remains in the original snapshot; no verification or observation date is inferred.");
    }
  }
  if (health.conditions) {
    health.conditions.forEach((condition, index) => {
      constraint("health_restriction", condition.label, ["healthConditions", index],
        condition.condition_code ?? null, condition.affected_area ?? null, has(condition, "status") ? condition.status : "unspecified");
      for (const key of Object.keys(condition)) if (!["user_id", "label", "condition_code", "affected_area", "status"].includes(key)) {
        note("unknown_field", ["healthConditions", index, key], "This condition metadata is preserved separately; it does not establish professional verification.");
      }
    });
  }
  if (constraintsPresent) {
    const parsed = createUserProfile({ userId: owner, constraints: legacyKnown(constraints) });
    if (!constraintsInvalid && parsed.ok) { profile.constraints = parsed.value.constraints; confirm([...prefix, "injuries"]); }
    else {
      profile.constraints = unknownProfileField("unusable_legacy_value");
      note("malformed_value", [...prefix, "injuries"], "Restriction sources are incomplete or malformed; the original snapshot retains all reports for review.");
    }
  }
  const defaults: Record<string, readonly LegacyJson[]> = {
    age: [28, 30, 14, 65], height_cm: [175], weight_kg: [75], goal: ["muscle_gain"], days_per_week: [3],
    family_role: ["adult"], language: ["ar"], display_name: ["Athlete"],
  };
  for (const [key, values] of Object.entries(defaults)) if (has(data, key) && values.includes(data[key])) {
    note("default_ambiguity", [...prefix, key], "This value also appears in legacy defaults; deliberate user entry cannot be established.");
  }
  if (Array.isArray(data.injuries) && data.injuries.length === 0) note("default_ambiguity", [...prefix, "injuries"], "An empty legacy restriction list may be a default and is not medical clearance.");
  for (const key of Object.keys(data)) {
    if (!profileKeys.has(key)) note(requestOnlyKeys.has(key) ? "unsupported_value" : "unknown_field", [...prefix, key],
      requestOnlyKeys.has(key) ? "This field belongs to a different legacy/request contract and was not interpreted as a persisted profile fact."
        : "This unrecognized field is retained in the original snapshot.");
    else if (["senior_mode", "theme", "onboarding_completed"].includes(key)) note("unsupported_value", [...prefix, key], "This legacy application/UI metadata remains in the original snapshot and does not establish a coaching fact.");
  }
  if (remote) for (const key of Object.keys(remote)) if (!["user_id", "preferences", "display_name", "preferred_language"].includes(key)) {
    note("unsupported_value", ["profile", key], key === "preferred_units"
      ? "A legacy kg/lb weight-display preference does not establish an entire measurement system."
      : "This row metadata is preserved without inferring profile facts, revisions, or observation dates.");
  }
  if (remote?.preferred_language === "en") note("default_ambiguity", ["profile", "preferred_language"], "This language is also the database default; deliberate user selection cannot be established.");
  if (remote && has(remote, "high_contrast") && has(data, "senior_mode")
    && (typeof remote.high_contrast !== "boolean" || typeof data.senior_mode !== "boolean" || remote.high_contrast !== data.senior_mode)) {
    note("conflicting_sources", ["profile", "high_contrast"], "Duplicated presentation preferences disagree or are invalid. Both remain unmapped; neither establishes age, role, or health status.");
  }
  const validated = createUserProfile(profile);
  return validated.ok ? domainSuccess({ source, profile: validated.value, original, diagnostics }) : validated;
}

/** expectedUserId must come from the caller's trusted identity context; this function does not authorize access. */
export function inspectLegacyAppProfile(input: unknown, expectedUserId: unknown): DomainResult<LegacyProfileInspection> {
  const owner = expectedOwner(expectedUserId);
  if (!owner.ok) return owner;
  const original = snapshot(input);
  if (!original.ok) return original;
  const ownership = checkOwner(original.value, "user_id", owner.value, []);
  return ownership.ok ? inspect(original.value, owner.value, original.value, "app_profile", []) : ownership;
}

export function inspectLegacyDexieProfile(input: unknown, expectedUserId: unknown): DomainResult<LegacyProfileInspection> {
  const owner = expectedOwner(expectedUserId);
  if (!owner.ok) return owner;
  const original = snapshot(input);
  if (!original.ok) return original;
  const wrapper = original.value;
  const wrapperOwner = checkOwner(wrapper, "id", owner.value, []);
  if (!wrapperOwner.ok) return wrapperOwner;
  if (!objectValue(wrapper.profile)) return invalid("The cached profile field must be an object.", ["profile"]);
  const innerOwner = checkOwner(wrapper.profile, "user_id", owner.value, ["profile"]);
  if (!innerOwner.ok) return innerOwner;
  if (has(wrapper, "dirty") && typeof wrapper.dirty !== "boolean") return invalid("The cached dirty flag must be a boolean.", ["dirty"]);
  const extra = Object.keys(wrapper).filter(key => !["id", "profile", "dirty"].includes(key)).map(key => ({
    code: "unknown_field" as const, path: [key], message: "This cache metadata is retained in the original snapshot.",
  }));
  return inspect(wrapper.profile, owner.value, wrapper, "dexie_profile", ["profile"], undefined, {}, extra);
}

/** Explicit bundle: { profile: profilesRow, medicalProfile?: row|null, healthConditions?: rows }. */
export function inspectLegacySupabaseProfile(input: unknown, expectedUserId: unknown): DomainResult<LegacyProfileInspection> {
  const owner = expectedOwner(expectedUserId);
  if (!owner.ok) return owner;
  const original = snapshot(input);
  if (!original.ok) return original;
  const bundle = original.value;
  if (!objectValue(bundle.profile)) return invalid("The profile row must be an object.", ["profile"]);
  const row = bundle.profile;
  const rowOwner = checkOwner(row, "user_id", owner.value, ["profile"]);
  if (!rowOwner.ok) return rowOwner;
  if (has(row, "preferences") && !objectValue(row.preferences)) return invalid("Stored preferences must be an object.", ["profile", "preferences"]);
  const preferences = objectValue(row.preferences) ? row.preferences : {};
  const preferencesOwner = checkOwner(preferences, "user_id", owner.value, ["profile", "preferences"], true);
  if (!preferencesOwner.ok) return preferencesOwner;
  const sources: MedicalSources = {};
  if (has(bundle, "medicalProfile") && bundle.medicalProfile !== null) {
    if (!objectValue(bundle.medicalProfile)) return invalid("The medical profile must be an object or null.", ["medicalProfile"]);
    const medicalOwner = checkOwner(bundle.medicalProfile, "user_id", owner.value, ["medicalProfile"]);
    if (!medicalOwner.ok) return medicalOwner;
    sources.medical = bundle.medicalProfile;
  }
  if (has(bundle, "healthConditions")) {
    if (!Array.isArray(bundle.healthConditions)) return invalid("Health conditions must be an array.", ["healthConditions"]);
    const conditions: JsonObject[] = [];
    for (const [index, condition] of bundle.healthConditions.entries()) {
      if (!objectValue(condition)) return invalid("Each health condition must be an object.", ["healthConditions", index]);
      const conditionOwner = checkOwner(condition, "user_id", owner.value, ["healthConditions", index]);
      if (!conditionOwner.ok) return conditionOwner;
      conditions.push(condition);
    }
    sources.conditions = conditions;
  }
  const extra = Object.keys(bundle).filter(key => !["profile", "medicalProfile", "healthConditions"].includes(key)).map(key => ({
    code: "unknown_field" as const, path: [key], message: "This bundle field is retained in the original snapshot.",
  }));
  return inspect(preferences, owner.value, bundle, "supabase_profile", ["profile", "preferences"], row, sources, extra);
}
