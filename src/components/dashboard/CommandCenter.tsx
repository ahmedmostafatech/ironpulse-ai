"use client";

import { useEffect, useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { Activity, ArrowUpRight, Check, Droplets, Dumbbell, ShieldCheck, Utensils } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type WorkoutPlanRecord } from "@/lib/offline/db";
import { getOfflineOwner, incrementWater, saveNutrition, toggleCreatine } from "@/lib/offline/sync-engine";
import { cairoDate } from "@/lib/app/date";
import { cn } from "@/lib/utils";
import { ReadinessCard } from "./ReadinessCard";
import "./dashboard.css";

const PlanEditor = dynamic(() => import("@/components/plan/PlanEditor"));

interface PlanDay {
  day: number;
  name: string;
  exercises: Array<{ sets: number; rest_seconds: number }>;
}

function readDays(value: unknown): PlanDay[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || !Number.isInteger(entry.day) || typeof entry.name !== "string" || !Array.isArray(entry.exercises)) return [];
    const exercises = entry.exercises.filter((exercise: unknown): exercise is { sets: number; rest_seconds: number } => Boolean(exercise && typeof exercise === "object" && "sets" in exercise && typeof exercise.sets === "number"));
    return [{ day: entry.day, name: entry.name.replace(/[\u064B-\u065F\u0670]/g, ""), exercises }];
  });
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function CommandCenter() {
  const { userId } = useApp();
  return <OwnedCommandCenter key={userId ?? "local"} />;
}

