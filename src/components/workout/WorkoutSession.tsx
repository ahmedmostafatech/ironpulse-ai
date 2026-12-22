"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, ArrowRight, Check, CheckCheck, ChevronRight, Dumbbell, ShieldCheck, Undo2 } from "lucide-react";
import { egyptianTechnique } from "@/components/exercise-technique";
import { useApp } from "@/components/app/AppProvider";
import { db, type WorkoutLogRecord, type WorkoutPlanRecord } from "@/lib/offline/db";
import { getOfflineOwner, getOfflineAuthGeneration } from "@/lib/offline/sync";
import {
  completeWorkoutSet,
  findActiveWorkoutSession,
  editWorkoutSet,
  getWorkoutSession,
  startWorkoutSession,
  transitionWorkoutSession,
  undoWorkoutSessionOperation,
  importRemoteWorkoutSession,
} from "@/application/workout-sessions/service";
import { fetchLatestActiveWorkoutSessionForPlan, fetchWorkoutSession } from "@/infrastructure/supabase/workout-session-repository";
import type { WorkoutLoadUnit, WorkoutPerformance } from "@/domains/workout-session";
import { createClient } from "@/lib/supabase/browser";
import { estimateStartingLoadForContext } from "@/lib/ai/loads";
import type { Exercise, UserProfile } from "@/lib/ai/schemas";
import { findExerciseSubstitutions } from "@/domains/training";
import { trainingContextFromWorkout, trainingExerciseFromCatalog } from "@/application/training/adapters";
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
interface DurableSet {
  id: string;
  set_number: number;
  weight_kg: number;
  reps: number;
  operationId?: string;
}
// The media importer and its verification pass validate this bundled catalog.
const catalog = fullCatalog as unknown as Exercise[];
const catalogBySlug = new Map(catalog.map((exercise) => [exercise.slug, exercise]));
function cairoDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function durableLoadUnit(value: string | undefined): WorkoutLoadUnit | null {
  if (value === "per_hand_kg") return "kg_per_hand";
  if (value === "assistance_kg") return "kg_assistance";
  if (value === "added_kg" || value === "total_external_kg") return "kg";
  return null;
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
  if (!images || images.length < 2 || unavailable) return <div className="exercise-photo-unavailable"><Dumbbell size={42} /><p>{t("Movement photos are unavailable for this exercise.", "مفيش صور للتمرين ده دلوقتي.")}</p></div>;
  return <div className="exercise-photos">
    {[0, 1].map((position) => <figure key={position}>
      <img src={images[position]} alt={`${name} — ${position === 0 ? t("starting position", "وضع البداية") : t("ending position", "وضع النهاية")}`} width={600} height={600} decoding="async" onError={() => setUnavailable(true)} />
      <figcaption><bdi className="mono" dir="ltr">0{position + 1}</bdi>{position === 0 ? t("START", "البداية") : t("FINISH", "النهاية")}</figcaption>
    </figure>)}
  </div>;
}

