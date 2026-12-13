"use client";

import { useCallback, useEffect, useState } from "react";
import type { ExerciseRecord, ExerciseDifficulty } from "@/lib/offline/db";
import { exerciseFilterOptions, searchExercises } from "@/lib/offline/exercise-search";
import { cn } from "@/lib/utils";

interface MediaStatus {
  state: "idle" | "caching" | "ready" | "partial" | "unavailable" | "storage_full";
  cached: number;
  total: number;
  failed: number;
}

const labels = {
  en: {
    title: "Every movement. One library.", intro: "Real exercise photography. Clear technique. Ready for your next session.",
    home: "IronPulse AI", dashboard: "Training lab", search: "Search exercises, muscles or equipment", muscle: "Muscle", equipment: "Equipment", difficulty: "Level", all: "All", loading: "Preparing your library…", results: "exercises", start: "Start", finish: "Finish", instructions: "Technique", alternative: "Candidate alternatives", injuries: "Screening tags", sample: "Automated screening tags are prompts to reassess a movement; candidate alternatives need the same screening.",
    ready: "All exercise photos saved for offline use", preparing: "Saving photos for offline use", retry: "Resume photo download", unavailable: "Connect to prepare photos for offline use", full: "Device storage is full. Free space and resume the download.", partial: "Some photos still need downloading", noImages: "No photographs supplied by the source", empty: "No exercises match these filters.", more: "Show more exercises", error: "This browser could not open the offline library. Enable site storage and try again.",
    beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced", nameAr: "Arabic cues", selected: "Selected exercise", close: "Close exercise details", offline: "Offline search uses the catalog on this device.", progress: "Media files saved", library: "Exercise library",
  },
  ar: {
    title: "كل حركة. في مكتبة واحدة.", intro: "صور حقيقية للتمارين. أداء واضح. وجاهزية لجلستك القادمة.",
    home: "آيرون بالس", dashboard: "مختبر التدريب", search: "ابحث عن تمرين أو عضلة أو أداة", muscle: "العضلة", equipment: "الأدوات", difficulty: "المستوى", all: "الكل", loading: "جارٍ تجهيز مكتبتك…", results: "تمرين", start: "البداية", finish: "النهاية", instructions: "طريقة الأداء", alternative: "بدائل مقترحة", injuries: "وسوم المراجعة", sample: "وسوم المراجعة الآلية تذكير بتقييم ملاءمة الحركة؛ وتحتاج البدائل المقترحة إلى المراجعة نفسها.",
    ready: "حُفظت جميع صور التمارين للاستخدام دون اتصال", preparing: "جارٍ حفظ الصور للاستخدام دون اتصال", retry: "استئناف تنزيل الصور", unavailable: "اتصل بالإنترنت لتجهيز الصور للاستخدام دون اتصال", full: "مساحة الجهاز ممتلئة. أفرغ مساحة ثم استأنف التنزيل.", partial: "لم يكتمل تنزيل بعض الصور", noImages: "لم يوفّر المصدر صوراً لهذا التمرين", empty: "لا توجد تمارين تطابق هذه المرشحات.", more: "عرض المزيد من التمارين", error: "تعذّر فتح المكتبة المحلية. اسمح للموقع باستخدام التخزين وأعد المحاولة.",
    beginner: "مبتدئ", intermediate: "متوسط", advanced: "متقدم", nameAr: "إرشادات عربية", selected: "التمرين المحدد", close: "إغلاق تفاصيل التمرين", offline: "يستخدم البحث دون اتصال المكتبة المحفوظة على هذا الجهاز.", progress: "ملفات الوسائط المحفوظة", library: "مكتبة التمارين",
  },
};

