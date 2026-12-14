import { db, seedExerciseLibrary, type ExerciseDifficulty, type ExerciseRecord } from "./db";
import { equipmentNames, muscleNames } from "./exercise-labels";

export interface ExerciseFilters {
  query?: string;
  muscle?: string;
  equipment?: string;
  difficulty?: ExerciseDifficulty | "";
}

function searchable(value: string): string {
  return value.toLocaleLowerCase().normalize("NFKD")
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[إأآٱ]/g, "ا").replace(/ى/g, "ي").trim();
}

/** All queries use IndexedDB; no network or authenticated session is required. */
export async function searchExercises(filters: ExerciseFilters = {}): Promise<ExerciseRecord[]> {
  await seedExerciseLibrary();
  const collection = filters.muscle
    ? db.exercises.where("primary_muscle").equals(filters.muscle)
    : filters.equipment
      ? db.exercises.where("equipment").equals(filters.equipment)
      : filters.difficulty
        ? db.exercises.where("difficulty").equals(filters.difficulty)
        : db.exercises.toCollection();
  const words = searchable(filters.query ?? "").split(/\s+/).filter(Boolean);
  return collection.filter((exercise) => {
    if (!exercise.is_active) return false;
    if (filters.equipment && !exercise.equipment.includes(filters.equipment)) return false;
    if (filters.difficulty && exercise.difficulty !== filters.difficulty) return false;
    if (!words.length) return true;
    const haystack = searchable([
      exercise.name_en, exercise.name_ar, exercise.primary_muscle,
      exercise.primary_muscle_ar, ...exercise.equipment, ...(exercise.equipment_ar ?? []),
      muscleNames[exercise.primary_muscle ?? ""], ...exercise.equipment.map((name) => equipmentNames[name]),
    ].join(" "));
    return words.every((word) => haystack.includes(word));
  }).sortBy("name_en");
}

export async function exerciseFilterOptions(): Promise<{
  muscles: string[];
  equipment: string[];
  muscleLabels: Record<string, string>;
  equipmentLabels: Record<string, string>;
  count: number;
}> {
  await seedExerciseLibrary();
  const exercises = await db.exercises.filter((exercise) => exercise.is_active).toArray();
  return {
    muscles: [...new Set(exercises.map((exercise) => exercise.primary_muscle).filter((value): value is string => Boolean(value)))].sort(),
    equipment: [...new Set(exercises.flatMap((exercise) => exercise.equipment))].sort(),
    muscleLabels: Object.fromEntries(exercises.filter((exercise) => exercise.primary_muscle && exercise.primary_muscle_ar)
      .map((exercise) => [exercise.primary_muscle!, exercise.primary_muscle_ar!])),
    equipmentLabels: Object.fromEntries(exercises.flatMap((exercise) => exercise.equipment
      .map((name, index) => [name, exercise.equipment_ar?.[index] ?? name]))),
    count: exercises.length,
  };
}
