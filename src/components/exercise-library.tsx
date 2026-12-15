"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, CirclePlay, Search, X } from "lucide-react";
import { db, type ExerciseRecord, type ExerciseDifficulty } from "@/lib/offline/db";
import { equipmentNames, muscleNames } from "@/lib/offline/exercise-labels";
import { exerciseFilterOptions, searchExercises } from "@/lib/offline/exercise-search";
import { useApp } from "@/components/app/AppProvider";
import { ExerciseMuscles } from "./exercise-muscles";
import { egyptianTechnique } from "./exercise-technique";

const PAGE_SIZE = 20;

const labels = {
  en: {
    title: "Exercise library", intro: "Tap a muscle on the diagram or choose one below to filter exercises.",
    search: "Find an exercise, muscle or equipment", muscle: "Primary muscle", equipment: "Equipment", difficulty: "Level",
    all: "All", loading: "Preparing your library…", start: "Start", finish: "Finish", instructions: "How to do it",
    alternative: "Other exercises to consider", injuries: "Check first if you have",
    sample: "If you have an injury, check with a professional before trying this exercise or any alternative.",
    noImages: "Photos unavailable", empty: "No matches. Try a different search or filter.", more: "Show more exercises",
    error: "We couldn't open your exercise library. Please try again.", beginner: "Beginner", intermediate: "Intermediate",
    advanced: "Advanced", close: "Close exercise details", video: "Find a form tutorial on YouTube",
    preview: "Muscles worked", reset: "Clear filters", results: "Exercises",
  },
  ar: {
    title: "مكتبة التمارين", intro: "دوس على العضلة في الرسم أو اختارها من القائمة عشان تشوف تمارينها.",
    search: "دور على تمرين أو عضلة أو أداة", muscle: "العضلة الأساسية", equipment: "الأدوات", difficulty: "المستوى",
    all: "الكل", loading: "بنجهز التمارين…", start: "البداية", finish: "النهاية", instructions: "تعمل التمرين إزاي؟",
    alternative: "تمارين تانية ممكن تناسبك", injuries: "خد بالك لو عندك",
    sample: "لو عندك إصابة، اسأل متخصص قبل ما تجرب التمرين ده أو أي بديل ليه.",
    noImages: "مفيش صور للتمرين ده", empty: "مفيش نتائج. جرب تغير البحث أو الاختيارات.", more: "عرض المزيد",
    error: "مش قادرين نفتح مكتبة التمارين دلوقتي. جرب تاني.", beginner: "مبتدئ", intermediate: "متوسط",
    advanced: "متقدم", close: "اقفل تفاصيل التمرين", video: "شاهد شرح التمرين على يوتيوب",
    preview: "العضلات اللي بتشتغل", reset: "امسح الاختيارات", results: "التمارين",
  },
};

const screeningLabels: Record<string, { en: string; ar: string }> = {
  lower_back: { en: "Lower back or disc problems", ar: "مشكلة في أسفل الضهر أو الغضروف" },
  knee_pain: { en: "Knee pain", ar: "وجع في الركبة" },
  shoulder_impingement: { en: "Shoulder impingement", ar: "انحشار في الكتف" },
  elbow_pain: { en: "Elbow pain", ar: "وجع في الكوع" },
  wrist_pain: { en: "Wrist pain", ar: "وجع في الرسغ" },
  hip_pain: { en: "Hip pain", ar: "وجع في مفصل الفخذ" },
  ankle_achilles: { en: "Ankle or Achilles concerns", ar: "مشكلة في الكاحل أو وتر أكيليس" },
  balance_limitations: { en: "Balance difficulties", ar: "مشكلة في التوازن" },
};

type ExerciseProps = { exercise: ExerciseRecord; language: "en" | "ar" };

function FormVideoLink({ exercise, language }: ExerciseProps) {
  return (
    <a
      href={`https://www.youtube.com/results?search_query=${encodeURIComponent(exercise.name_en + " proper form tutorial")}`}
      target="_blank"
      rel="noopener noreferrer"
      className="button button-secondary w-full"
    >
      <CirclePlay size={18} className="text-red-500" aria-hidden="true" />
      {labels[language].video}
      <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  );
}

