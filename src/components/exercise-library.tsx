"use client";

import { useCallback, useEffect, useState } from "react";
import { db, type ExerciseRecord, type ExerciseDifficulty } from "@/lib/offline/db";
import { exerciseFilterOptions, searchExercises } from "@/lib/offline/exercise-search";
import { cn } from "@/lib/utils";
import { useApp } from "@/components/app/AppProvider";

const labels = {
  en: {
    title: "Every movement. One library.", intro: "Real exercise photography. Clear technique. Ready for your next session.",
    search: "Search exercises, muscles or equipment", muscle: "Muscle", equipment: "Equipment", difficulty: "Level", all: "All", loading: "Preparing your library…", start: "Start", finish: "Finish", instructions: "Technique", alternative: "Candidate alternatives", injuries: "Screening tags", sample: "Automated screening tags are prompts to reassess a movement; candidate alternatives need the same screening.",
    noImages: "Photos are unavailable for this exercise", empty: "No exercises match these filters.", more: "Show more exercises", error: "Your exercise library could not be opened. Please try again.",
    beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced", selected: "Selected exercise", close: "Close exercise details",
  },
  ar: {
    title: "كل حركة. في مكتبة واحدة.", intro: "صور حقيقية للتمارين. أداء واضح. وجاهزية لجلستك القادمة.",
    search: "ابحث عن تمرين أو عضلة أو أداة", muscle: "العضلة", equipment: "الأدوات", difficulty: "المستوى", all: "الكل", loading: "جارٍ تجهيز مكتبتك…", start: "البداية", finish: "النهاية", instructions: "طريقة الأداء", alternative: "بدائل مقترحة", injuries: "وسوم المراجعة", sample: "وسوم المراجعة الآلية تذكير بتقييم ملاءمة الحركة؛ وتحتاج البدائل المقترحة إلى المراجعة نفسها.",
    noImages: "صور هذا التمرين غير متاحة", empty: "لا توجد تمارين تطابق هذه المرشحات.", more: "عرض المزيد من التمارين", error: "تعذّر فتح مكتبة تمارينك. حاول مرة أخرى.",
    beginner: "مبتدئ", intermediate: "متوسط", advanced: "متقدم", selected: "التمرين المحدد", close: "إغلاق تفاصيل التمرين",
  },
};

const screeningLabels: Record<string, { en: string; ar: string }> = {
  lower_back: { en: "Lower back / disc", ar: "أسفل الظهر / الغضروف" },
  knee_pain: { en: "Knee pain", ar: "ألم الركبة" },
  shoulder_impingement: { en: "Shoulder impingement", ar: "انحشار الكتف" },
  elbow_pain: { en: "Elbow pain", ar: "ألم المرفق" },
  wrist_pain: { en: "Wrist pain", ar: "ألم الرسغ" },
  hip_pain: { en: "Hip pain", ar: "ألم الورك" },
  ankle_achilles: { en: "Ankle / Achilles concerns", ar: "مشكلات الكاحل / وتر أخيل" },
  balance_limitations: { en: "Balance limitations", ar: "صعوبات التوازن" },
};