export function ExerciseLibrary() {
  const [language, setLanguage] = useState<"en" | "ar">("ar");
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
  const [media, setMedia] = useState<MediaStatus>({ state: "idle", cached: 0, total: 0, failed: 0 });
  const t = labels[language];
  const closeDetails = useCallback(() => setSelected(null), []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem("ironpulse-library-language");
      if (stored === "en" || stored === "ar") setLanguage(stored);
    } catch { /* Storage may be unavailable. */ }
    void exerciseFilterOptions().then(setOptions).catch(() => { setError(true); setLoading(false); });
    if (!("serviceWorker" in navigator)) return;
    const listener = (event: MessageEvent) => {
      if (event.data?.type === "EXERCISE_MEDIA_PROGRESS") setMedia(event.data as MediaStatus);
    };
    navigator.serviceWorker.addEventListener("message", listener);
    void navigator.serviceWorker.ready.then((registration) => {
      (navigator.serviceWorker.controller ?? registration.active)?.postMessage({ type: "GET_EXERCISE_MEDIA_STATUS" });
    });
    return () => navigator.serviceWorker.removeEventListener("message", listener);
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

  function changeLanguage() {
    const next = language === "en" ? "ar" : "en";
    setLanguage(next);
    try { localStorage.setItem("ironpulse-library-language", next); } catch { /* Preference remains in memory. */ }
  }

  function resumeMedia() {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.ready.then((registration) => {
      (navigator.serviceWorker.controller ?? registration.active)?.postMessage({ type: "CACHE_EXERCISE_MEDIA" });
    });
  }

  const mediaMessage = media.state === "ready" ? t.ready : media.state === "caching" ? t.preparing
    : media.state === "storage_full" ? t.full : media.state === "partial" ? t.partial : t.unavailable;
  const control = "min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--ink)] focus-visible:outline-[var(--focus)]";

  return (
    <main id="main-content" lang={language} dir={language === "ar" ? "rtl" : "ltr"} className="min-h-screen bg-[var(--canvas)] px-4 py-7 text-[var(--ink)] sm:px-8" style={{ fontFamily: language === "ar" ? "var(--arabic)" : "var(--body)" }}>
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-6">
          <a href="/" className="flex min-h-12 items-center text-lg font-bold tracking-tight"><bdi lang="en" dir="ltr">IRONPULSE<span className="text-[var(--accent-ink)]"> / AI</span></bdi></a>
          <nav className="flex flex-wrap items-center gap-3" aria-label={t.library}>
            <a href="/demo" className="inline-flex min-h-12 items-center rounded-xl border border-[var(--line)] px-4 text-sm">{t.dashboard} ↗</a>
            <button type="button" onClick={changeLanguage} className="min-h-12 rounded-xl bg-[var(--lime)] px-4 font-semibold text-[var(--on-accent)]" lang={language === "en" ? "ar" : "en"}>{language === "en" ? "العربية" : "English"}</button>
          </nav>
        </header>
        <section className="py-9 sm:py-12" aria-labelledby="library-title">
          <p className="mb-3 text-xs text-[var(--accent-ink)]"><bdi lang="en" dir="ltr">KINETIC LAB</bdi> / {t.library}</p>
          <h1 id="library-title" className={cn("text-4xl font-bold sm:text-5xl", language === "ar" ? "leading-relaxed tracking-normal" : "leading-tight tracking-tight")}>{t.title}</h1>
          <p className="mt-4 max-w-2xl leading-7 text-[var(--muted)]">{t.intro}</p>
          <p className="mt-2 text-sm text-[var(--muted)]">{t.offline}</p>
        </section>
        <section aria-label={t.progress} className="mb-7 rounded-2xl border border-[var(--line)] bg-[var(--soft)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div role="status" aria-live="polite"><p className="font-semibold">{mediaMessage}</p>{media.total > 0 && <p className="mt-1 text-sm text-[var(--muted)]"><bdi className="mono" dir="ltr">{media.cached.toLocaleString()} / {media.total.toLocaleString()}</bdi> · {t.progress}</p>}</div>
            {media.state !== "ready" && <button type="button" onClick={resumeMedia} className="min-h-12 rounded-xl border border-[var(--accent-ink)] px-4 text-sm font-semibold text-[var(--accent-ink)]">{t.retry}</button>}
          </div>
          {media.total > 0 && <progress className="mt-4 h-2 w-full accent-[var(--accent-ink)]" value={media.cached} max={media.total} aria-label={t.progress} />}
        </section>
        <section aria-label={t.search} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-sm text-[var(--muted)]">{t.search}<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={language === "en" ? "Bench press, chest, dumbbell…" : "صدر، دمبل، Bench Press…"} className={`${control} mt-2`} /></label>
          <label className="block text-sm text-[var(--muted)]">{t.muscle}<select value={muscle} onChange={(event) => setMuscle(event.target.value)} className={`${control} mt-2`}><option value="">{t.all}</option>{options.muscles.map((value) => <option key={value} value={value}>{language === "ar" ? options.muscleLabels[value] ?? value : value}</option>)}</select></label>
          <label className="block text-sm text-[var(--muted)]">{t.equipment}<select value={equipment} onChange={(event) => setEquipment(event.target.value)} className={`${control} mt-2`}><option value="">{t.all}</option>{options.equipment.map((value) => <option key={value} value={value}>{language === "ar" ? options.equipmentLabels[value] ?? value : value}</option>)}</select></label>
          <label className="block text-sm text-[var(--muted)]">{t.difficulty}<select value={difficulty} onChange={(event) => setDifficulty(event.target.value as ExerciseDifficulty | "")} className={`${control} mt-2`}><option value="">{t.all}</option>{(["beginner", "intermediate", "advanced"] as const).map((value) => <option key={value} value={value}>{t[value]}</option>)}</select></label>
        </section>
        <div className="flex flex-wrap items-center justify-between gap-3 py-5 text-sm text-[var(--muted)]" role="status"><p>{loading ? t.loading : <><bdi className="mono" dir="ltr">{exercises.length} / {options.count}</bdi> {t.results}</>}</p><a className="min-h-11 py-3 underline underline-offset-4" href="https://github.com/yuhonas/free-exercise-db" target="_blank" rel="noopener noreferrer" lang="en" dir="ltr">free-exercise-db · Unlicense</a></div>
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
  useEffect(() => {
    const dialog = document.getElementById("exercise-details") as HTMLDialogElement;
    const active = document.activeElement as HTMLElement | null;
    dialog.showModal();
    const cancel = (event: Event) => { event.preventDefault(); onClose(); };
    dialog.addEventListener("cancel", cancel);
    return () => { dialog.removeEventListener("cancel", cancel); dialog.close(); active?.focus(); };
  }, [onClose]);
  return <dialog id="exercise-details" aria-labelledby="detail-name" lang={language} dir={language === "ar" ? "rtl" : "ltr"} className="fixed m-auto max-h-[90dvh] w-[min(94vw,900px)] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)] backdrop:bg-[var(--overlay)] sm:p-8" onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) onClose(); }}>
    <header className="mb-6 flex items-start justify-between gap-4"><div><p className="text-xs text-[var(--accent-ink)]">{t.selected}</p><h2 id="detail-name" className="mt-2 text-2xl font-semibold"><bdi lang="en" dir="ltr">{exercise.name_en}</bdi></h2>{language === "ar" && <p className="mt-2 text-[var(--muted)]">{exercise.name_ar}</p>}</div><button autoFocus type="button" onClick={onClose} aria-label={t.close} className="min-h-12 min-w-12 rounded-xl border border-[var(--line)] text-xl">×</button></header>
    <div className="grid gap-4 sm:grid-cols-2">{exercise.image_urls?.map((src, index) => <figure key={src}><img src={src} alt={`${exercise.name_en} — ${index === 0 ? t.start : t.finish}`} className="aspect-[4/3] w-full rounded-xl bg-white object-contain" /><figcaption className="mt-2 text-sm text-[var(--muted)]">{index === 0 ? t.start : t.finish}</figcaption></figure>)}</div>
    {!exercise.image_urls?.length && <p className="my-5 text-[var(--muted)]">{t.noImages}</p>}
    <h3 className="mb-3 mt-7 font-semibold">{t.instructions}</h3><p className="whitespace-pre-line text-sm leading-8 text-[var(--ink)]">{language === "ar" ? exercise.instructions_ar : exercise.instructions_en}</p>
    {!!exercise.contraindications.length && <><h3 className="mb-2 mt-6 font-semibold">{t.injuries}</h3><p className="text-sm text-[var(--warning)]"><bdi lang="en" dir="ltr">{exercise.contraindications.join(" · ")}</bdi></p></>}
    {!!exercise.safe_alternatives?.length && <><h3 className="mb-2 mt-6 font-semibold">{t.alternative}</h3><p lang="en" dir="ltr" className="text-sm text-[var(--muted)]">{exercise.safe_alternatives.map((slug) => slug.replaceAll("-", " ")).join(" · ")}</p></>}
    <p className="mb-2 mt-6 text-xs leading-6 text-[var(--muted)]">{t.sample}</p>
  </dialog>;
}