function ExercisePhoto({ exercise, language, index }: ExerciseProps & { index?: number }) {
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const card = index === undefined;
  const [visible, setVisible] = useState(!card);
  const src = exercise.image_urls?.[index ?? 0];
  const t = labels[language];

  // Native lazy loading alone can fetch several screens below the fold.
  useEffect(() => {
    if (!card || !src || !frame.current) return;
    if (!("IntersectionObserver" in window)) { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [card, src]);
  return (
    <div ref={frame} className="flex aspect-[3/2] items-center justify-center overflow-hidden bg-neutral-950 text-sm text-neutral-300">
      {!src || failed ? t.noImages : visible && (
        <img
          className="h-full w-full object-contain"
          src={src}
          srcSet={card ? `/_next/image?url=${encodeURIComponent(src)}&w=384&q=70 1x` : undefined}
          alt={`${exercise.name_en} — ${index ? t.finish : t.start}`}
          loading={card ? "lazy" : "eager"}
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

export function ExerciseLibrary() {
  const { language } = useApp();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState("");
  const [equipment, setEquipment] = useState("");
  const [difficulty, setDifficulty] = useState<ExerciseDifficulty | "">("");
  const [options, setOptions] = useState<{ muscles: string[]; equipment: string[] }>({ muscles: [], equipment: [] });
  const [exercises, setExercises] = useState<ExerciseRecord[]>([]);
  const [selected, setSelected] = useState<ExerciseRecord | null>(null);
  const [preview, setPreview] = useState<ExerciseRecord | null>(null);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const t = labels[language];
  const closeDetails = useCallback(() => setSelected(null), []);

  useEffect(() => {
    void exerciseFilterOptions().then(setOptions).catch(() => { setError(true); setLoading(false); });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchExercises({ query, muscle, equipment, difficulty }).then((rows) => {
        if (cancelled) return;
        setExercises(rows);
        setPreview(rows[0] ?? null);
        setShown(PAGE_SIZE);
        setLoading(false);
      }).catch(() => { if (!cancelled) { setError(true); setLoading(false); } });
    }, query ? 120 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, muscle, equipment, difficulty]);

  const ar = language === "ar";
  const muscleLabel = (name: string) => ar ? muscleNames[name] ?? name : name;
  const equipmentLabel = (name: string) => ar ? equipmentNames[name] ?? name : name;
  const reset = () => {
    setQuery("");
    setMuscle("");
    setEquipment("");
    setDifficulty("");
  };

  return (
    <main id="main-content" lang={language} dir={ar ? "rtl" : "ltr"} className="app-page">
      <div className="grid items-center gap-6 md:grid-cols-[minmax(0,1fr)_minmax(320px,40%)] lg:gap-12">
        <section aria-labelledby="library-title">
          <h1 id="library-title" className="page-heading">{t.title}</h1>
          <p className="muted my-4 leading-7">{t.intro}</p>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
            <label className="field-label col-span-full">
              {t.search}
              <span className="relative mt-2 block">
                <Search size={18} aria-hidden="true" className="muted pointer-events-none absolute start-4 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={ar ? "صدر، دمبل، Bench Press…" : "Bench press, chest, dumbbell…"}
                  className="field bg-[var(--surface)]! ps-11!"
                />
              </span>
            </label>
            <label className="field-label col-span-full lg:col-span-1">
              {t.muscle}
              <select className="field mt-2 bg-[var(--surface)]!" value={muscle} onChange={(event) => setMuscle(event.target.value)}>
                <option value="">{t.all}</option>
                {options.muscles.map((value) => <option key={value} value={value}>{muscleLabel(value)}</option>)}
              </select>
            </label>
            <label className="field-label min-w-0">
              {t.equipment}
              <select className="field mt-2 bg-[var(--surface)]!" value={equipment} onChange={(event) => setEquipment(event.target.value)}>
                <option value="">{t.all}</option>
                {options.equipment.map((value) => <option key={value} value={value}>{equipmentLabel(value)}</option>)}
              </select>
            </label>
            <label className="field-label">
              {t.difficulty}
              <select
                className="field mt-2 bg-[var(--surface)]!"
                value={difficulty}
                onChange={(event) => setDifficulty(event.target.value as ExerciseDifficulty | "")}
              >
                <option value="">{t.all}</option>
                {(["beginner", "intermediate", "advanced"] as const).map((value) => <option key={value} value={value}>{t[value]}</option>)}
              </select>
            </label>
          </div>
        </section>
        <section className="panel space-y-3 p-4 text-center" aria-labelledby="muscle-preview">
          <h2 id="muscle-preview" className="text-sm">
            <span className="muted">{t.preview}</span>{" "}
            {preview && <bdi dir="ltr" lang="en" className="block font-bold">{preview.name_en}</bdi>}
          </h2>
          <ExerciseMuscles
            language={language}
            primary={muscle || preview?.primary_muscle}
            secondary={preview?.secondary_muscles}
            onSelect={(name) => setMuscle(muscle === name ? "" : name)}
          />
        </section>
      </div>

      <div className="flex min-h-20 items-center justify-between gap-4">
        <p role="status" className="muted text-sm">{loading ? t.loading : `${t.results} (${exercises.length})`}</p>
        {(query || muscle || equipment || difficulty) && (
          <button type="button" className="button button-secondary" onClick={reset}>
            <X size={15} aria-hidden="true" />{t.reset}
          </button>
        )}
      </div>
      {error ? <p role="alert" className="panel p-5">{t.error}</p> : !loading && !exercises.length ? <p>{t.empty}</p> : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {exercises.slice(0, shown).map((exercise) => (
            <article
              key={exercise.id}
              className="panel flex flex-col overflow-hidden"
              onMouseEnter={() => setPreview(exercise)}
              onFocus={() => setPreview(exercise)}
            >
              <ExercisePhoto exercise={exercise} language={language} />
              <div className="flex flex-1 flex-col gap-3 p-4">
                <p className="text-xs text-[var(--accent-ink)]">
                  {exercise.primary_muscle && `${muscleLabel(exercise.primary_muscle)} · `}{t[exercise.difficulty]}
                </p>
                <h2 className="text-lg font-semibold leading-7">
                  <bdi dir="ltr" lang="en">{exercise.name_en}</bdi>
                </h2>
                <p className="muted text-sm">{exercise.equipment.map(equipmentLabel).join(" · ")}</p>
                <div className="mt-auto flex flex-col gap-2 pt-1">
                  <button type="button" className="button button-primary w-full" onClick={() => setSelected(exercise)}>
                    {t.instructions}
                  </button>
                  <FormVideoLink exercise={exercise} language={language} />
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {shown < exercises.length && <div className="my-8 text-center">
        <button type="button" onClick={() => setShown((count) => count + PAGE_SIZE)} className="button button-primary">{t.more}</button>
      </div>}
      <p className="muted mt-8 text-sm leading-7">{t.sample}</p>
      {selected && <ExerciseDetails exercise={selected} language={language} onClose={closeDetails} />}
    </main>
  );
}

function ExerciseDetails({ exercise, language, onClose }: ExerciseProps & { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const t = labels[language];
  const [instructions, setInstructions] = useState<string | null | undefined>(exercise.instructions_en);
  useEffect(() => {
    if (exercise.instructions_en) return;
    let active = true;
    void import("@/data/exercises-full.json").then(({ default: catalog }) => {
      const text = catalog.find(row => row.slug === exercise.slug)?.instructions_en;
      if (active) setInstructions(text || null);
    }).catch(() => { if (active) setInstructions(null); });
    return () => { active = false; };
  }, [exercise]);

  const [alternatives, setAlternatives] = useState<ExerciseRecord[]>([]);
  useEffect(() => {
    let cancelled = false;
    setAlternatives([]);
    const slugs = exercise.safe_alternatives ?? [];
    if (slugs.length) {
      void db.exercises.where("slug").anyOf(slugs).toArray().then((rows) => {
        if (!cancelled) setAlternatives(rows.filter((row) => row.is_active));
      }).catch(() => { /* Keep the exercise's screening guidance if local alternatives cannot be read. */ });
    }
    return () => { cancelled = true; };
  }, [exercise]);
  useEffect(() => {
    const dialog = dialogRef.current!;
    const active = document.activeElement as HTMLElement | null;
    dialog.showModal();
    const cancel = (event: Event) => { event.preventDefault(); onClose(); };
    dialog.addEventListener("cancel", cancel);
    return () => { dialog.removeEventListener("cancel", cancel); dialog.close(); active?.focus(); };
  }, [onClose]);
  const ar = language === "ar";
  const injuries = [...new Set(exercise.contraindications.map((tag) =>
    screeningLabels[tag]?.[language] ?? (ar ? "إصابة محتاجة مراجعة" : "An injury that needs review")
  ))];
  return (
    <dialog
      ref={dialogRef}
      id="exercise-details"
      aria-labelledby="detail-name"
      className="fixed m-auto max-h-[90dvh] w-[min(94vw,980px)] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 text-[var(--ink)] backdrop:bg-[var(--overlay)] sm:p-7"
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
    >
      <div className="mb-5 flex items-start justify-between gap-4">
        <h2 id="detail-name" className="text-2xl leading-tight font-semibold">
          <bdi lang="en" dir="ltr">{exercise.name_en}</bdi>
        </h2>
        <button type="button" onClick={onClose} aria-label={t.close} className="button button-secondary shrink-0">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(290px,36%)]">
        <section className="rounded-xl bg-[var(--canvas)] p-3 text-center md:order-last">
          <h3 className="mb-3 text-sm font-semibold">{t.preview}</h3>
          <ExerciseMuscles language={language} primary={exercise.primary_muscle} secondary={exercise.secondary_muscles} />
        </section>
        <div className="min-w-0">
          <FormVideoLink exercise={exercise} language={language} />
          {exercise.image_urls?.length ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {exercise.image_urls.map((src, index) => (
                <figure key={src}>
                  <div className="overflow-hidden rounded-xl">
                    <ExercisePhoto exercise={exercise} language={language} index={index} />
                  </div>
                  <figcaption className="muted mt-1 text-sm">{index === 0 ? t.start : t.finish}</figcaption>
                </figure>
              ))}
            </div>
          ) : <p className="muted mt-4">{t.noImages}</p>}
          <h3 className="mt-5 mb-2 font-semibold">{t.instructions}</h3>
          <p className="text-sm leading-7 whitespace-pre-line">
            {ar ? egyptianTechnique(exercise) : instructions === undefined ? "Loading instructions…"
              : instructions ?? "Instructions are unavailable. Reopen this exercise when connected."}
          </p>
          {ar && instructions && (
            <details className="mt-2 text-sm">
              <summary className="muted cursor-pointer py-2">شوف الخطوات بالإنجليزي</summary>
              <p lang="en" dir="ltr" className="leading-7 whitespace-pre-line">{instructions}</p>
            </details>
          )}
          {!!injuries.length && (
            <>
              <h3 className="mt-5 mb-2 font-semibold">{t.injuries}</h3>
              <p className="text-sm text-[var(--warning)]">{injuries.join(" · ")}</p>
            </>
          )}
          {!!alternatives.length && (
            <>
              <h3 className="mt-5 mb-2 font-semibold">{t.alternative}</h3>
              <p className="muted text-sm">
                <bdi lang="en" dir="ltr">{alternatives.map((alternative) => alternative.name_en).join(" · ")}</bdi>
              </p>
            </>
          )}
          <p className="muted mt-5 text-sm leading-6">{t.sample}</p>
        </div>
      </div>
    </dialog>
  );
}