export function ExerciseLibrary() {
  const { language } = useApp();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState("");
  const [equipment, setEquipment] = useState("");
  const [difficulty, setDifficulty] = useState<ExerciseDifficulty | "">("");
  const [options, setOptions] = useState({ muscles: [] as string[], equipment: [] as string[], muscleLabels: {} as Record<string, string>, equipmentLabels: {} as Record<string, string>, count: 0 });
  const [exercises, setExercises] = useState<ExerciseRecord[]>([]);
  const [selected, setSelected] = useState<ExerciseRecord | null>(null);
  const [shown, setShown] = useState(24);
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
        setExercises(rows); setShown(24); setLoading(false);
      }).catch(() => { if (!cancelled) { setError(true); setLoading(false); } });
    }, query ? 120 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, muscle, equipment, difficulty]);

  const control = "min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--ink)] focus-visible:outline-[var(--focus)]";

  return (
    <main id="main-content" lang={language} dir={language === "ar" ? "rtl" : "ltr"} className="min-h-screen bg-[var(--canvas)] px-4 py-7 text-[var(--ink)] sm:px-8" style={{ fontFamily: language === "ar" ? "var(--arabic)" : "var(--body)" }}>
      <div className="mx-auto max-w-7xl">
        <section className="py-9 sm:py-12" aria-labelledby="library-title">
          <h1 id="library-title" className={cn("text-4xl font-bold sm:text-5xl", language === "ar" ? "leading-relaxed tracking-normal" : "leading-tight tracking-tight")}>{t.title}</h1>
          <p className="mt-4 max-w-2xl leading-7 text-[var(--muted)]">{t.intro}</p>
        </section>
        <section aria-label={t.search} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-sm text-[var(--muted)]">{t.search}<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={language === "en" ? "Bench press, chest, dumbbell…" : "صدر، دمبل، Bench Press…"} className={`${control} mt-2`} /></label>
          <label className="block text-sm text-[var(--muted)]">{t.muscle}<select value={muscle} onChange={(event) => setMuscle(event.target.value)} className={`${control} mt-2`}><option value="">{t.all}</option>{options.muscles.map((value) => <option key={value} value={value}>{language === "ar" ? options.muscleLabels[value] ?? value : value}</option>)}</select></label>
          <label className="block text-sm text-[var(--muted)]">{t.equipment}<select value={equipment} onChange={(event) => setEquipment(event.target.value)} className={`${control} mt-2`}><option value="">{t.all}</option>{options.equipment.map((value) => <option key={value} value={value}>{language === "ar" ? options.equipmentLabels[value] ?? value : value}</option>)}</select></label>
          <label className="block text-sm text-[var(--muted)]">{t.difficulty}<select value={difficulty} onChange={(event) => setDifficulty(event.target.value as ExerciseDifficulty | "")} className={`${control} mt-2`}><option value="">{t.all}</option>{(["beginner", "intermediate", "advanced"] as const).map((value) => <option key={value} value={value}>{t[value]}</option>)}</select></label>
        </section>
        <div className="py-5 text-sm text-[var(--muted)]" role="status" aria-live="polite">{loading && <p>{t.loading}</p>}</div>
        {error ? <p role="alert" className="rounded-xl border border-[var(--warning)] p-5">{t.error}</p> : !loading && !exercises.length ? <p className="py-12">{t.empty}</p> : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {exercises.slice(0, shown).map((exercise) => <article key={exercise.id} className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
              {exercise.image_urls?.[0] ? <img src={exercise.image_urls[0]} alt={`${exercise.name_en} — ${t.start}`} loading="lazy" decoding="async" className="aspect-[4/3] w-full bg-white object-contain" /> : <div className="flex aspect-[4/3] items-center justify-center bg-[var(--soft)] p-6 text-center text-sm text-[var(--muted)]">{t.noImages}</div>}
              <div className="p-5"><p className="text-xs text-[var(--accent-ink)]">{language === "ar" ? exercise.primary_muscle_ar ?? exercise.primary_muscle : exercise.primary_muscle} · {t[exercise.difficulty]}</p><h2 className="mt-2 min-h-14 text-lg font-semibold leading-7"><bdi dir="ltr" lang="en">{exercise.name_en}</bdi></h2>{language === "ar" && <p className="mt-2 text-sm text-[var(--muted)]">{exercise.name_ar}</p>}<p className="mt-2 truncate text-xs text-[var(--muted)]">{(language === "ar" ? exercise.equipment_ar ?? exercise.equipment : exercise.equipment).join(" · ")}</p><button type="button" onClick={() => setSelected(exercise)} className="mt-4 min-h-12 w-full rounded-xl border border-[var(--line)] px-4 text-sm font-semibold hover:border-[var(--accent-ink)]">{t.instructions} ↗</button></div>
            </article>)}
          </div>
        )}
        {shown < exercises.length && <button type="button" onClick={() => setShown(shown + 24)} className="mx-auto my-8 block min-h-12 rounded-xl bg-[var(--lime)] px-7 font-semibold text-[var(--on-accent)]">{t.more}</button>}
        <p className="my-8 max-w-3xl text-sm leading-7 text-[var(--muted)]">{t.sample}</p>
      </div>
      {selected && <ExerciseDetails exercise={selected} language={language} onClose={closeDetails} />}
    </main>
  );
}

