/** Reproducible, resumable import of the complete public-domain exercise catalog. */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DATASET_URL = "https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json";
const IMAGE_BASE = "https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/";
const LICENSE_URL = "https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/LICENSE.md";
const SOURCE = "https://github.com/yuhonas/free-exercise-db";
const GROUPS: Record<string, string> = {
  "abdominals": "Core", hamstrings: "Hamstrings", calves: "Calves", shoulders: "Shoulders",
  "adductors": "Quads", glutes: "Glutes", quadriceps: "Quads", biceps: "Biceps",
  "forearms": "Biceps", abductors: "Glutes", triceps: "Triceps", chest: "Chest",
  "lower back": "Back", traps: "Back", "middle back": "Back", lats: "Back", neck: "Shoulders",
};
const MUSCLES_AR: Record<string, string> = {
  "Core": "عضلات الجذع", Hamstrings: "العضلات الخلفية للفخذ", Calves: "السمانة",
  "Shoulders": "الأكتاف", Quads: "العضلة الرباعية", Glutes: "عضلات الألوية",
  "Biceps": "العضلة ذات الرأسين", Triceps: "العضلة ثلاثية الرؤوس", Chest: "الصدر", Back: "الظهر",
};
const SOURCE_MUSCLES_AR: Record<string, string> = {
  "abdominals": "عضلات البطن", hamstrings: "العضلات الخلفية للفخذ", calves: "السمانة",
  "shoulders": "الأكتاف", adductors: "العضلات المقربة للفخذ", glutes: "عضلات الألوية",
  "quadriceps": "العضلة الرباعية", biceps: "العضلة ذات الرأسين", forearms: "الساعدان",
  "abductors": "العضلات المبعدة للفخذ", triceps: "العضلة ثلاثية الرؤوس", chest: "الصدر",
  "lower back": "أسفل الظهر", traps: "العضلة شبه المنحرفة", "middle back": "منتصف الظهر",
  "lats": "العضلة الظهرية العريضة", neck: "الرقبة",
};
const EQUIPMENT_AR: Record<string, string> = {
  "bodyweight": "وزن الجسم", machine: "جهاز مقاومة", other: "معدات أخرى",
  "foam roll": "أسطوانة التدليك", unspecified: "معدات غير محددة", kettlebells: "أثقال كيتل بيل",
  "dumbbell": "دمبل", cable: "جهاز الكابل", barbell: "بار حديد", bands: "أشرطة مقاومة",
  "medicine ball": "كرة طبية", "exercise ball": "كرة التمرين", "e-z curl bar": "بار متعرج",
  "dumbbells": "دمبل", bench: "مقعد تمرين", "weight plates": "أقراص الأوزان",
  "rack with safety arms": "حامل بأذرع أمان", "pull-up machine": "جهاز العقلة المساعد",
  "pull-up bar": "عارضة العقلة", landmine: "قاعدة بار محورية", "trap bar": "بار سداسي",
  "calf raise machine": "جهاز السمانة", "leg press machine": "جهاز ضغط الأرجل",
  "leg curl machine": "جهاز ثني الأرجل", "leg extension machine": "جهاز مد الأرجل",
};

