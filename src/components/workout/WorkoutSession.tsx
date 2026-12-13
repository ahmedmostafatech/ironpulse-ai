"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, ArrowRight, Check, CheckCheck, ChevronRight, Dumbbell, ShieldCheck, Undo2, WifiOff } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type WorkoutLogRecord, type WorkoutPlanRecord } from "@/lib/offline/db";
import { getOfflineOwner, logWorkoutSet, undoWorkoutSet } from "@/lib/offline/sync";
import { createClient } from "@/lib/supabase/browser";
import { estimateStartingLoad, isEligibleExercise } from "@/lib/ai/loads";
import type { Exercise, UserProfile } from "@/lib/ai/schemas";
import fullCatalog from "@/data/exercises-full.json";
import { cn } from "@/lib/utils";
import { RestTimer, type RestTimerHandle } from "./RestTimer";
import "./workout.css";

interface PlannedExercise {
  exercise_id: string;
  exercise_slug?: string;
  name_en?: string;
  name_ar?: string;
  sets: number;
  reps_min: number;
  reps_max: number;
  rest_seconds: number;
  starting_weight_kg: number;
  load_unit?: Exercise["load_unit"];
  load_status?: string;
  rep_unit?: "repetitions" | "seconds";
  notes?: string;
}

interface TrainingDay { day: number; name: string; exercises: PlannedExercise[] }
interface SessionMeta { session_id: string; tracked_on: string; exercise_slot: number }
// The media importer and its verification pass validate this bundled catalog.
const catalog = fullCatalog as unknown as Exercise[];
const catalogBySlug = new Map(catalog.map((exercise) => [exercise.slug, exercise]));
const injuryTags = new Set(["lower_back", "knee_pain", "shoulder_impingement", "elbow_pain", "wrist_pain", "hip_pain", "ankle_achilles", "balance_limitations"]);

function eligibleAlternative(profile: UserProfile, exercise: Exercise): boolean {
  return isEligibleExercise(profile, exercise) && !(profile.conditions.includes("high_blood_pressure")
    && (exercise.rep_unit === "seconds" || /^(anti_|trunk_)/.test(exercise.movement_pattern)));
}

function cairoDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function trainingDay(plan: WorkoutPlanRecord | null | undefined, dayNumber: number): TrainingDay | null {
  const days = plan?.plan.days;
  if (!Array.isArray(days)) return null;
  const day = days.find((value: unknown) => value !== null && typeof value === "object" && "day" in value && value.day === dayNumber);
  if (!day || typeof day.name !== "string" || !Array.isArray(day.exercises) || !day.exercises.length) return null;
  if (day.exercises.some((exercise: PlannedExercise) => !exercise || typeof exercise.exercise_id !== "string"
    || !Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 8
    || !Number.isFinite(exercise.starting_weight_kg) || exercise.starting_weight_kg < 0
    || !Number.isFinite(exercise.reps_min) || !Number.isFinite(exercise.reps_max)
    || exercise.reps_min < 1 || exercise.reps_max < exercise.reps_min
    || !Number.isFinite(exercise.rest_seconds))) return null;
  return day as TrainingDay;
}

function sessionMeta(log: WorkoutLogRecord): SessionMeta | null {
  try {
    const value = JSON.parse(log.notes ?? "null") as SessionMeta | null;
    return value && typeof value.session_id === "string" && typeof value.tracked_on === "string"
      && Number.isInteger(value.exercise_slot) ? value : null;
  } catch { return null; }
}

function ExercisePhotos({ slug, name }: { slug?: string; name: string }) {
  const { t } = useApp();
  const [unavailable, setUnavailable] = useState(false);
  const images = slug ? catalogBySlug.get(slug)?.image_urls : undefined;
  if (!images || images.length < 2 || unavailable) return <div className="exercise-photo-unavailable"><Dumbbell size={42} /><p>{t("Movement photos are unavailable for this exercise.", "صور الحركة غير متاحة لهذا التمرين.")}</p></div>;
  return <div className="exercise-photos">
    {[0, 1].map((position) => <figure key={position}>
      <img src={images[position]} alt={`${name} — ${position === 0 ? t("starting position", "وضع البداية") : t("ending position", "وضع النهاية")}`} width={600} height={600} decoding="async" onError={() => setUnavailable(true)} />
      <figcaption><bdi className="mono" dir="ltr">0{position + 1}</bdi>{position === 0 ? t("START", "البداية") : t("FINISH", "النهاية")}</figcaption>
    </figure>)}
  </div>;
}

