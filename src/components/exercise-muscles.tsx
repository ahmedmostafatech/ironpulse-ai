import Model, { type IMuscleStats, type Muscle } from "react-body-highlighter";
import { muscleNames } from "@/lib/offline/exercise-labels";

// The catalog groups several anatomical regions under a single training target.
const regions: Record<string, Muscle[]> = {
  Back: ["trapezius", "upper-back", "lower-back"],
  Biceps: ["biceps"],
  Calves: ["calves", "left-soleus", "right-soleus"],
  Chest: ["chest"],
  Core: ["abs", "obliques"],
  Glutes: ["gluteal"],
  Hamstrings: ["hamstring"],
  Quads: ["quadriceps"],
  Shoulders: ["front-deltoids", "back-deltoids"],
  Triceps: ["triceps"],
};

const primaryColor = "#EF4444";
const secondaryColor = "rgba(239, 68, 68, 0.35)";

interface ExerciseMusclesProps {
  language: "ar" | "en";
  primary?: string;
  secondary?: string[];
  onSelect?: (muscle: string) => void;
}

export function ExerciseMuscles({ language, primary = "", secondary = [], onSelect }: ExerciseMusclesProps) {
  const ar = language === "ar";
  const muscleLabel = (value: string) => ar ? muscleNames[value] ?? value : value;
  const helpers = [...new Set(secondary)].filter((muscle) => muscle !== primary);
  // The model uses a one-based frequency to select the color for each region.
  const data = [
    { name: "Primary", muscles: regions[primary] ?? [], frequency: 2 },
    { name: "Secondary", muscles: helpers.flatMap((name) => regions[name] ?? []), frequency: 1 },
  ];
  const select = ({ muscle }: IMuscleStats) => {
    const target = Object.keys(regions).find((name) => regions[name].includes(muscle));
    if (target) onSelect?.(target);
  };
  return (
    <div className="space-y-3">
      <div className="flex justify-center gap-4 text-center text-xs text-[var(--muted)]">
        {(["anterior", "posterior"] as const).map((view) => (
          <figure
            key={view}
            aria-label={view === "anterior" ? (ar ? "رسم الجسم من قدام" : "Front body diagram") : (ar ? "رسم الجسم من ورا" : "Back body diagram")}
            className={onSelect ? "w-32 [&_polygon:hover]:brightness-125" : "pointer-events-none w-28"}
          >
            <Model
              type={view}
              bodyColor="var(--muted)"
              data={data}
              highlightedColors={[secondaryColor, primaryColor]}
              onClick={onSelect ? select : undefined}
              svgStyle={{ display: "block", height: "auto" }}
            />
            <figcaption className="mt-2">{view === "anterior" ? (ar ? "من قدام" : "Front") : (ar ? "من ورا" : "Back")}</figcaption>
          </figure>
        ))}
      </div>
      <dl className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm">
        {primary && <div className="flex flex-wrap items-center justify-center gap-2">
          <dt className="inline-flex items-center gap-2 text-[var(--muted)]">
            <span className="size-3 rounded-full" style={{ backgroundColor: primaryColor }} />
            {ar ? "العضلة الأساسية" : "Primary"}
          </dt>
          <dd>{muscleLabel(primary)}</dd>
        </div>}
        {helpers.length > 0 && <div className="flex flex-wrap items-center justify-center gap-2">
          <dt className="inline-flex items-center gap-2 text-[var(--muted)]">
            <span className="size-3 rounded-full" style={{ backgroundColor: secondaryColor }} />
            {ar ? "عضلات بتساعد" : "Secondary"}
          </dt>
          <dd>{helpers.map(muscleLabel).join(ar ? "، " : ", ")}</dd>
        </div>}
      </dl>
    </div>
  );
}