// Existing plan/log slugs remain stable; the full upstream English name is retained.
const LEGACY_IDS: Record<string, string> = {
  "Barbell_Bench_Press_-_Medium_Grip": "barbell-bench-press",
  "Dumbbell_Bench_Press_with_Neutral_Grip": "neutral-grip-dumbbell-press",
  "Incline_Dumbbell_Press": "incline-dumbbell-press", Leverage_Chest_Press: "machine-chest-press",
  "Cable_Crossover": "cable-chest-fly", Pushups: "push-up", Dumbbell_Incline_Row: "chest-supported-row",
  "Seated_Cable_Rows": "seated-cable-row", "Wide-Grip_Lat_Pulldown": "lat-pulldown",
  "One-Arm_Dumbbell_Row": "one-arm-dumbbell-row", Bent_Over_Barbell_Row: "barbell-bent-over-row",
  "Seated_Dumbbell_Press": "dumbbell-overhead-press", Landmine_Linear_Jammer: "landmine-press",
  "Side_Lateral_Raise": "dumbbell-lateral-raise", "Standing_Low-Pulley_Deltoid_Raise": "cable-lateral-raise",
  "Reverse_Machine_Flyes": "reverse-pec-deck", Face_Pull: "face-pull",
  "Dumbbell_Bicep_Curl": "dumbbell-biceps-curl", Hammer_Curls: "hammer-curl", "EZ-Bar_Curl": "ez-bar-curl",
  "Cable_Hammer_Curls_-_Rope_Attachment": "cable-biceps-curl", Machine_Preacher_Curls: "preacher-curl",
  "Incline_Dumbbell_Curl": "incline-dumbbell-curl", Triceps_Pushdown: "cable-triceps-pressdown",
  "Triceps_Pushdown_-_Rope_Attachment": "rope-triceps-pressdown",
  "Cable_Rope_Overhead_Triceps_Extension": "overhead-cable-triceps-extension",
  "Lying_Dumbbell_Tricep_Extension": "lying-dumbbell-triceps-extension",
  "Close-Grip_Barbell_Bench_Press": "close-grip-bench-press",
  "Push-Ups_-_Close_Triceps_Position": "close-grip-push-up", Bodyweight_Squat: "bodyweight-squat",
  "Goblet_Squat": "goblet-squat", Barbell_Squat: "barbell-back-squat", Leg_Press: "leg-press",
  "Leg_Extensions": "leg-extension", Seated_Leg_Curl: "seated-leg-curl", Lying_Leg_Curls: "lying-leg-curl",
  "Standing_Leg_Curl": "standing-single-leg-curl", "Stiff-Legged_Dumbbell_Deadlift": "dumbbell-romanian-deadlift",
  "Romanian_Deadlift": "barbell-romanian-deadlift", Butt_Lift_Bridge: "glute-bridge",
  "Barbell_Hip_Thrust": "barbell-hip-thrust", Trap_Bar_Deadlift: "trap-bar-deadlift",
  "One-Legged_Cable_Kickback": "cable-glute-kickback", Thigh_Abductor: "seated-hip-abduction",
  "Pull_Through": "cable-pull-through", Standing_Calf_Raises: "standing-calf-raise",
  "Seated_Calf_Raise": "seated-calf-raise", Standing_Dumbbell_Calf_Raise: "dumbbell-calf-raise",
  "Calf_Press_On_The_Leg_Press_Machine": "leg-press-calf-raise", Plank: "front-plank",
  "Side_Bridge": "side-plank", Dead_Bug: "dead-bug", Pallof_Press: "pallof-press", Cable_Crunch: "cable-crunch",
};

interface UpstreamExercise {
  id: string; name: string; force: string | null; level: string; mechanic: string | null;
  equipment: string | null; primaryMuscles: string[]; secondaryMuscles: string[];
  instructions: string[]; category: string; images: string[];
}
interface Exercise {
  slug: string; name_en: string; name_ar: string; primary_muscle: string; secondary_muscles: string[];
  primary_muscle_ar: string; secondary_muscles_ar: string[]; equipment: string[]; equipment_ar: string[];
  movement_pattern: string; difficulty: string; instructions_en: string; instructions_ar: string;
  contraindications: string[]; safe_alternatives: string[]; image_urls: string[]; cues_ar: string[];
  bodyweight_multiplier_male: number; bodyweight_multiplier_female: number; load_unit: string;
  load_increment_kg: number; rep_unit: string; load_review_status: "curated" | "requires_calibration";
  source: string; source_id: string; source_primary_muscles: string[]; source_secondary_muscles: string[];
  category: string; force: string | null; mechanic: string | null; media_status: "available" | "unavailable";
  translation_status: string; instructions_status: "source" | "curated_cues" | "unavailable";
}
type Curated = Pick<Exercise, "slug" | "name_en" | "name_ar" | "primary_muscle" | "secondary_muscles" |
  "equipment" | "movement_pattern" | "difficulty" | "contraindications" | "safe_alternatives" | "cues_ar" |
  "bodyweight_multiplier_male" | "bodyweight_multiplier_female" | "load_unit" | "load_increment_kg" | "rep_unit">;