function SetRow({ number, exercise, existing, busy, undoAvailable, youth, onLog, onUndo }: {
  number: number;
  exercise: PlannedExercise;
  existing?: DurableSet;
  busy: boolean;
  undoAvailable: boolean;
  youth: boolean;
  onLog: (weight: number, reps: number, editing: boolean) => Promise<void>;
  onUndo: () => Promise<void>;
}) {
  const { t } = useApp();
  const [weight, setWeight] = useState(String(existing?.weight_kg ?? (youth ? 0 : exercise.starting_weight_kg)));
  const [reps, setReps] = useState(String(existing?.reps ?? exercise.reps_min));
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const log = async () => {
    if (!form.current?.reportValidity()) return;
    const weightValue = Number(weight);
    const repsValue = Number(reps);
    if (!Number.isFinite(weightValue) || weightValue < 0 || weightValue > 500 || !Number.isInteger(repsValue) || repsValue < 1 || repsValue > 200 || (youth && weightValue !== 0)) return;
    setError("");
    try { await onLog(weightValue, repsValue, editing); setEditing(false); }
    catch { setError(t("This set could not be saved. Try again.", "معرفناش نحفظ المجموعة. جرب تاني.")); }
  };
  return <div className={cn("gym-set", existing && "gym-set-complete")}>
    <form ref={form} onSubmit={(event) => { event.preventDefault(); void log(); }}>
      <span className="gym-set-number mono"><bdi dir="ltr">{String(number).padStart(2, "0")}</bdi></span>
      <label><span className="gym-sr-only">{t("Set", "المجموعة")} {number} — {t("weight in kilograms", "الوزن بالكيلو")}</span><input type="number" inputMode="decimal" min={0} max={youth ? 0 : 500} step={0.25} value={existing && !editing ? existing.weight_kg : (youth ? 0 : weight)} onChange={(event) => setWeight(event.target.value)} required disabled={!!existing && !editing || youth || busy} aria-label={`${t("Set", "المجموعة")} ${number}: ${t("weight in kilograms", "الوزن بالكيلو")}`} /></label>
      <label><span className="gym-sr-only">{t("Set", "المجموعة")} {number} — {exercise.rep_unit === "seconds" ? t("hold in seconds", "مدة الثبات بالثواني") : t("repetitions", "التكرارات")}</span><input type="number" inputMode="numeric" min={1} max={200} step={1} value={existing && !editing ? existing.reps : reps} onChange={(event) => setReps(event.target.value)} required disabled={!!existing && !editing || busy} aria-label={`${t("Set", "المجموعة")} ${number}: ${exercise.rep_unit === "seconds" ? t("seconds", "الثواني") : t("repetitions", "التكرارات")}`} /></label>
      {existing && !editing ? <><button className="button gym-log-button" type="button" disabled={busy} onClick={() => { setWeight(String(existing.weight_kg)); setReps(String(existing.reps)); setEditing(true); }} aria-label={`${t("Edit set", "تعديل المجموعة")} ${number}`}><Check size={17} /><span>{t("Edit", "تعديل")}</span></button><button className="button gym-log-button" type="button" disabled={busy || !undoAvailable} onClick={() => { setError(""); void onUndo().catch(() => setError(t("This set could not be undone. Try again.", "معرفناش نلغي المجموعة. جرب تاني."))); }} aria-label={`${t("Undo set", "إلغاء المجموعة")} ${number}`}><Undo2 size={14} /><span>{t("Undo", "إلغاء")}</span></button></>
        : existing ? <button className="button gym-log-button" type="submit" disabled={busy}><Check size={17} /><span>{busy ? t("Saving…", "بنحفظ…") : t("Save edit", "حفظ التعديل")}</span></button>
        : <button className="button gym-log-button" type="submit" disabled={busy}><Check size={17} /><span>{busy ? t("Saving…", "بنحفظ…") : t("Log set", "تسجيل")}</span></button>}
    </form>
    {error && <p role="alert" className="gym-set-error">{error}</p>}
  </div>;
}