function ExerciseDetails({ exercise, language, onClose }: { exercise: ExerciseRecord; language: "en" | "ar"; onClose: () => void }) {
  const t = labels[language];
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
    const dialog = document.getElementById("exercise-details") as HTMLDialogElement;
    const active = document.activeElement as HTMLElement | null;
    dialog.showModal();
    const cancel = (event: Event) => { event.preventDefault(); onClose(); };
    dialog.addEventListener("cancel", cancel);
    return () => { dialog.removeEventListener("cancel", cancel); dialog.close(); active?.focus(); };
  }, [onClose]);
  return <dialog id="exercise-details" aria-labelledby="detail-name" lang={language} dir={language === "ar" ? "rtl" : "ltr"} className="fixed m-auto max-h-[90dvh] w-[min(94vw,900px)] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)] backdrop:bg-[var(--overlay)] sm:p-8" onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) onClose(); }}>
    <div className="mb-6 flex items-start justify-between gap-4"><div><p className="text-xs text-[var(--accent-ink)]">{t.selected}</p><h2 id="detail-name" className="mt-2 text-2xl font-semibold"><bdi lang="en" dir="ltr">{exercise.name_en}</bdi></h2>{language === "ar" && <p className="mt-2 text-[var(--muted)]">{exercise.name_ar}</p>}</div><button autoFocus type="button" onClick={onClose} aria-label={t.close} className="min-h-12 min-w-12 rounded-xl border border-[var(--line)] text-xl">×</button></div>
    <div className="grid gap-4 sm:grid-cols-2">{exercise.image_urls?.map((src, index) => <figure key={src}><img src={src} alt={`${exercise.name_en} — ${index === 0 ? t.start : t.finish}`} className="aspect-[4/3] w-full rounded-xl bg-white object-contain" /><figcaption className="mt-2 text-sm text-[var(--muted)]">{index === 0 ? t.start : t.finish}</figcaption></figure>)}</div>
    {!exercise.image_urls?.length && <p className="my-5 text-[var(--muted)]">{t.noImages}</p>}
    <h3 className="mb-3 mt-7 font-semibold">{t.instructions}</h3><p className="whitespace-pre-line text-sm leading-8 text-[var(--ink)]">{language === "ar" ? exercise.instructions_ar : exercise.instructions_en}</p>
    {!!exercise.contraindications.length && <><h3 className="mb-2 mt-6 font-semibold">{t.injuries}</h3><p className="text-sm text-[var(--warning)]">{[...new Set(exercise.contraindications.map((tag) => screeningLabels[tag]?.[language] ?? (language === "ar" ? "تحتاج هذه الحركة إلى مراجعة ملاءمتها" : "Review whether this movement suits your needs")))].join(" · ")}</p></>}
    {!!alternatives.length && <><h3 className="mb-2 mt-6 font-semibold">{t.alternative}</h3><p className="text-sm text-[var(--muted)]">{alternatives.map((alternative, index) => <span key={alternative.id}>{index > 0 && " · "}<bdi lang={language === "ar" && alternative.name_ar ? "ar" : "en"} dir={language === "ar" && alternative.name_ar ? "rtl" : "ltr"}>{language === "ar" && alternative.name_ar ? alternative.name_ar : alternative.name_en}</bdi></span>)}</p></>}
    <p className="mb-2 mt-6 text-xs leading-6 text-[var(--muted)]">{t.sample}</p>
  </dialog>;
}