const unique = <T>(values: T[]) => [...new Set(values)];
const slugify = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export function movementPattern(exercise: UpstreamExercise): string {
  const name = exercise.name.toLowerCase();
  if (exercise.category === "stretching" || /stretch|smr|foam/.test(name)) return "mobility";
  if (/plank|bridge|pallof|vacuum|isometric/.test(name) && !/glute|hip/.test(name)) return "isometric_core";
  if (/squat|leg press|hack squat/.test(name)) return "squat";
  if (/lunge|step.up|split squat/.test(name)) return "lunge";
  if (/deadlift|good morning|pull.through|swing|hip thrust|glute bridge/.test(name)) return "hip_hinge";
  if (/leg curl|hamstring|glute.ham/.test(name)) return "knee_flexion";
  if (/leg extension/.test(name)) return "knee_extension";
  if (/calf|calves|soleus/.test(name)) return "plantar_flexion";
  if (/pulldown|pull.up|pullup|chin.up|muscle.up/.test(name)) return "vertical_pull";
  if (/row|back fly|reverse fly|pull apart/.test(name)) return "horizontal_pull";
  if (/shoulder press|military press|overhead press|arnold|jerk|push press|bradford/.test(name)) return "vertical_push";
  if (/bench press|chest press|push.up|pushup|floor press|flye|crossover|dip/.test(name)) return "horizontal_push";
  if (/lateral|deltoid|shoulder raise|front raise|scaption/.test(name)) return "shoulder_raise";
  if (/tricep|skull|pressdown|pushdown/.test(name)) return "elbow_extension";
  if (/curl/.test(name) && exercise.primaryMuscles.includes("biceps")) return "elbow_flexion";
  if (/crunch|sit.up|leg raise|knee raise|twist|side bend/.test(name)) return "core_flexion";
  if (/clean|snatch|throw|slam|jump|bound|hop/.test(name)) return "explosive";
  if (exercise.category === "cardio") return "cardio";
  if (exercise.primaryMuscles.includes("glutes")) return "hip_extension";
  return "controlled_accessory";
}

export function injuryTags(exercise: UpstreamExercise, pattern: string): string[] {
  const name = exercise.name.toLowerCase(), tags: string[] = [];
  const loaded = exercise.equipment !== "body only" && exercise.equipment !== "foam roll";
  if ((["hip_hinge", "core_flexion", "explosive"].includes(pattern)) || /bent.over|good morning|hyperextension/.test(name)
    || (loaded && ["squat", "vertical_push"].includes(pattern))) tags.push("lower_back");
  if (["squat", "lunge", "knee_extension", "explosive"].includes(pattern) || /run|sprint|jump|step mill|stair/.test(name)) tags.push("knee_pain");
  if (["vertical_push", "vertical_pull", "shoulder_raise"].includes(pattern) || /behind.*neck|upright.row|dip|pullover|flye/.test(name)
    || (pattern === "horizontal_push" && !/neutral/.test(name))) tags.push("shoulder_impingement");
  if (/push.up|pushup|handstand|wrist|clean|snatch|front squat|plank/.test(name)
    || (exercise.equipment === "barbell" && ["horizontal_push", "vertical_push", "elbow_flexion"].includes(pattern))) tags.push("wrist_pain");
  return unique(tags);
}

