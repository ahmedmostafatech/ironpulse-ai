import type { Metadata } from "next";
import { ExerciseLibrary } from "@/components/exercise-library";

export const metadata: Metadata = {
  title: "Exercise library · IronPulse AI",
  description: "Search the complete exercise library, with local start and finish photographs and bilingual cues.",
};

export default function ExercisesPage() {
  return <ExerciseLibrary />;
}