function OwnedCommandCenter() {
  const { userId, ready, profileReady, profile, t, language, senior, updateProfile } = useApp();
  const [day, setDay] = useState(cairoDate);
  const [editing, setEditing] = useState<WorkoutPlanRecord | null>(null);
  const [notice, setNotice] = useState("");
  const [waterPending, setWaterPending] = useState(0);
  const [creatineBusy, setCreatineBusy] = useState(false);
  const [nutritionBusy, setNutritionBusy] = useState(false);
  useEffect(() => {
    const refresh = () => { setDay(cairoDate()); };
    refresh();
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const query = useLiveQuery(async () => {
    if (!ready) return null;
    try {
      const [plans, tracker, logs] = await Promise.all([
        db.active_plan.filter((record) => record.owner_user_id === userId && record.status === "active").sortBy("updated_at"),
        db.daily_trackers.get(`${userId ?? "local"}:${day}`),
        db.workout_logs.filter((record) => record.owner_user_id === userId && !record.is_deleted && cairoDate(new Date(record.performed_at)) === day).toArray(),
      ]);
      return { ownerId: userId, day, plan: plans.at(-1), tracker, logs, error: false };
    } catch {
      return { ownerId: userId, day, plan: undefined, tracker: undefined, logs: [], error: true };
    }
  }, [ready, userId, day]);
  const local = query?.ownerId === userId && query.day === day ? query : undefined;

  const plan = local?.plan;
  const days = readDays(plan?.plan.days);
  const weekDay = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  const scheduledIndex = days.findIndex((_, index) => Math.floor(index * 7 / days.length) === weekDay);
  const nextIndex = days.findIndex((_, index) => Math.floor(index * 7 / days.length) > weekDay);
  const workout = days[scheduledIndex >= 0 ? scheduledIndex : nextIndex >= 0 ? nextIndex : 0];
  const nutrition = plan?.plan.nutrition && typeof plan.plan.nutrition === "object" ? plan.plan.nutrition as Record<string, unknown> : {};
  const calorieTarget = positive(nutrition.calories);
  const proteinTarget = positive(nutrition.protein_g);
  const tracker = local?.tracker;
  const water = (tracker?.water_ml ?? 0) + waterPending;
  const waterGoal = 2500;
  const totalSets = workout?.exercises.reduce((sum, exercise) => sum + exercise.sets, 0) ?? 0;
  const storageReady = ready && Boolean(local) && !local?.error;
  const formatter = new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", { timeZone: "Africa/Cairo", weekday: "long", month: "short", day: "numeric" });

  async function addWater() {
    if (getOfflineOwner() !== userId) return;
    setWaterPending((current) => current + 250);
    try {
      navigator.vibrate?.(40);
      await incrementWater(250, day);
      setNotice(t("250 ml added for today.", "زودنا ٢٥٠ مل على مية النهاردة."));
    } catch {
      setNotice(t("Water could not be saved. Please try again.", "معرفناش نسجل المية. جرب تاني."));
    } finally {
      setWaterPending((current) => Math.max(0, current - 250));
    }
  }

  async function checkCreatine() {
    if (getOfflineOwner() !== userId) return;
    setCreatineBusy(true);
    try {
      const next = await toggleCreatine(undefined, 5, day);
      setNotice(next.creatine_g > 0 ? t("Creatine 5 g logged for today.", "سجلنا ٥ جم كرياتين النهاردة.") : t("Today's creatine check-in removed.", "لغينا تسجيل الكرياتين بتاع النهاردة."));
    } catch {
      setNotice(t("The check-in could not be saved. Please try again.", "معرفناش نسجل الكرياتين. جرب تاني."));
    } finally { setCreatineBusy(false); }
  }

  async function logNutrition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (getOfflineOwner() !== userId) return;
    const data = new FormData(event.currentTarget);
    const protein = Number(data.get("protein"));
    const calories = Number(data.get("calories"));
    if (!Number.isFinite(protein) || protein < 0 || protein > 9999 || !Number.isInteger(calories) || calories < 0 || calories > 100000) return;
    setNutritionBusy(true);
    try {
      await saveNutrition(protein, calories, day);
      setNotice(t("Nutrition totals saved for today.", "حفظنا أكل النهاردة."));
    } catch {
      setNotice(t("Nutrition could not be saved. Please try again.", "معرفناش نحفظ أكلك. جرب تاني."));
    } finally { setNutritionBusy(false); }
  }

  async function preference(patch: Parameters<typeof updateProfile>[0]) {
    try {
      await updateProfile(patch);
      setNotice(t("Display preference saved.", "حفظنا إعدادات العرض."));
    } catch { setNotice(t("The preference could not be saved. Please try again.", "معرفناش نحفظ الاختيار ده. جرب تاني.")); }
  }

  if (editing) return <main id="main-content" className="app-page dashboard-plan">
    <div className="panel">
      <PlanEditor record={editing} onCancel={() => setEditing(null)} onSaved={() => {
        setEditing(null);
        setNotice(t("Changes saved.", "حفظنا التعديلات."));
      }} />
    </div>
  </main>;

  return (
    <main id="main-content" className="app-page command-center">
      <div className="command-heading">
        <div>
          <p className="eyebrow">{t("YOUR DAILY COMMAND CENTER", "يومك مع آيرون بالس")}</p>
          <h1 className="page-heading">{t("Good to have you back", "منور يا بطل")}<span className="heading-period">.</span></h1>
          <p className="muted">{profile?.display_name ? `${profile.display_name} · ` : ""}{t("One session. One habit. Stronger every day.", "كل تمرينة بتقربك من هدفك.")}</p>
        </div>
        <div className="command-date"><time dateTime={day}>{formatter.format(new Date(`${day}T12:00:00Z`))}</time><span className="mono">{t("CAIRO TIME", "توقيت القاهرة")}</span></div>
      </div>

      {local?.error && <p className="dashboard-alert" role="alert">{t("Your training could not be opened. Allow site storage and try again.", "مش قادرين نفتح تمرينك. اسمح للموقع يحفظ البيانات وجرب تاني.")}</p>}
      {!ready && <p className="muted" role="status">{t("Opening your training space…", "بنفتح جدول تمرينك…")}</p>}
      {profileReady && profile && !profile.onboarding_completed && <div className="dashboard-alert"><span>{t("Your plan starts with you. Complete your health and training profile.", "كمل بياناتك الصحية وهدفك عشان نجهز خطتك.")}</span><Link prefetch={false} href="/onboarding" className="button button-primary">{t("Build my plan", "جهز خطتي")}<ArrowUpRight size={17} /></Link></div>}

      <div className="command-grid">
        <ReadinessCard key={day} ownerId={userId} day={day} ready={storageReady} />

        <section className="panel today-card" aria-labelledby="today-title">
          <div className="today-content">
            <p className="eyebrow">{scheduledIndex >= 0 ? t("TODAY'S TRAINING", "تمرين النهاردة") : t("NEXT TRAINING", "التمرين الجاي")}</p>
            <div className="today-icon"><Dumbbell size={22} /></div>
            <h2 id="today-title">{workout?.name ?? t("Your next chapter starts here.", "جاهز تبدأ؟")}</h2>
            <p>{workout ? t("A plan built around your body, your goals, your life.", "الجدول ده معمول على حسب هدفك ووقتك.") : t("Tell us how you move. We'll build your weekly split.", "قولنا بتحب تتمرن إزاي عشان نجهزلك جدول الأسبوع.")}</p>
            {workout && <div className="session-stats mono"><span>{workout.exercises.length} {t("EXERCISES", "تمارين")}</span><span>{totalSets} {t("SETS", "مجموعات")}</span></div>}
            {scheduledIndex < 0 && workout && <p className="recovery-note">{t("Recovery day in your weekly schedule. Your next session is ready when you are.", "النهاردة راحة حسب جدولك. التمرينة الجاية جاهزة أول ما تحب تبدأ.")}</p>}
            <div className="today-actions">
              <Link prefetch={false} className="button button-primary" href={workout && plan ? `/workout/${plan.id}__${workout.day}` : "/onboarding"}>{workout ? t("Enter gym mode", "ابدأ التمرين") : t("Create my training plan", "جهز خطة التمرين")}<ArrowUpRight size={18} /></Link>
              {plan && userId && <button type="button" className="button button-secondary" disabled={!profileReady || !profile} onClick={() => setEditing(plan)}>{t("Edit my plan", "عدل خطتي")}</button>}
            </div>
          </div>
          <div className="today-photo" role="img" aria-label={t("Athlete training in a gym", "رياضي بيتمرن في الجيم")} />
        </section>

        <section className="panel hydration-card" aria-labelledby="hydration-title">
          <div className="dashboard-card-heading"><h2 id="hydration-title">{t("Stay in flow", "شربت مية قد إيه؟")}</h2><Droplets size={21} /></div>
          <div className="habit-value"><bdi className="mono" dir="ltr">{(water / 1000).toFixed(2)}</bdi><span>{t("litres", "لتر")}</span></div>
          <p className="muted">{t("Daily reference", "هدفك في اليوم")} <bdi dir="ltr">2.5 L</bdi> · {t("adapt to your needs", "على حسب احتياجك")}</p>
          <progress value={Math.min(water, waterGoal)} max={waterGoal} aria-label={t("Daily hydration progress", "شرب المية النهاردة")} />
          <button type="button" className="button hydration-add" onClick={() => void addWater()} disabled={!storageReady}>+ <bdi dir="ltr">250 ml</bdi><span>{t("Add water", "زود مية")}</span></button>
        </section>

        <section className="panel creatine-card" aria-labelledby="creatine-title">
          <div className="dashboard-card-heading"><h2 id="creatine-title">{t("Small habit. Big consistency.", "خدت الكرياتين؟")}</h2><ShieldCheck size={20} /></div>
          <div className="creatine-dose"><bdi className="mono" dir="ltr">5<span>g</span></bdi><span>{t("Creatine", "الكرياتين")}</span></div>
          <p className="muted">{t("A daily tracker for your existing routine.", "سجل جرعتك المعتادة كل يوم.")}</p>
          <button type="button" className={cn("button creatine-toggle", tracker?.creatine_g && "is-taken")} onClick={() => void checkCreatine()} disabled={!storageReady || creatineBusy} aria-pressed={(tracker?.creatine_g ?? 0) > 0}><span className="habit-checkbox">{(tracker?.creatine_g ?? 0) > 0 && <Check size={18} />}</span>{(tracker?.creatine_g ?? 0) > 0 ? t("Taken today · undo", "اتسجل النهاردة · تراجع") : t("Mark as taken", "خدته النهاردة")}</button>
        </section>

        <section className="panel nutrition-card" aria-labelledby="nutrition-title">
          <div className="dashboard-card-heading"><div><p className="eyebrow">{t("FUEL YOUR PROGRESS", "تابع أكلك")}</p><h2 id="nutrition-title">{t("Daily nutrition", "أكل النهاردة")}</h2></div><Utensils size={22} /></div>
          <div className="nutrition-meters">
            <div><div className="nutrition-meter-label"><span>{t("Protein", "البروتين")}</span><bdi className="mono" dir="ltr">{tracker?.protein_g ?? 0} / {proteinTarget ?? "—"} g</bdi></div><progress value={Math.min(tracker?.protein_g ?? 0, proteinTarget ?? 1)} max={proteinTarget ?? 1} aria-label={t("Protein target progress", "وصلت لفين في هدف البروتين")} /></div>
            <div><div className="nutrition-meter-label"><span>{t("Energy", "السعرات")}</span><bdi className="mono" dir="ltr">{tracker?.calories ?? 0} / {calorieTarget ?? "—"} kcal</bdi></div><progress value={Math.min(tracker?.calories ?? 0, calorieTarget ?? 1)} max={calorieTarget ?? 1} aria-label={t("Calorie target progress", "وصلت لفين في هدف السعرات")} /></div>
          </div>
          {typeof nutrition.note === "string" && <p className="muted nutrition-note">{nutrition.note.replace(/[\u064B-\u065F\u0670]/g, "")}</p>}
          {!plan && <p className="muted">{t("Generate your plan to see personalized daily targets.", "جهز خطتك عشان تشوف هدفك من السعرات والبروتين.")}</p>}
          <details className="nutrition-editor"><summary>{t("Update today's totals", "عدل أكل النهاردة")}</summary><form onSubmit={logNutrition} key={`${day}:${tracker?.protein_g}:${tracker?.calories}`}><label className="field-label">{t("Protein · g", "البروتين · جم")}<input className="field mono" name="protein" type="number" min="0" max="9999" step="0.1" defaultValue={tracker?.protein_g ?? 0} required inputMode="decimal" /></label><label className="field-label">{t("Energy · kcal", "السعرات")}<input className="field mono" name="calories" type="number" min="0" max="100000" step="1" defaultValue={tracker?.calories ?? 0} required inputMode="numeric" /></label><button className="button button-secondary" type="submit" disabled={!storageReady || nutritionBusy}>{nutritionBusy ? t("Saving…", "بنحفظ…") : t("Save totals", "احفظ الأرقام")}</button></form></details>
        </section>

        <section className="panel dashboard-preferences" aria-labelledby="display-title">
          <p className="eyebrow">{t("MAKE IT YOURS", "إعدادات العرض")}</p><h2 id="display-title">{t("Your pace. Your space.", "اختار شكل يناسبك.")}</h2>
          <p className="muted">{t("Comfortable to read. Easy to use. Saved to your profile.", "كبر الخط وسهل القراءة. هنحفظ اختيارك في ملفك.")}</p>
          <div className="display-toggles"><button className="button button-secondary" type="button" aria-pressed={senior} onClick={() => void preference({ senior_mode: !senior })} disabled={!profileReady}><Activity size={18} />{t("Senior Mode", "وضع كبار السن")}<span>{senior ? t("On", "شغال") : t("Off", "مقفول")}</span></button></div>
        </section>
      </div>
      <footer className="dashboard-footer"><span>{t("One session. One habit. Stronger every day.", "كل تمرينة بتقربك من هدفك.")}</span><span>{local?.logs.length ?? 0} {t("SETS TODAY", "مجموعات النهاردة")}</span></footer>
      <p className="dashboard-status" role="status" aria-live="polite">{notice}</p>
    </main>
  );
}