const PATTERNS_AR: Record<string, string> = {
  "mobility": "حركة مرونة", isometric_core: "تثبيت الجذع", squat: "قرفصاء", lunge: "اندفاع",
  "hip_hinge": "ثني مفصل الورك", knee_flexion: "ثني الركبة", knee_extension: "مد الركبة",
  "plantar_flexion": "رفع الكعبين", vertical_pull: "سحب علوي", horizontal_pull: "سحب أفقي",
  "vertical_push": "دفع علوي", horizontal_push: "دفع أفقي", shoulder_raise: "رفع الذراعين",
  "elbow_extension": "مد المرفق", elbow_flexion: "ثني المرفق", core_flexion: "ثني الجذع",
  "explosive": "حركة قدرة عضلية", cardio: "تدريب لياقة هوائية", hip_extension: "مد الورك",
  "controlled_accessory": "تمرين تحكم عضلي",
};
function arabicCues(pattern: string, equipment: string): string[] {
  const first = ["squat", "lunge", "knee_extension"].includes(pattern)
    ? "ثبّت القدمين ووجّه الركبتين مع اتجاه أصابع القدم، ضمن مدى مريح."
    : pattern === "hip_hinge" ? "ابدأ الحركة من مفصل الورك مع ظهر في وضع مريح وثابت."
    : ["vertical_pull", "horizontal_pull"].includes(pattern) ? "ثبّت الجذع واسحب بتحكم من دون اندفاع أو رفع الكتفين."
    : ["horizontal_push", "vertical_push", "shoulder_raise"].includes(pattern) ? "ثبّت الجذع وحرّك الذراعين ضمن مدى مريح للكتف."
    : pattern === "mobility" ? "ادخل إلى وضع الإطالة ببطء من دون ارتداد أو ألم."
    : pattern === "isometric_core" ? "حافظ على ثبات الجذع مع تنفّس منتظم من دون حبس النفس."
    : "ابدأ بوضع ثابت وحافظ على حركة هادئة ومتحكّم بها.";
  return [first, `استخدم ${equipment} بإعداد ثابت، وراجع صور البداية والنهاية والتعليمات الإنجليزية للحركة المحددة.`,
    "تنفّس بانتظام وتوقّف عند الألم؛ اضبط المقاومة والمدى وفق قدرتك الفعلية."];
}

function validateSource(value: unknown): UpstreamExercise[] {
  if (!Array.isArray(value) || value.length < 870) throw new Error("Upstream dataset must contain at least 870 exercises");
  const ids = new Set<string>();
  for (const entry of value as UpstreamExercise[]) {
    if (!entry || typeof entry.id !== "string" || !/^[A-Za-z0-9_()-]+$/.test(entry.id) || ids.has(entry.id)
      || typeof entry.name !== "string" || !entry.name.trim() || !["beginner", "intermediate", "expert"].includes(entry.level)
      || !Array.isArray(entry.primaryMuscles) || !entry.primaryMuscles.length || !Array.isArray(entry.secondaryMuscles)
      || ![...entry.primaryMuscles, ...entry.secondaryMuscles].every((muscle) => muscle in GROUPS)
      || !Array.isArray(entry.instructions) || !entry.instructions.every((cue) => typeof cue === "string")
      || !Array.isArray(entry.images) || ![0, 2].includes(entry.images.length)
      || !entry.images.every((image, index) => image === `${entry.id}/${index}.jpg`)) throw new Error(`Invalid upstream record: ${entry?.id}`);
    ids.add(entry.id);
  }
  return value as UpstreamExercise[];
}

async function fetchBytes(url: string): Promise<Buffer> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let retryAfter = 0;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(45_000), headers: { "user-agent": "IronPulse-Media-Importer/1.0" } });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      if (![408, 429].includes(response.status) && response.status < 500) throw new Error(`Permanent HTTP ${response.status}: ${url}`);
      const seconds = Number(response.headers.get("retry-after"));
      if (Number.isFinite(seconds)) retryAfter = Math.min(seconds * 1000, 30_000);
      await response.arrayBuffer();
      throw new Error(`Transient HTTP ${response.status}: ${url}`);
    } catch (cause) {
      if (attempt === 4 || (cause instanceof Error && cause.message.startsWith("Permanent"))) throw cause;
      await delay(Math.max(retryAfter, Math.min(500 * 2 ** attempt, 8000)) + Math.random() * 150);
    }
  }
  throw new Error("Unreachable retry state");
}