export function WorkoutSession({ sessionId }: { sessionId: string }) {
  const { ready, userId, t } = useApp();
  if (!ready) return <main id="main-content" className="app-page workout-page"><p role="status">{t("Opening your training space…", "بنفتح تمرينك…")}</p></main>;
  if (!userId) return <main id="main-content" className="app-page workout-page"><div className="panel gym-empty"><Dumbbell size={32} /><h1>{t("Your workout stays with you.", "تمرينك معاك في أي حتة.")}</h1><p>{t("Sign in to load your personal training plan.", "سجل دخولك عشان تفتح خطتك.")}</p><Link prefetch={false} className="button button-primary" href={`/login?next=${encodeURIComponent(`/workout/${sessionId}`)}`}>{t("Continue with Google", "كمل مع Google")}</Link></div></main>;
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
  const [executionId, setExecutionId] = useState<string | null>(null);
  const [executionReady, setExecutionReady] = useState(false);
  const [transitionBusy, setTransitionBusy] = useState(false);
  const swapDialog = useRef<HTMLDialogElement>(null);
  const swapOpener = useRef<HTMLButtonElement>(null);
  const timer = useRef<RestTimerHandle>(null);
  const storageKey = `ironpulse:gym:${ownerId}:${sessionId}:${date}`;
  const executionStorageKey = `ironpulse:workout-session:${ownerId}:${planId}:${dayNumber}`;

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

  const durableSession = useLiveQuery(async () => {
    if (!executionId) return undefined;
    return getWorkoutSession(executionId, ownerId);
  }, [executionId, ownerId], undefined);

  useEffect(() => {
    if (!executionId) return;
    let stopped = false;
    let running = false;
    const refresh = async () => {
      if (stopped || running || !navigator.onLine || getOfflineOwner() !== ownerId) return;
      const generation = getOfflineAuthGeneration();
      running = true;
      try {
        const remote = await fetchWorkoutSession(executionId, ownerId);
        if (remote && !stopped && getOfflineOwner() === ownerId && getOfflineAuthGeneration() === generation) {
          await importRemoteWorkoutSession(remote);
        }
      } catch { /* Keep durable local work available through auth/network recovery. */ }
      finally { running = false; }
    };
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("ironpulse:sync-state", refresh);
    document.addEventListener("visibilitychange", visible);
    void refresh();
    return () => {
      stopped = true;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("ironpulse:sync-state", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [executionId, ownerId]);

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
    injuries: (profile.injuries ?? []).filter((value) => ["lower_back", "knee_pain", "shoulder_impingement", "elbow_pain", "wrist_pain", "hip_pain", "ankle_achilles", "balance_limitations"].includes(value)) as UserProfile["injuries"],
    conditions: (profile.injuries ?? []).filter((value) => !["lower_back", "knee_pain", "shoulder_impingement", "elbow_pain", "wrist_pain", "hip_pain", "ankle_achilles", "balance_limitations"].includes(value)).concat(profile.medical_notes ? [profile.medical_notes] : []),
    red_flags: [], language,
  } : null, [profile, language]);

  const day = trainingDay(cached, dayNumber);
  useEffect(() => {
    if (!cached || !day || !storageReady || !validSession || executionReady) return;
    let stopped = false;
    const openExecution = async () => {
      try {
        let id: string | null = null;
        try {
          const stored = localStorage.getItem(executionStorageKey);
          if (stored && /^[0-9a-f-]{36}$/i.test(stored)) id = stored;
        } catch { /* IndexedDB remains the source of truth if localStorage is unavailable. */ }

        let existing = id ? await getWorkoutSession(id, ownerId) : undefined;
        if (!existing && navigator.onLine) {
          try {
            const remote = await fetchLatestActiveWorkoutSessionForPlan(planId, dayNumber, ownerId);
            if (remote) {
              await importRemoteWorkoutSession(remote);
              existing = await getWorkoutSession(remote.id, ownerId);
              id = remote.id;
            }
          } catch { /* A network outage must not prevent local crash recovery. */ }
        }
        if (existing && existing.snapshot.dayNumber !== dayNumber) existing = undefined;
        if (existing && (existing.state.status === "completed" || existing.state.status === "cancelled")) {
          existing = undefined;
          id = null;
          try { localStorage.removeItem(executionStorageKey); } catch { /* best effort */ }
        }
        const sourcePlanId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cached.id) ? cached.id : null;
        if (!existing) existing = await findActiveWorkoutSession(ownerId, sourcePlanId, dayNumber);
        if (!id && existing) id = existing.id;
        if (!id) id = crypto.randomUUID();
        const record = existing ?? await startWorkoutSession(cached, dayNumber, ownerId, id);
        if (stopped) return;
        setExecutionId(record.id);
        setExecutionReady(true);
        try { localStorage.setItem(executionStorageKey, record.id); } catch { /* IndexedDB keeps the identity durable. */ }
      } catch {
        if (!stopped) setLoadError("storage");
      }
    };
    void openExecution();
    return () => { stopped = true; };
  }, [cached, day, dayNumber, executionReady, executionStorageKey, ownerId, storageReady, validSession]);
  const trainingContext = useMemo(() => trainingContextFromWorkout(cached?.plan, profile), [cached, profile]);
  const normalizedCatalog = useMemo(() => catalog.map(trainingExerciseFromCatalog), []);
  const substitutionResults = useMemo(() => day?.exercises.map((exercise, slot) => {
    const originalSlug = exercise.exercise_slug;
    if (!originalSlug) return null;
    const excluded = day.exercises.filter((_, otherSlot) => otherSlot !== slot)
      .flatMap((other, otherSlot) => [swaps[otherSlot] ?? other.exercise_slug, other.exercise_id].filter((value): value is string => !!value));
    return findExerciseSubstitutions(originalSlug, normalizedCatalog, trainingContext, {
      limit: 10,
      excludeExerciseIds: excluded,
    });
  }) ?? [], [day, swaps, normalizedCatalog, trainingContext]);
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
    const candidate = swapped && substitutionResults[index]?.recommended.find(entry => entry.exercise.slug === swapped.slug);
    if (!swapped || !safeProfile || !candidate) return original;
    return { ...original, exercise_id: swapped.slug, exercise_slug: swapped.slug, name_en: swapped.name_en, name_ar: swapped.name_ar,
      ...estimateStartingLoadForContext(safeProfile, swapped, trainingContext), rep_unit: swapped.rep_unit,
      reps_min: swapped.rep_unit === "seconds" ? 20 : 8, reps_max: swapped.rep_unit === "seconds" ? 30 : 12 };
  }) ?? [], [day, swaps, safeProfile, logs, substitutionResults]);
  const index = Math.min(activeIndex, Math.max(0, exercises.length - 1));
  const current = exercises[index];
  const details = current?.exercise_slug ? catalogBySlug.get(current.exercise_slug) : undefined;
  const substitutionResult = substitutionResults[index] ?? null;
  const alternatives = (substitutionResult?.recommended ?? []).map(candidate => catalogBySlug.get(candidate.exercise.slug)).filter((exercise): exercise is Exercise => !!exercise);
  const reviewAlternatives = substitutionResult?.requiresReview ?? [];
  const completedFor = (slot: number): DurableSet[] => {
    const durableExercise = durableSession?.state.exercises[slot];
    if (durableExercise) return durableExercise.sets.filter((set) => set.status === "completed").map((set) => {
      const performance = set.performance;
      const repetitions = performance?.unit === "repetitions" ? performance.repetitions : performance?.durationSeconds ?? 0;
      return { id: set.id, set_number: set.number, weight_kg: performance?.load?.value ?? 0, reps: repetitions, operationId: set.lastOperationId ?? undefined };
    });
    return (logs ?? []).filter((log) => sessionMeta(log)?.exercise_slot === slot).map((log) => ({
      id: log.id, set_number: log.set_number, weight_kg: log.weight_kg, reps: log.reps,
    }));
  };
  const durableExercise = durableSession?.state.exercises[index];
  const currentStatus = durableSession?.state.status ?? "active";
  const totalSets = exercises.reduce((total, exercise) => total + exercise.sets, 0);
  const doneSets = exercises.reduce((total, exercise, slot) => total + Math.min(exercise.sets, new Set(completedFor(slot).map((log) => log.set_number)).size), 0);
  const finished = totalSets > 0 && doneSets === totalSets;
  const exerciseName = current ? current.name_en || details?.name_en || t("Exercise", "التمرين") : "";
  const youth = safeProfile?.family_role === "youth";

  if (!validSession || (cached === null && remoteChecked) || (cached && !day) || loadError) return <main id="main-content" className="app-page workout-page"><div className="panel gym-empty"><Dumbbell size={34} /><h1>{t("Let’s find your workout.", "افتح تمرينك.")}</h1><p role={loadError ? "alert" : undefined}>{loadError === "storage" ? t("Your workout could not be opened. Allow site storage and try again.", "معرفناش نفتح تمرينك. اسمح للموقع يحفظ بياناتك وجرب تاني.") : loadError === "remote" ? t("This plan could not be loaded. Reconnect and return from your dashboard.", "معرفناش نحمل الخطة. اتصل بالنت وافتحها تاني من صفحتك.") : t("This session is unavailable on this device. Open your active plan from the dashboard.", "التمرينة دي مش موجودة على الجهاز ده. افتح خطتك من صفحتك.")}</p><Link prefetch={false} className="button button-primary" href="/dashboard">{t("Back to dashboard", "ارجع لصفحتك")}</Link></div></main>;
  if (!current || !storageReady || cached === undefined || !executionReady || durableSession === undefined) return <main id="main-content" className="app-page workout-page"><p role="status">{t("Loading your saved workout…", "بنفتح تمرينك المحفوظ…")}</p></main>;

  const logSet = async (setNumber: number, weight: number, reps: number, editing = false) => {
    if (busy !== null || !profile || getOfflineOwner() !== ownerId || !executionId || !durableExercise || !current) return;
    const set = durableExercise.sets.find((item) => item.number === setNumber);
    if (!set) throw new Error("This set is no longer available.");
    setBusy(setNumber);
    try {
      const unit = durableLoadUnit(current.load_unit);
      const load = unit ? { value: weight, unit } : null;
      const performance: WorkoutPerformance = current.rep_unit === "seconds"
        ? { unit: "seconds", durationSeconds: reps, load }
        : { unit: "repetitions", repetitions: reps, load };
      if (editing) await editWorkoutSet(executionId, durableExercise.executionId, set.id, performance);
      else await completeWorkoutSet(executionId, durableExercise.executionId, set.id, performance);
      setStatus(t("Set saved. Rest starts now.", "حفظنا المجموعة. خد راحة دلوقتي."));
      try { navigator.vibrate?.(40); } catch { /* The visual confirmation remains available. */ }
      timer.current?.start(current.rest_seconds);
    } finally { setBusy(null); }
  };
  const undoSet = async (log: DurableSet) => {
    if (!executionId || !log.id) throw new Error("This set has no durable operation.");
    setBusy(log.set_number);
    try {
      const operationId = log.operationId;
      if (!operationId) throw new Error("This set has no durable operation.");
      await undoWorkoutSessionOperation(executionId, operationId);
      setStatus(t("Set undone. You can edit and log it again.", "لغينا تسجيل المجموعة. تقدر تعدلها وتسجلها تاني."));
    }
    finally { setBusy(null); }
  };
  const togglePause = async () => {
    if (!executionId || transitionBusy || (currentStatus !== "active" && currentStatus !== "paused")) return;
    setTransitionBusy(true);
    try {
      await transitionWorkoutSession(executionId, currentStatus === "active" ? "session.pause" : "session.resume");
      setStatus(currentStatus === "active" ? t("Workout paused. Your progress is saved.", "وقفنا التمرينة وحفظنا تقدمك.") : t("Workout resumed.", "كملنا التمرينة."));
    } finally { setTransitionBusy(false); }
  };
  const completeSession = async () => {
    if (!executionId || transitionBusy || currentStatus === "completed" || currentStatus === "cancelled") return;
    setTransitionBusy(true);
    try {
      await transitionWorkoutSession(executionId, "session.complete");
      setStatus(t("Workout completed and saved.", "خلصنا التمرينة وحفظناها."));
    } finally { setTransitionBusy(false); }
  };
  const closeSwap = () => { swapDialog.current?.close(); swapOpener.current?.focus({ preventScroll: true }); };

  return <main id="main-content" className="app-page workout-page">
    <div className="gym-page-heading"><div><Link prefetch={false} href="/dashboard" className="gym-back"><ArrowLeft size={16} />{t("Command center", "صفحتك")}</Link><p className="eyebrow">{t("YOUR TRAINING / YOUR PACE", "اتمرن على مهلك")}</p><h1 className="page-heading">{day?.name.replace(/[\u064B-\u065F\u0670]/g, "")}</h1></div></div>
    <div className="gym-layout">
      <section className="gym-training" aria-labelledby="gym-exercise-name">
        <div className="gym-training-header"><p className="eyebrow">{t("EXERCISE", "التمرين")} <bdi className="mono" dir="ltr">{String(index + 1).padStart(2, "0")} / {String(exercises.length).padStart(2, "0")}</bdi></p><span className="gym-session-state">{currentStatus === "paused" ? t("Paused", "متوقفة") : currentStatus === "completed" ? t("Completed", "خلصت") : finished ? t("All sets logged", "كل المجموعات اتسجلت") : t("In progress", "لسه بتتمرن")}</span>{(currentStatus === "active" || currentStatus === "paused") && <button type="button" className="button button-secondary" onClick={() => { void togglePause(); }} disabled={transitionBusy}>{currentStatus === "active" ? t("Pause", "وقف") : t("Resume", "كمل")}</button>}</div>
        <h2 id="gym-exercise-name">{exerciseName}</h2>
        <p className="gym-target"><bdi className="mono" dir="ltr">{current.sets} × {current.reps_min}{current.reps_max !== current.reps_min ? `–${current.reps_max}` : ""}</bdi> <span>{current.rep_unit === "seconds" ? t("seconds", "ثانية") : t("reps", "تكرار")}</span><span> / </span><bdi className="mono" dir="ltr">{current.starting_weight_kg} kg</bdi>{current.load_unit === "per_hand_kg" && <span>{t(" per hand", " لكل إيد")}</span>}{current.load_unit === "assistance_kg" && <span>{t(" assistance", " مساعدة")}</span>}{current.load_unit === "added_kg" && <span>{t(" added load", " وزن زيادة")}</span>}</p>
        <ExercisePhotos key={current.exercise_slug ?? current.exercise_id} slug={current.exercise_slug} name={exerciseName} />
        <div className="gym-load-note"><ShieldCheck size={17} /><p>{youth ? t("Bodyweight only. Use controlled movement with a qualified adult supervising; stop if a joint hurts.", "اتمرن بوزن جسمك بس وتحت إشراف حد كبير مؤهل. لو حسيت بوجع في مفاصلك وقف.") : current.load_status === "requires_calibration" ? t("Calibrate with an unloaded warm-up and a qualified coach. Zero is a placeholder, not a machine weight recommendation.", "سخن من غير أوزان وخلي الكابتن يساعدك تحدد الوزن المناسب. لو شايف صفر، ده معناه إننا لسه محددناش وزن.") : t("Starting loads are estimates. Warm up, keep a comfortable range, and reduce the load if your technique changes.", "أوزان البداية تقديرية. سخن الأول واتحرك لحد مريح. لو شكل الحركة اتغير خفف الوزن.")}</p></div>
        <div className="gym-set-heading"><span>{t("SET", "المجموعة")}</span><span><bdi dir="ltr">kg</bdi></span><span>{current.rep_unit === "seconds" ? t("SECONDS", "الثواني") : t("REPS", "التكرارات")}</span><span>{t("COMPLETE", "التسجيل")}</span></div>
        <div className="gym-sets">{Array.from({ length: current.sets }, (_, setIndex) => {
          const existing = completedFor(index).find((log) => log.set_number === setIndex + 1);
           return <SetRow key={`${index}:${current.exercise_slug ?? current.exercise_id}:${setIndex}`} number={setIndex + 1} exercise={current} existing={existing} busy={busy !== null || currentStatus !== "active"} undoAvailable={durableSession.history_complete === true && !!existing?.operationId} youth={!!youth} onLog={(weight, reps, editing) => logSet(setIndex + 1, weight, reps, editing)} onUndo={async () => { if (existing) await undoSet(existing); }} />;
        })}</div>
        <RestTimer ref={timer} storageKey={`${storageKey}:rest`} />
        <div className="gym-training-footer"><div><strong className="mono"><bdi dir="ltr">{doneSets} / {totalSets}</bdi></strong><span>{t("sets logged", "مجموعات اتسجلت")}</span></div><progress value={doneSets} max={totalSets || 1} aria-label={t("Workout completion", "خلصت قد إيه من التمرين")} /></div>
      </section>
      <aside className="gym-sidebar">
        <section className="panel gym-guardrails"><p className="eyebrow">{t("MOVE WITH CONFIDENCE", "خلي بالك من جسمك")}</p><h2>{t("Your joints come first.", "ريح مفاصلك.")}</h2><p className="muted">{t("A movement doesn’t feel right? Choose a catalog alternative filtered against your profile.", "الحركة مش مريحة؟ اختار بديل من المكتبة يناسب بياناتك.")}</p><button ref={swapOpener} type="button" className="button button-secondary" onClick={() => swapDialog.current?.showModal()} disabled={completedFor(index).length > 0}><ShieldCheck size={18} />{t("Injury guardrail · swap", "بدل التمرين")}</button>{completedFor(index).length > 0 && <p className="gym-small muted">{t("Undo this exercise’s sets to change its movement.", "لو عايز تبدل التمرين، الغي تسجيل مجموعاته الأول.")}</p>}<p className="gym-small muted">{t("Stop with sharp pain, dizziness, or unusual breathlessness. Alternatives still need a comfortable, pain-free range.", "وقف لو حسيت بوجع جامد أو دوخة أو ضيق نفس مش متعود عليه. اختار بديل مريح من غير وجع.")}</p></section>
        <section className="panel gym-session-list"><p className="eyebrow">{t("YOUR SESSION", "تمرينتك")}</p><ol>{exercises.map((exercise, slot) => {
          const complete = new Set(completedFor(slot).map((log) => log.set_number)).size >= exercise.sets;
          const known = exercise.exercise_slug ? catalogBySlug.get(exercise.exercise_slug) : undefined;
          return <li key={slot}><button type="button" className={cn("gym-exercise-link", slot === index && "gym-exercise-selected")} aria-current={slot === index ? "step" : undefined} onClick={() => setActiveIndex(slot)}><span className="mono">{complete ? <CheckCheck size={18} /> : <bdi dir="ltr">{String(slot + 1).padStart(2, "0")}</bdi>}</span><span>{(exercise.name_en ?? known?.name_en) || t("Exercise", "التمرين")}{complete && <small>{t("Completed", "خلصت")}</small>}</span><ChevronRight size={15} /></button></li>;
        })}</ol></section>
        <section className="panel gym-cues"><p className="eyebrow">{t("ONE GOOD REP AT A TIME", "ركز في كل تكرار")}</p>{language === "ar" && details ? <p>{egyptianTechnique(details)}</p> : <><p>{t("Keep your movement controlled. Exhale through the effort and leave a few good repetitions in reserve.", "اتحرك بالراحة وطلع نفسك مع المجهود. وقف وانت لسه تقدر تعمل كام تكرار صح.")}</p>{current.notes && <p className="muted">{current.notes.replace(/[\u064B-\u065F\u0670]/g, "")}</p>}</>}</section>
      </aside>
    </div>
     <div className="gym-next-actions"><button type="button" className="button button-secondary" onClick={() => setActiveIndex(Math.max(0, index - 1))} disabled={index === 0}><ArrowLeft size={17} />{t("Previous exercise", "التمرين اللي فات")}</button>{index < exercises.length - 1 ? <button type="button" className="button button-primary" onClick={() => setActiveIndex(index + 1)}>{t("Next exercise", "التمرين الجاي")}<ArrowRight size={17} /></button> : finished ? currentStatus === "completed" ? <Link prefetch={false} href="/dashboard" className="button button-primary"><CheckCheck size={18} />{t("Finish · return to dashboard", "خلص وارجع لصفحتك")}</Link> : <button className="button button-primary" type="button" onClick={() => { void completeSession(); }} disabled={transitionBusy}><CheckCheck size={18} />{transitionBusy ? t("Saving…", "بنحفظ…") : t("Complete workout", "خلص التمرينة")}</button> : <button className="button button-primary" type="button" onClick={() => { const next = exercises.findIndex((exercise, slot) => new Set(completedFor(slot).map((log) => log.set_number)).size < exercise.sets); setActiveIndex(Math.max(0, next)); setStatus(t("Log the remaining sets to finish your session.", "سجل باقي المجموعات عشان تخلص تمرينتك.")); }}>{t("Find remaining sets", "باقي المجموعات")}<ArrowRight size={17} /></button>}</div>
    <p role="status" className="gym-feedback">{status}</p>
    <dialog ref={swapDialog} className="gym-swap-dialog" aria-labelledby="swap-heading" onCancel={(event) => { event.preventDefault(); closeSwap(); }} onClick={(event) => { if (event.target === event.currentTarget) closeSwap(); }}><div className="gym-swap-content"><p className="eyebrow">{t("INJURY GUARDRAILS", "مراعاة الإصابات")}</p><h2 id="swap-heading">{t("Choose a comfortable alternative.", "اختار بديل مريح.")}</h2><p className="muted">{t("Filtered using your recorded restrictions. Your coach can help confirm technique and load.", "راعينا الإصابات اللي سجلتها. خلي الكابتن يراجع معاك الحركة والوزن المناسب.")}</p>{alternatives.length ? <div className="gym-swap-options">{alternatives.map((exercise) => <button type="button" className="button button-secondary" key={exercise.slug} onClick={() => { setSwaps((currentSwaps) => ({ ...currentSwaps, [index]: exercise.slug })); setStatus(t("Exercise swapped. Recheck the suggested load before logging.", "بدلنا التمرين. راجع الوزن المقترح قبل ما تسجل.")); closeSwap(); }}><Dumbbell size={19} /><span>{exercise.name_en}<small>{youth ? t("Bodyweight · supervised", "وزن الجسم · بإشراف") : t("Recalibrate before your first set", "جرب الوزن قبل أول مجموعة")}</small></span><ArrowRight size={18} /></button>)}</div> : reviewAlternatives.length ? <p role="status">{t("Catalog alternatives exist, but missing profile or exercise details need review before they can be selected.", "في بدائل موجودة، بس محتاجة مراجعة بسبب نقص بيانات الملف أو التمرين.")}</p> : <p>{t("No matching catalog alternative is available for these restrictions. Skip this movement and consult a qualified professional.", "مفيش بديل مناسب ليك في المكتبة. سيب الحركة دي واسأل مختص.")}</p>}<button type="button" className="button button-primary" onClick={closeSwap}>{t("Back to workout", "ارجع للتمرين")}</button></div></dialog>
  </main>;
}