function SetRow({ number, exercise, existing, busy, youth, onLog, onUndo }: {
  number: number;
  exercise: PlannedExercise;
  existing?: WorkoutLogRecord;
  busy: boolean;
  youth: boolean;
  onLog: (weight: number, reps: number) => Promise<void>;
  onUndo: () => Promise<void>;
}) {
  const { t } = useApp();
  const [weight, setWeight] = useState(String(existing?.weight_kg ?? (youth ? 0 : exercise.starting_weight_kg)));
  const [reps, setReps] = useState(String(existing?.reps ?? exercise.reps_min));
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const log = async () => {
    if (!form.current?.reportValidity()) return;
    const weightValue = Number(weight);
    const repsValue = Number(reps);
    if (!Number.isFinite(weightValue) || weightValue < 0 || weightValue > 500 || !Number.isInteger(repsValue) || repsValue < 1 || repsValue > 200 || (youth && weightValue !== 0)) return;
    setError("");
    try { await onLog(weightValue, repsValue); }
    catch { setError(t("This set could not be saved. Try again.", "تعذّر حفظ المجموعة. حاول مجددًا.")); }
  };
  return <div className={cn("gym-set", existing && "gym-set-complete")}>
    <form ref={form} onSubmit={(event) => { event.preventDefault(); void log(); }}>
      <span className="gym-set-number mono"><bdi dir="ltr">{String(number).padStart(2, "0")}</bdi></span>
      <label><span className="gym-sr-only">{t("Set", "المجموعة")} {number} — {t("weight in kilograms", "الوزن بالكيلوغرام")}</span><input type="number" inputMode="decimal" min={0} max={youth ? 0 : 500} step={0.5} value={existing?.weight_kg ?? (youth ? 0 : weight)} onChange={(event) => setWeight(event.target.value)} required disabled={!!existing || youth || busy} aria-label={`${t("Set", "المجموعة")} ${number}: ${t("weight in kilograms", "الوزن بالكيلوغرام")}`} /></label>
      <label><span className="gym-sr-only">{t("Set", "المجموعة")} {number} — {exercise.rep_unit === "seconds" ? t("hold in seconds", "مدة الثبات بالثواني") : t("repetitions", "التكرارات")}</span><input type="number" inputMode="numeric" min={1} max={200} step={1} value={existing?.reps ?? reps} onChange={(event) => setReps(event.target.value)} required disabled={!!existing || busy} aria-label={`${t("Set", "المجموعة")} ${number}: ${exercise.rep_unit === "seconds" ? t("seconds", "الثواني") : t("repetitions", "التكرارات")}`} /></label>
      {existing ? <button className="button gym-log-button" type="button" disabled={busy} onClick={() => { setError(""); void onUndo().catch(() => setError(t("This set could not be undone. Try again.", "تعذّر إلغاء المجموعة. حاول مجددًا."))); }} aria-label={`${t("Undo set", "إلغاء المجموعة")} ${number}`}><Check size={17} /><span>{t("Logged", "مُسجّلة")}</span><Undo2 size={14} /></button>
        : <button className="button gym-log-button" type="submit" disabled={busy}><Check size={17} /><span>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Log set", "تسجيل")}</span></button>}
    </form>
    {error && <p role="alert" className="gym-set-error">{error}</p>}
  </div>;
}

export function WorkoutSession({ sessionId }: { sessionId: string }) {
  const { ready, userId, t } = useApp();
  if (!ready) return <main id="main-content" className="app-page workout-page"><p role="status">{t("Opening your training space…", "جارٍ فتح مساحة تدريبك…")}</p></main>;
  if (!userId) return <main id="main-content" className="app-page workout-page"><div className="panel gym-empty"><Dumbbell size={32} /><h1>{t("Your workout stays with you.", "تمرينك دائمًا معك.")}</h1><p>{t("Sign in to load your personal training plan.", "سجّل الدخول لفتح خطتك الشخصية.")}</p><Link className="button button-primary" href={`/login?next=${encodeURIComponent(`/workout/${sessionId}`)}`}>{t("Continue with Google", "المتابعة باستخدام Google")}</Link></div></main>;
  return <OwnedWorkout key={`${userId}:${sessionId}`} sessionId={sessionId} ownerId={userId} />;
}

function OwnedWorkout({ sessionId, ownerId }: { sessionId: string; ownerId: string }) {
  const { profile, t, language } = useApp();
  const [planId, dayString] = sessionId.split("__");
  const dayNumber = Number(dayString);
  const validSession = /^[0-9a-f-]{36}$/i.test(planId) && Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 7;
  const [date, setDate] = useState(cairoDate);
  const [activeIndex, setActiveIndex] = useState(0);
  const [swaps, setSwaps] = useState<Record<number, string>>({});
  const [storageReady, setStorageReady] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [loadError, setLoadError] = useState<"storage" | "remote" | null>(null);
  const [remoteChecked, setRemoteChecked] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const swapDialog = useRef<HTMLDialogElement>(null);
  const swapOpener = useRef<HTMLButtonElement>(null);
  const timer = useRef<RestTimerHandle>(null);
  const storageKey = `ironpulse:gym:${ownerId}:${sessionId}:${date}`;

  useEffect(() => {
    const update = () => { setDate(cairoDate()); setIsOffline(!navigator.onLine); };
    update();
    const interval = window.setInterval(update, 30_000);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { clearInterval(interval); window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  useEffect(() => {
    setStorageReady(false);
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      setActiveIndex(Number.isInteger(value.activeIndex) && value.activeIndex >= 0 && value.activeIndex < 12 ? value.activeIndex : 0);
      const restored: Record<number, string> = {};
      if (value.swaps && typeof value.swaps === "object") for (const [key, slug] of Object.entries(value.swaps)) {
        if (Number.isInteger(Number(key)) && typeof slug === "string" && catalogBySlug.has(slug)) restored[Number(key)] = slug;
      }
      setSwaps(restored);
    } catch { setActiveIndex(0); setSwaps({}); }
    setStorageReady(true);
  }, [storageKey]);

  useEffect(() => {
    if (!storageReady) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ activeIndex, swaps })); } catch { /* IndexedDB set logging remains available. */ }
  }, [storageKey, storageReady, activeIndex, swaps]);

  const cached = useLiveQuery(async () => {
    if (!validSession) return null;
    try {
      const record = await db.active_plan.get(planId);
      return record?.owner_user_id === ownerId ? record : null;
    } catch { setLoadError("storage"); return null; }
  }, [planId, ownerId, validSession], undefined);

  useEffect(() => {
    if (cached !== null || !validSession) return;
    let stopped = false;
    const retrieve = async () => {
      if (!navigator.onLine) { if (!stopped) setRemoteChecked(true); return; }
      try {
        const { data, error } = await createClient().from("workout_plans").select("id,user_id,title,goal,plan,status,created_at,updated_at").eq("id", planId).eq("user_id", ownerId).maybeSingle();
        if (error) throw error;
        if (data && !stopped && getOfflineOwner() === ownerId) {
          const row: WorkoutPlanRecord = { ...data, owner_user_id: ownerId, updated_at: data.updated_at ?? data.created_at };
          await db.transaction("rw", db.active_plan, db.workout_plans, async () => {
            if (stopped || getOfflineOwner() !== ownerId) return;
            await db.active_plan.put(row);
            await db.workout_plans.put(row);
          });
        }
      } catch { if (!stopped) setLoadError("remote"); }
      finally { if (!stopped) setRemoteChecked(true); }
    };
    void retrieve();
    return () => { stopped = true; };
  }, [cached, planId, ownerId, validSession, isOffline]);

  const logs = useLiveQuery(async () => {
    try {
      return await db.workout_logs.where("workout_plan_id").equals(planId).filter((log) => {
        const meta = sessionMeta(log);
        return log.owner_user_id === ownerId && !log.is_deleted && meta?.session_id === sessionId && meta.tracked_on === date;
      }).toArray();
    } catch { return []; }
  }, [planId, ownerId, sessionId, date], []);

  const safeProfile = useMemo<UserProfile | null>(() => profile ? {
    age: profile.age ?? 30,
    height_cm: profile.height_cm ?? 170,
    weight_kg: profile.weight_kg ?? 70,
    sex_for_load_estimate: "unspecified",
    goal: profile.goal === "muscle_gain" ? "hypertrophy" : profile.goal === "strength" ? "strength" : "general_fitness",
    days_per_week: profile.days_per_week ?? 3,
    experience: "beginner",
    family_role: profile.family_role ?? "adult",
    injuries: (profile.injuries ?? []).filter((value) => injuryTags.has(value)) as UserProfile["injuries"],
    conditions: (profile.injuries ?? []).filter((value) => !injuryTags.has(value)).concat(profile.medical_notes ? [profile.medical_notes] : []),
    red_flags: [], language,
  } : null, [profile, language]);

  const day = trainingDay(cached, dayNumber);
  const exercises = useMemo(() => day?.exercises.map((original, index) => {
    const recorded = (logs ?? []).find((log) => sessionMeta(log)?.exercise_slot === index);
    const recordedCatalog = recorded?.exercise_slug ? catalogBySlug.get(recorded.exercise_slug) : undefined;
    if (recorded && recordedCatalog && recorded.exercise_slug !== original.exercise_slug) {
      return { ...original, exercise_id: recorded.exercise_id ?? recordedCatalog.slug,
        exercise_slug: recordedCatalog.slug, name_en: recorded.exercise_name_en, name_ar: recorded.exercise_name_ar ?? recordedCatalog.name_ar,
        starting_weight_kg: recorded.weight_kg, load_unit: recordedCatalog.load_unit, rep_unit: recordedCatalog.rep_unit,
        load_status: "requires_calibration", reps_min: recordedCatalog.rep_unit === "seconds" ? 20 : 8,
        reps_max: recordedCatalog.rep_unit === "seconds" ? 30 : 12 };
    }
    const swapped = swaps[index] ? catalogBySlug.get(swaps[index]) : undefined;
    const originalCatalog = original.exercise_slug ? catalogBySlug.get(original.exercise_slug) : undefined;
    if (!swapped || !safeProfile || !originalCatalog?.safe_alternatives.includes(swapped.slug) || !eligibleAlternative(safeProfile, swapped)) return original;
    return { ...original, exercise_id: swapped.slug, exercise_slug: swapped.slug, name_en: swapped.name_en, name_ar: swapped.name_ar,
      ...estimateStartingLoad(safeProfile, swapped), rep_unit: swapped.rep_unit,
      reps_min: swapped.rep_unit === "seconds" ? 20 : 8, reps_max: swapped.rep_unit === "seconds" ? 30 : 12 };
  }) ?? [], [day, swaps, safeProfile, logs]);
  const index = Math.min(activeIndex, Math.max(0, exercises.length - 1));
  const current = exercises[index];
  const details = current?.exercise_slug ? catalogBySlug.get(current.exercise_slug) : undefined;
  const originalSlug = day?.exercises[index]?.exercise_slug;
  const originalDetails = originalSlug ? catalogBySlug.get(originalSlug) : undefined;
  const alternatives = safeProfile && originalDetails ? originalDetails.safe_alternatives.map((slug) => catalogBySlug.get(slug)).filter((exercise): exercise is Exercise => !!exercise && exercise.slug !== current?.exercise_slug && eligibleAlternative(safeProfile, exercise)) : [];
  const completedFor = (slot: number) => (logs ?? []).filter((log) => sessionMeta(log)?.exercise_slot === slot);
  const totalSets = exercises.reduce((total, exercise) => total + exercise.sets, 0);
  const doneSets = exercises.reduce((total, exercise, slot) => total + Math.min(exercise.sets, new Set(completedFor(slot).map((log) => log.set_number)).size), 0);
  const finished = totalSets > 0 && doneSets === totalSets;
  const exerciseName = current ? (language === "ar" ? current.name_ar : current.name_en) || (language === "ar" ? details?.name_ar : details?.name_en) || t("Exercise", "التمرين") : "";
  const youth = safeProfile?.family_role === "youth";

  if (!validSession || (cached === null && remoteChecked) || (cached && !day) || loadError) return <main id="main-content" className="app-page workout-page"><div className="panel gym-empty"><Dumbbell size={34} /><h1>{t("Let’s find your workout.", "لنفتح تمرينك.")}</h1><p role={loadError ? "alert" : undefined}>{loadError === "storage" ? t("IndexedDB is unavailable. Enable browser storage to log a workout.", "التخزين المحلي غير متاح. فعّل تخزين المتصفح لتسجيل تمرينك.") : loadError === "remote" ? t("This plan could not be loaded. Reconnect and return from your dashboard.", "تعذّر تحميل الخطة. اتصل بالإنترنت وافتحها مجددًا من لوحتك.") : t("This session is unavailable on this device. Open your active plan from the dashboard.", "هذه الجلسة غير متاحة على هذا الجهاز. افتح خطتك النشطة من اللوحة.")}</p><Link className="button button-primary" href="/dashboard">{t("Back to dashboard", "العودة للوحة")}</Link></div></main>;
  if (!current || !storageReady || cached === undefined) return <main id="main-content" className="app-page workout-page"><p role="status">{t("Loading your saved workout…", "جارٍ تحميل تمرينك المحفوظ…")}</p></main>;

  const logSet = async (setNumber: number, weight: number, reps: number) => {
    if (busy !== null || !profile || getOfflineOwner() !== ownerId) return;
    setBusy(setNumber);
    const start = performance.now();
    try {
      await logWorkoutSet({ workout_plan_id: planId, exercise_id: current.exercise_id, exercise_slug: current.exercise_slug,
        exercise_name_en: current.name_en ?? details?.name_en ?? "Exercise", exercise_name_ar: current.name_ar ?? details?.name_ar,
        set_number: setNumber, weight_kg: weight, reps,
        notes: JSON.stringify({ session_id: sessionId, tracked_on: date, exercise_slot: index, rep_unit: current.rep_unit ?? "repetitions" }),
      });
      const milliseconds = Math.round(performance.now() - start);
      setStatus(t(`Set saved on this device in ${milliseconds} ms. Rest starts now.`, `حُفظت المجموعة على هذا الجهاز خلال ${milliseconds} ملّي ثانية. تبدأ الراحة الآن.`));
      try { navigator.vibrate?.(40); } catch { /* The visual confirmation remains available. */ }
      timer.current?.start(current.rest_seconds);
    } finally { setBusy(null); }
  };
  const undoSet = async (log: WorkoutLogRecord) => {
    setBusy(log.set_number);
    try { await undoWorkoutSet(log.id); setStatus(t("Set undone. You can edit and log it again.", "أُلغي تسجيل المجموعة. يمكنك تعديلها وتسجيلها مجددًا.")); }
    finally { setBusy(null); }
  };
  const closeSwap = () => { swapDialog.current?.close(); swapOpener.current?.focus({ preventScroll: true }); };

  return <main id="main-content" className="app-page workout-page">
    <div className="gym-page-heading"><div><Link href="/dashboard" className="gym-back"><ArrowLeft size={16} />{t("Command center", "مركز القيادة")}</Link><p className="eyebrow">{t("LIVE GYM MODE / YOUR PACE", "وضع الجيم / بإيقاعك")}</p><h1 className="page-heading">{day?.name}</h1></div><span className="gym-local-badge">{isOffline ? <WifiOff size={15} /> : <ShieldCheck size={15} />}{isOffline ? t("Offline · saved on device", "دون اتصال · محفوظ على الجهاز") : t("Device first · background sync", "حفظ محلي · مزامنة بالخلفية")}</span></div>
    <div className="gym-layout">
      <section className="gym-training" aria-labelledby="gym-exercise-name">
        <div className="gym-training-header"><p className="eyebrow">{t("EXERCISE", "التمرين")} <bdi className="mono" dir="ltr">{String(index + 1).padStart(2, "0")} / {String(exercises.length).padStart(2, "0")}</bdi></p><span className="gym-session-state">{finished ? t("All sets logged", "سُجلت كل المجموعات") : t("In progress", "جارٍ التدريب")}</span></div>
        <h2 id="gym-exercise-name">{exerciseName}</h2>
        <p className="gym-target"><bdi className="mono" dir="ltr">{current.sets} × {current.reps_min}{current.reps_max !== current.reps_min ? `–${current.reps_max}` : ""}</bdi> <span>{current.rep_unit === "seconds" ? t("seconds", "ثانية") : t("reps", "تكرار")}</span><span> / </span><bdi className="mono" dir="ltr">{current.starting_weight_kg} kg</bdi>{current.load_unit === "per_hand_kg" && <span>{t(" per hand", " لكل يد")}</span>}{current.load_unit === "assistance_kg" && <span>{t(" assistance", " مساعدة")}</span>}{current.load_unit === "added_kg" && <span>{t(" added load", " وزن إضافي")}</span>}</p>
        <ExercisePhotos key={current.exercise_slug ?? current.exercise_id} slug={current.exercise_slug} name={exerciseName} />
        <div className="gym-load-note"><ShieldCheck size={17} /><p>{youth ? t("Bodyweight only. Use controlled movement with a qualified adult supervising; stop if a joint hurts.", "وزن الجسم فقط. تحرّك بتحكم وتحت إشراف بالغ مؤهل، وتوقف عند ألم المفاصل.") : current.load_status === "requires_calibration" ? t("Calibrate with an unloaded warm-up and a qualified coach. Zero is a placeholder, not a machine weight recommendation.", "عاير الوزن بإحماء دون حمل وبمساعدة مدرب مؤهل. الصفر قيمة مبدئية وليس توصية لوزن الجهاز.") : t("Starting loads are estimates. Warm up, keep a comfortable range, and reduce the load if your technique changes.", "أوزان البداية تقديرية. قم بالإحماء وحافظ على مدى مريح وخفّف الحمل إذا تغيّرت التقنية.")}</p></div>
        <div className="gym-set-heading"><span>{t("SET", "المجموعة")}</span><span><bdi dir="ltr">kg</bdi></span><span>{current.rep_unit === "seconds" ? t("SECONDS", "الثواني") : t("REPS", "التكرارات")}</span><span>{t("COMPLETE", "التسجيل")}</span></div>
        <div className="gym-sets">{Array.from({ length: current.sets }, (_, setIndex) => {
          const existing = completedFor(index).find((log) => log.set_number === setIndex + 1);
          return <SetRow key={`${index}:${current.exercise_slug ?? current.exercise_id}:${setIndex}`} number={setIndex + 1} exercise={current} existing={existing} busy={busy !== null} youth={!!youth} onLog={(weight, reps) => logSet(setIndex + 1, weight, reps)} onUndo={async () => { if (existing) await undoSet(existing); }} />;
        })}</div>
        <RestTimer ref={timer} storageKey={`${storageKey}:rest`} />
        <div className="gym-training-footer"><div><strong className="mono"><bdi dir="ltr">{doneSets} / {totalSets}</bdi></strong><span>{t("sets logged", "مجموعات مسجّلة")}</span></div><progress value={doneSets} max={totalSets || 1} aria-label={t("Workout completion", "تقدّم التمرين")} /></div>
      </section>
      <aside className="gym-sidebar">
        <section className="panel gym-guardrails"><p className="eyebrow">{t("MOVE WITH CONFIDENCE", "تحرّك بثقة")}</p><h2>{t("Your joints come first.", "مفاصلك أولًا.")}</h2><p className="muted">{t("A movement doesn’t feel right? Choose a catalog alternative filtered against your profile.", "هل الحركة غير مريحة؟ اختر بديلًا من المكتبة بعد تصفيته وفق ملفك.")}</p><button ref={swapOpener} type="button" className="button button-secondary" onClick={() => swapDialog.current?.showModal()} disabled={completedFor(index).length > 0}><ShieldCheck size={18} />{t("Injury guardrail · swap", "بديل يراعي الإصابات")}</button>{completedFor(index).length > 0 && <p className="gym-small muted">{t("Undo this exercise’s sets to change its movement.", "ألغِ مجموعات هذا التمرين لتغيير الحركة.")}</p>}<p className="gym-small muted">{t("Stop with sharp pain, dizziness, or unusual breathlessness. Alternatives still need a comfortable, pain-free range.", "توقف عند الألم الحاد أو الدوار أو ضيق التنفس غير المعتاد. يجب أن يكون البديل مريحًا وخاليًا من الألم.")}</p></section>
        <section className="panel gym-session-list"><p className="eyebrow">{t("YOUR SESSION", "جلستك")}</p><ol>{exercises.map((exercise, slot) => {
          const complete = new Set(completedFor(slot).map((log) => log.set_number)).size >= exercise.sets;
          const known = exercise.exercise_slug ? catalogBySlug.get(exercise.exercise_slug) : undefined;
          return <li key={slot}><button type="button" className={cn("gym-exercise-link", slot === index && "gym-exercise-selected")} aria-current={slot === index ? "step" : undefined} onClick={() => setActiveIndex(slot)}><span className="mono">{complete ? <CheckCheck size={18} /> : <bdi dir="ltr">{String(slot + 1).padStart(2, "0")}</bdi>}</span><span>{(language === "ar" ? exercise.name_ar ?? known?.name_ar : exercise.name_en ?? known?.name_en) || t("Exercise", "التمرين")}{complete && <small>{t("Completed", "مكتمل")}</small>}</span><ChevronRight size={15} /></button></li>;
        })}</ol></section>
        <section className="panel gym-cues"><p className="eyebrow">{t("ONE GOOD REP AT A TIME", "تكرار متقن في كل مرة")}</p>{language === "ar" && details?.cues_ar ? <ul>{details.cues_ar.map((cue) => <li key={cue}>{cue}</li>)}</ul> : <><p>{t("Keep your movement controlled. Exhale through the effort and leave a few good repetitions in reserve.", "تحكّم في الحركة. أخرج الزفير مع الجهد واترك عدة تكرارات جيدة في الاحتياط.")}</p>{current.notes && <p className="muted">{current.notes}</p>}</>}</section>
      </aside>
    </div>
    <div className="gym-next-actions"><button type="button" className="button button-secondary" onClick={() => setActiveIndex(Math.max(0, index - 1))} disabled={index === 0}><ArrowLeft size={17} />{t("Previous exercise", "التمرين السابق")}</button>{index < exercises.length - 1 ? <button type="button" className="button button-primary" onClick={() => setActiveIndex(index + 1)}>{t("Next exercise", "التمرين التالي")}<ArrowRight size={17} /></button> : finished ? <Link href="/dashboard" className="button button-primary"><CheckCheck size={18} />{t("Finish · return to dashboard", "إنهاء · العودة للوحة")}</Link> : <button className="button button-primary" type="button" onClick={() => { const next = exercises.findIndex((exercise, slot) => new Set(completedFor(slot).map((log) => log.set_number)).size < exercise.sets); setActiveIndex(Math.max(0, next)); setStatus(t("Log the remaining sets to finish your session.", "سجّل المجموعات المتبقية لإنهاء جلستك.")); }}>{t("Find remaining sets", "المجموعات المتبقية")}<ArrowRight size={17} /></button>}</div>
    <p role="status" className="gym-feedback">{status}</p>
    <dialog ref={swapDialog} className="gym-swap-dialog" aria-labelledby="swap-heading" onCancel={(event) => { event.preventDefault(); closeSwap(); }} onClick={(event) => { if (event.target === event.currentTarget) closeSwap(); }}><div className="gym-swap-content"><p className="eyebrow">{t("INJURY GUARDRAILS", "مراعاة الإصابات")}</p><h2 id="swap-heading">{t("Choose a comfortable alternative.", "اختر بديلًا مريحًا.")}</h2><p className="muted">{t("Filtered using your recorded restrictions. Your coach can help confirm technique and load.", "تمت التصفية وفق القيود المسجّلة. يمكن لمدربك تأكيد التقنية والوزن المناسبين.")}</p>{alternatives.length ? <div className="gym-swap-options">{alternatives.map((exercise) => <button type="button" className="button button-secondary" key={exercise.slug} onClick={() => { setSwaps((currentSwaps) => ({ ...currentSwaps, [index]: exercise.slug })); setStatus(t("Exercise swapped. Recheck the suggested load before logging.", "تم تبديل التمرين. راجع الوزن المقترح قبل التسجيل.")); closeSwap(); }}><Dumbbell size={19} /><span>{language === "ar" ? exercise.name_ar : exercise.name_en}<small>{youth ? t("Bodyweight · supervised", "وزن الجسم · بإشراف") : t("Recalibrate before your first set", "عاير الوزن قبل أول مجموعة")}</small></span><ArrowRight size={18} /></button>)}</div> : <p>{t("No matching catalog alternative is available for these restrictions. Skip this movement and consult a qualified professional.", "لا يتوفر بديل في المكتبة يطابق هذه القيود. تخطَّ الحركة واستشر مختصًا مؤهلًا.")}</p>}<button type="button" className="button button-primary" onClick={closeSwap}>{t("Back to workout", "العودة للتمرين")}</button></div></dialog>
  </main>;
}