function jpeg(bytes: Buffer): boolean {
  return bytes.length > 1024 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}
async function atomicWrite(path: string, bytes: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.partial`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

// The library needs search and safety fields offline. Keep the long source
// instructions and planning coefficients out of the initial client bundle.
export function libraryIndex(catalog: Exercise[]) {
  const rows = catalog.map(({ slug, name_en, name_ar, primary_muscle, secondary_muscles,
    primary_muscle_ar, secondary_muscles_ar, equipment, equipment_ar, difficulty,
    movement_pattern, contraindications, safe_alternatives, image_urls, category }) => JSON.stringify({
    slug, name_en, name_ar, primary_muscle, secondary_muscles, primary_muscle_ar,
    secondary_muscles_ar, equipment, equipment_ar, difficulty, movement_pattern,
    contraindications, safe_alternatives, image_urls, category,
  }));
  return "[\n" + rows.join(",\n") + "\n]\n";
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--verify" && !/^--concurrency=\d+$/.test(arg))) throw new Error("Usage: npm run media:fetch -- [--concurrency=8] [--verify]");
  const verify = args.includes("--verify");
  const concurrency = Number(args.find((arg) => arg.startsWith("--concurrency="))?.split("=")[1] ?? 8);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error("Concurrency must be between 1 and 16");
  if (verify) {
    const manifest = JSON.parse(await readFile(resolve(ROOT, "public/exercises/manifest.json"), "utf8"));
    const catalog: Exercise[] = JSON.parse(await readFile(resolve(ROOT, "src/data/exercises-full.json"), "utf8"));
    const publicCatalog = await readFile(resolve(ROOT, "public/exercises/catalog.json"), "utf8");
    const curated: Curated[] = JSON.parse(await readFile(resolve(ROOT, "src/data/exercises-curated.json"), "utf8"));
    if (catalog.length < 870 || new Set(catalog.map((entry) => entry.slug)).size !== catalog.length) throw new Error("Catalog count/slug invariant failed");
    const index = await readFile(resolve(ROOT, "src/data/exercises-index.json"), "utf8");
    if (index !== libraryIndex(catalog)) throw new Error("The offline library index is out of date");
    if (publicCatalog !== json(catalog)) throw new Error("Public and application catalogs differ");
    if (manifest.exercise_count !== catalog.length || manifest.source_exercise_count + manifest.retained_curated_count !== catalog.length) throw new Error("Manifest/catalog exercise count mismatch");
    const images = catalog.flatMap((entry) => entry.image_urls);
    const manifestPaths = new Set<string>(manifest.assets.map((asset: { path: string }) => asset.path));
    if (manifestPaths.size !== manifest.assets.length) throw new Error("Duplicate manifest asset");
    for (const entry of catalog) {
      for (const alternative of entry.safe_alternatives) if (alternative === entry.slug || !catalog.some((candidate) => candidate.slug === alternative)) throw new Error(`${entry.slug}: invalid alternative`);
      if (entry.image_urls.length !== 0 && (entry.image_urls.length !== 2 || entry.image_urls.some((path, position) => path !== `/exercises/${entry.slug}/${position}.jpg`))) throw new Error(`${entry.slug}: incomplete image pair`);
      if (entry.image_urls.some((path) => !manifestPaths.has(path))) throw new Error(`${entry.slug}: image missing from manifest`);
      if ((entry.image_urls.length === 2) !== (entry.media_status === "available")) throw new Error(`${entry.slug}: media status does not match assets`);
    }
    for (const legacy of curated) {
      const imported = catalog.find((entry) => entry.slug === legacy.slug);
      if (!imported) throw new Error(`${legacy.slug}: curated movement missing`);
      const fields = ["name_ar", "primary_muscle", "secondary_muscles", "equipment", "movement_pattern", "difficulty", "contraindications", "safe_alternatives", "cues_ar", "bodyweight_multiplier_male", "bodyweight_multiplier_female", "load_unit", "load_increment_kg", "rep_unit"] as const;
      for (const field of fields) if (JSON.stringify(imported[field]) !== JSON.stringify(legacy[field])) throw new Error(`${legacy.slug}: curated ${field} changed`);
    }
    for (const asset of manifest.assets as { path: string; sha256: string; bytes: number }[]) {
      if (!/^\/exercises\/[a-z0-9-]+\/[01]\.jpg$/.test(asset.path)) throw new Error("Invalid manifest path");
      const bytes = await readFile(resolve(ROOT, "public", asset.path.slice(1)));
      if (!jpeg(bytes) || digest(bytes) !== asset.sha256 || bytes.length !== asset.bytes) throw new Error(`Asset integrity failed: ${asset.path}`);
    }
    if (manifest.image_count !== images.length || manifest.image_count !== manifest.assets.length || new Set(images).size !== images.length) throw new Error("Manifest/catalog image count mismatch");
    console.log(`Verified ${catalog.length} exercises, ${manifest.image_count} local JPEGs; checksums and alternative links pass.`);
    return;
  }
  const sourceBytes = await fetchBytes(DATASET_URL);
  const source = validateSource(JSON.parse(sourceBytes.toString("utf8")));
  const curated: Curated[] = JSON.parse(await readFile(resolve(ROOT, "src/data/exercises-curated.json"), "utf8"));
  const curatedBySlug = new Map(curated.map((entry) => [entry.slug, entry]));
  const matchedCurated = new Set<string>();
  const usedSlugs = new Set<string>();
  const catalog: Exercise[] = source.map((entry) => {
    let slug = LEGACY_IDS[entry.id] ?? slugify(entry.id);
    // Unmapped upstream names cannot accidentally inherit a different curated movement.
    if (!LEGACY_IDS[entry.id] && curatedBySlug.has(slug)) slug = `source-${slug}`;
    if (usedSlugs.has(slug)) throw new Error(`Slug collision: ${slug}`);
    usedSlugs.add(slug);
    const legacy = LEGACY_IDS[entry.id] ? curatedBySlug.get(slug) : undefined;
    if (legacy) matchedCurated.add(slug);
    const primary = legacy?.primary_muscle ?? GROUPS[entry.primaryMuscles[0]];
    const secondary = legacy?.secondary_muscles ?? unique(entry.secondaryMuscles.map((muscle) => GROUPS[muscle])).filter((muscle) => muscle !== primary);
    const equipment = legacy?.equipment ?? [entry.equipment === "body only" ? "bodyweight" : entry.equipment ?? "unspecified"];
    const equipmentAr = equipment.map((item) => EQUIPMENT_AR[item] ?? `معدات ${item}`);
    const pattern = legacy?.movement_pattern ?? movementPattern(entry);
    const cues = legacy?.cues_ar ?? arabicCues(pattern, equipmentAr.join("، "));
    const translatedName = `${PATTERNS_AR[pattern] ?? "تمرين"} — ${MUSCLES_AR[primary]}`;
    return {
      slug, name_en: entry.name, name_ar: legacy?.name_ar ?? translatedName,
      primary_muscle: primary, secondary_muscles: secondary, primary_muscle_ar: MUSCLES_AR[primary],
      secondary_muscles_ar: secondary.map((muscle) => MUSCLES_AR[muscle]), equipment, equipment_ar: equipmentAr,
      movement_pattern: pattern, difficulty: legacy?.difficulty ?? (entry.level === "expert" ? "advanced" : entry.level),
      instructions_en: entry.instructions.length ? entry.instructions.map((step, index) => `${index + 1}. ${step}`).join("\n")
        : legacy ? "The source does not provide written instructions for this movement. Review the curated Arabic technique cues and ask a qualified coach to demonstrate it."
        : "The source does not provide written instructions for this movement. Ask a qualified coach to demonstrate it before trying it; photos and generic cues are not complete technique instructions.",
      instructions_ar: cues.join("\n"), cues_ar: cues,
      contraindications: legacy?.contraindications ?? injuryTags(entry, pattern), safe_alternatives: legacy?.safe_alternatives ?? [],
      image_urls: entry.images.map((_, index) => `/exercises/${slug}/${index}.jpg`),
      bodyweight_multiplier_male: legacy?.bodyweight_multiplier_male ?? 0,
      bodyweight_multiplier_female: legacy?.bodyweight_multiplier_female ?? 0,
      load_unit: legacy?.load_unit ?? (entry.equipment === "body only" ? "added_kg" : entry.equipment === "dumbbell" || entry.equipment === "kettlebells" ? "per_hand_kg" : "total_external_kg"),
      load_increment_kg: legacy?.load_increment_kg ?? (entry.equipment === "dumbbell" ? 1 : 2.5),
      rep_unit: legacy?.rep_unit ?? (pattern === "isometric_core" || pattern === "mobility" ? "seconds" : "repetitions"),
      load_review_status: legacy ? "curated" : "requires_calibration", source: "free-exercise-db", source_id: entry.id,
      source_primary_muscles: entry.primaryMuscles, source_secondary_muscles: entry.secondaryMuscles,
      category: entry.category, force: entry.force, mechanic: entry.mechanic,
      media_status: entry.images.length ? "available" : "unavailable", translation_status: legacy ? "curated-core-cues" : "rule-based-core-cues",
      instructions_status: entry.instructions.length ? "source" : legacy ? "curated_cues" : "unavailable",
    };
  });
  for (const legacy of curated.filter((entry) => !matchedCurated.has(entry.slug))) {
    if (usedSlugs.has(legacy.slug)) throw new Error(`Curated slug collision: ${legacy.slug}`);
    catalog.push({ ...legacy, primary_muscle_ar: MUSCLES_AR[legacy.primary_muscle],
      secondary_muscles_ar: legacy.secondary_muscles.map((muscle) => MUSCLES_AR[muscle]),
      equipment_ar: legacy.equipment.map((item) => EQUIPMENT_AR[item] ?? `معدات ${item}`),
      instructions_en: `${legacy.name_en}. Use controlled movement; follow the curated Arabic technique cues.`,
      instructions_ar: legacy.cues_ar.join("\n"), image_urls: [], load_review_status: "curated",
      "source": "ironpulse-curated", source_id: legacy.slug, source_primary_muscles: [], source_secondary_muscles: [],
      "category": "strength", force: null, mechanic: null, media_status: "unavailable", translation_status: "curated-core-cues", instructions_status: "curated_cues" });
  }
  for (const entry of catalog.filter((item) => item.load_review_status !== "curated")) {
    entry.safe_alternatives = catalog.filter((candidate) => candidate.slug !== entry.slug && candidate.primary_muscle === entry.primary_muscle
      && candidate.category === entry.category && candidate.difficulty !== "advanced" && candidate.media_status === "available"
      && candidate.contraindications.every((tag) => entry.contraindications.includes(tag))
      && candidate.contraindications.length < entry.contraindications.length)
      .sort((a, b) => a.contraindications.length - b.contraindications.length || Number(b.load_review_status === "curated") - Number(a.load_review_status === "curated") || a.slug.localeCompare(b.slug))
      .slice(0, 3).map((candidate) => candidate.slug);
  }
  const jobs = source.flatMap((entry, index) => entry.images.map((image, position) => ({
    url: IMAGE_BASE + image.split("/").map(encodeURIComponent).join("/"), path: catalog[index].image_urls[position],
  })));
  const assets: { path: string; source_url: string; bytes: number; sha256: string }[] = [];
  let cursor = 0, downloaded = 0, reused = 0;
  const failures: string[] = [];
  console.log(`Importing all ${source.length} source exercises; ${catalog.length - source.length} retained curated movements. Downloading/verifying ${jobs.length} images with ${concurrency} workers.`);
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++], path = resolve(ROOT, "public", job.path.slice(1));
      try {
        let bytes: Buffer | undefined;
        try { const cached = await readFile(path); if (jpeg(cached)) { bytes = cached; reused++; } } catch {}
        if (!bytes) { bytes = await fetchBytes(job.url); if (!jpeg(bytes)) throw new Error("Invalid JPEG payload"); await atomicWrite(path, bytes); downloaded++; }
        assets.push({ path: job.path, source_url: job.url, bytes: bytes.length, sha256: digest(bytes) });
        if (assets.length % 100 === 0 || assets.length === jobs.length) console.log(`Images ${assets.length}/${jobs.length} verified (${downloaded} downloaded, ${reused} reused).`);
      } catch (cause) { failures.push(job.path); console.error(`${job.path}: ${cause instanceof Error ? cause.message : "download failed"}`); }
    }
  }));
  if (failures.length) throw new Error(`${failures.length} images failed. Re-run to resume verified existing downloads. Catalog was not published.`);
  assets.sort((a, b) => a.path.localeCompare(b.path));
  const license = await fetchBytes(LICENSE_URL);
  const version = digest(json(catalog) + json(assets)).slice(0, 20);
  const manifest = { version, source: SOURCE, source_dataset_url: DATASET_URL, source_sha256: digest(sourceBytes),
    "license": "Unlicense", source_exercise_count: source.length, retained_curated_count: catalog.length - source.length,
    exercise_count: catalog.length, image_count: assets.length, total_bytes: assets.reduce((sum, item) => sum + item.bytes, 0),
    upstream_without_images: source.filter((entry) => entry.images.length === 0).map((entry) => entry.id),
    upstream_without_instructions: source.filter((entry) => entry.instructions.length === 0).map((entry) => entry.id),
    images: assets.map((item) => item.path), assets };
  await atomicWrite(resolve(ROOT, "src/data/exercises-full.json"), json(catalog));
  await atomicWrite(resolve(ROOT, "src/data/exercises-index.json"), libraryIndex(catalog));
  await atomicWrite(resolve(ROOT, "public/exercises/catalog.json"), json(catalog));
  await atomicWrite(resolve(ROOT, "public/exercises/manifest.json"), json(manifest));
  await atomicWrite(resolve(ROOT, "scripts/media/free-exercise-db.LICENSE.md"), license);
  await atomicWrite(resolve(ROOT, "src/data/exercise-translations.json"), json({ muscles: SOURCE_MUSCLES_AR, planning_groups: MUSCLES_AR, equipment: EQUIPMENT_AR, movement_patterns: PATTERNS_AR }));
  await atomicWrite(resolve(ROOT, "public/exercises/ATTRIBUTION.md"), `# Exercise media\n\nSource: ${SOURCE}\nDataset: ${DATASET_URL}\nLicense: Unlicense (public-domain dedication), see /exercises/LICENSE.md.\n\nAll upstream exercise names and available English instructions are preserved. Arabic labels and core cues are deterministic application translations, not a translation of every source instruction. ${source.filter((entry) => entry.images.length === 0).length} upstream records have no photos; no substitute exercise photos are invented. ${source.filter((entry) => entry.instructions.length === 0).length} source records have no written instructions and are explicitly marked; generic cues do not replace a qualified demonstration. Planning muscle groups combine some anatomical subgroups; original primary and secondary muscle labels are retained in the catalog. Injury flags and substitution candidates are application heuristics and require the same individual screening as the original catalog.\n`);
  await atomicWrite(resolve(ROOT, "public/exercises/LICENSE.md"), license);
  console.log(`Published ${catalog.length} exercises, ${assets.length} local JPEGs (${(manifest.total_bytes / 1024 / 1024).toFixed(1)} MiB). Catalog version ${version}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((cause: unknown) => { console.error(cause instanceof Error ? cause.message : "Media import failed"); process.exitCode = 1; });
}
