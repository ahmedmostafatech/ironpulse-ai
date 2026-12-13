"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { Activity, ArrowUpRight, Check, Droplets, Dumbbell, Moon, ShieldCheck, Sun, Utensils, WifiOff } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db } from "@/lib/offline/db";
import { getOfflineOwner, incrementWater, saveNutrition, toggleCreatine } from "@/lib/offline/sync-engine";
import { cairoDate } from "@/lib/app/date";
import { cn } from "@/lib/utils";
import { ReadinessCard } from "./ReadinessCard";
import "./dashboard.css";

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
    return [{ day: entry.day, name: entry.name, exercises }];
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
  const { userId, ready, profile, t, language, senior, theme, updateProfile } = useApp();
  const [day, setDay] = useState(cairoDate);
  const [notice, setNotice] = useState("");
  const [waterPending, setWaterPending] = useState(0);
  const [creatineBusy, setCreatineBusy] = useState(false);
  const [nutritionBusy, setNutritionBusy] = useState(false);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const refresh = () => { setDay(cairoDate()); setOnline(navigator.onLine); };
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
      const [plans, tracker, logs, queue] = await Promise.all([
        db.active_plan.filter((record) => record.owner_user_id === userId && record.status === "active").sortBy("updated_at"),
        db.daily_trackers.get(`${userId ?? "local"}:${day}`),
        db.workout_logs.filter((record) => record.owner_user_id === userId && !record.is_deleted && cairoDate(new Date(record.performed_at)) === day).toArray(),
        db.sync_queue.filter((record) => record.owner_user_id === userId).toArray(),
      ]);
      return { ownerId: userId, day, plan: plans.at(-1), tracker, logs, queue, error: false };
    } catch {
      return { ownerId: userId, day, plan: undefined, tracker: undefined, logs: [], queue: [], error: true };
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
      setNotice(t("250 ml saved on this device. Sync runs in the background.", "حُفظ ٢٥٠ مل على هذا الجهاز. تتم المزامنة في الخلفية."));
    } catch {
      setNotice(t("Water could not be saved. Please try again.", "تعذّر حفظ الماء. حاول مرة أخرى."));
    } finally {
      setWaterPending((current) => Math.max(0, current - 250));
    }
  }

  async function checkCreatine() {
    if (getOfflineOwner() !== userId) return;
    setCreatineBusy(true);
    try {
      const next = await toggleCreatine(undefined, 5, day);
      setNotice(next.creatine_g > 0 ? t("Creatine 5 g logged for today.", "سُجلت ٥ غرامات من الكرياتين اليوم.") : t("Today's creatine check-in removed.", "أُلغي تسجيل الكرياتين اليوم."));
    } catch {
      setNotice(t("The check-in could not be saved. Please try again.", "تعذّر حفظ التسجيل. حاول مرة أخرى."));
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
      setNotice(t("Nutrition totals saved for today.", "حُفظت إجماليات تغذية اليوم."));
    } catch {
      setNotice(t("Nutrition could not be saved. Please try again.", "تعذّر حفظ التغذية. حاول مرة أخرى."));
    } finally { setNutritionBusy(false); }
  }

  async function preference(patch: Parameters<typeof updateProfile>[0]) {
    try {
      await updateProfile(patch);
      setNotice(t("Display preference saved.", "حُفظت تفضيلات العرض."));
    } catch { setNotice(t("The preference could not be saved. Please try again.", "تعذّر حفظ التفضيل. حاول مرة أخرى.")); }
  }

  return (
    <main id="main-content" className="app-page command-center">
      <header className="command-heading">
        <div>
          <p className="eyebrow">{t("YOUR DAILY COMMAND CENTER", "مركز قيادتك اليومي")}</p>
          <h1 className="page-heading">{t("Good to have you back", "سعداء بعودتك")}<span className="heading-period">.</span></h1>
          <p className="muted">{profile?.display_name ? `${profile.display_name} · ` : ""}{t("One session. One habit. Stronger every day.", "جلسة وعادة. قوة تتجدد كل يوم.")}</p>
        </div>
        <div className="command-date"><time dateTime={day}>{formatter.format(new Date(`${day}T12:00:00Z`))}</time><span className="mono">{t("CAIRO TIME", "توقيت القاهرة")}</span></div>
      </header>

      {local?.error && <p className="dashboard-alert" role="alert">{t("IndexedDB is unavailable. Enable browser storage to load and save your training.", "التخزين المحلي غير متاح. فعّل تخزين المتصفح لتحميل تدريبك وحفظه.")}</p>}
      {!ready && <p className="muted" role="status">{t("Opening your training space…", "جارٍ فتح مساحتك التدريبية…")}</p>}
      {ready && profile && !profile.onboarding_completed && <div className="dashboard-alert"><span>{t("Your plan starts with you. Complete your health and training profile.", "خطتك تبدأ بك. أكمل ملفك الصحي والتدريبي.")}</span><Link href="/onboarding" className="button button-primary">{t("Build my plan", "أنشئ خطتي")}<ArrowUpRight size={17} /></Link></div>}

      <div className="command-grid">
        <ReadinessCard key={day} ownerId={userId} day={day} ready={storageReady} />

        <section className="panel today-card" aria-labelledby="today-title">
          <div className="today-content">
            <p className="eyebrow">{scheduledIndex >= 0 ? t("TODAY'S TRAINING", "تدريب اليوم") : t("NEXT TRAINING", "تدريبك القادم")}</p>
            <div className="today-icon"><Dumbbell size={22} /></div>
            <h2 id="today-title">{workout?.name ?? t("Your next chapter starts here.", "فصلك القادم يبدأ هنا.")}</h2>
            <p>{workout ? t("A plan built around your body, your goals, your life.", "خطة لجسمك وأهدافك وحياتك.") : t("Tell us how you move. We'll build your weekly split.", "أخبرنا كيف تتحرك لنصمم برنامجك الأسبوعي.")}</p>
            {workout && <div className="session-stats mono"><span>{workout.exercises.length} {t("EXERCISES", "تمارين")}</span><span>{totalSets} {t("SETS", "مجموعات")}</span></div>}
            {scheduledIndex < 0 && workout && <p className="recovery-note">{t("Recovery day in your weekly schedule. Your next session is ready when you are.", "يوم تعافٍ في جدولك الأسبوعي. جلستك القادمة جاهزة عندما تكون مستعداً.")}</p>}
            <Link className="button button-primary" href={workout && plan ? `/workout/${plan.id}__${workout.day}` : "/onboarding"}>{workout ? t("Enter gym mode", "ادخل وضع التمرين") : t("Create my training plan", "أنشئ خطتي التدريبية")}<ArrowUpRight size={18} /></Link>
          </div>
          <div className="today-photo" role="img" aria-label={t("Athlete training in a gym", "رياضي يتدرب في الصالة")} />
        </section>

        <section className="panel hydration-card" aria-labelledby="hydration-title">
          <div className="dashboard-card-heading"><h2 id="hydration-title">{t("Stay in flow", "حافظ على ترطيبك")}</h2><Droplets size={21} /></div>
          <div className="habit-value"><bdi className="mono" dir="ltr">{(water / 1000).toFixed(2)}</bdi><span>{t("litres", "لتر")}</span></div>
          <p className="muted">{t("Daily reference", "مرجع يومي")} <bdi dir="ltr">2.5 L</bdi> · {t("adapt to your needs", "عدّله حسب احتياجك")}</p>
          <progress value={Math.min(water, waterGoal)} max={waterGoal} aria-label={t("Daily hydration progress", "تقدم شرب الماء اليومي")} />
          <button type="button" className="button hydration-add" onClick={() => void addWater()} disabled={!storageReady}>+ <bdi dir="ltr">250 ml</bdi><span>{t("Add water", "أضف الماء")}</span></button>
        </section>

        <section className="panel creatine-card" aria-labelledby="creatine-title">
          <div className="dashboard-card-heading"><h2 id="creatine-title">{t("Small habit. Big consistency.", "عادة صغيرة. استمرارية كبيرة.")}</h2><ShieldCheck size={20} /></div>
          <div className="creatine-dose"><bdi className="mono" dir="ltr">5<span>g</span></bdi><span>{t("Creatine", "الكرياتين")}</span></div>
          <p className="muted">{t("A daily tracker for your existing routine.", "متابع يومي لروتينك الحالي.")}</p>
          <button type="button" className={cn("button creatine-toggle", tracker?.creatine_g && "is-taken")} onClick={() => void checkCreatine()} disabled={!storageReady || creatineBusy} aria-pressed={(tracker?.creatine_g ?? 0) > 0}><span className="habit-checkbox">{(tracker?.creatine_g ?? 0) > 0 && <Check size={18} />}</span>{(tracker?.creatine_g ?? 0) > 0 ? t("Taken today · undo", "سُجل اليوم · تراجع") : t("Mark as taken", "سجّل تناوله اليوم")}</button>
        </section>

        <section className="panel nutrition-card" aria-labelledby="nutrition-title">
          <div className="dashboard-card-heading"><div><p className="eyebrow">{t("FUEL YOUR PROGRESS", "غذِّ تقدمك")}</p><h2 id="nutrition-title">{t("Daily nutrition", "تغذيتك اليومية")}</h2></div><Utensils size={22} /></div>
          <div className="nutrition-meters">
            <div><div className="nutrition-meter-label"><span>{t("Protein", "البروتين")}</span><bdi className="mono" dir="ltr">{tracker?.protein_g ?? 0} / {proteinTarget ?? "—"} g</bdi></div><progress value={Math.min(tracker?.protein_g ?? 0, proteinTarget ?? 1)} max={proteinTarget ?? 1} aria-label={t("Protein target progress", "تقدم هدف البروتين")} /></div>
            <div><div className="nutrition-meter-label"><span>{t("Energy", "الطاقة")}</span><bdi className="mono" dir="ltr">{tracker?.calories ?? 0} / {calorieTarget ?? "—"} kcal</bdi></div><progress value={Math.min(tracker?.calories ?? 0, calorieTarget ?? 1)} max={calorieTarget ?? 1} aria-label={t("Calorie target progress", "تقدم هدف السعرات")} /></div>
          </div>
          {typeof nutrition.note === "string" && <p className="muted nutrition-note">{nutrition.note}</p>}
          {!plan && <p className="muted">{t("Generate your plan to see personalized daily targets.", "أنشئ خطتك لعرض أهدافك الغذائية اليومية.")}</p>}
          <details className="nutrition-editor"><summary>{t("Update today's totals", "حدّث إجماليات اليوم")}</summary><form onSubmit={logNutrition} key={`${day}:${tracker?.protein_g}:${tracker?.calories}`}><label className="field-label">{t("Protein · g", "البروتين · غ")}<input className="field mono" name="protein" type="number" min="0" max="9999" step="0.1" defaultValue={tracker?.protein_g ?? 0} required inputMode="decimal" /></label><label className="field-label">{t("Energy · kcal", "الطاقة · سعرة")}<input className="field mono" name="calories" type="number" min="0" max="100000" step="1" defaultValue={tracker?.calories ?? 0} required inputMode="numeric" /></label><button className="button button-secondary" type="submit" disabled={!storageReady || nutritionBusy}>{nutritionBusy ? t("Saving…", "جارٍ الحفظ…") : t("Save totals", "احفظ الإجماليات")}</button></form></details>
        </section>

        <section className="panel dashboard-preferences" aria-labelledby="display-title">
          <p className="eyebrow">{t("MAKE IT YOURS", "اجعلها مساحتك")}</p><h2 id="display-title">{t("Your pace. Your space.", "إيقاعك. مساحتك.")}</h2>
          <p className="muted">{t("Comfortable to read. Easy to use. Saved to your profile.", "قراءة مريحة واستخدام أسهل. محفوظة في ملفك.")}</p>
          <div className="display-toggles"><button className="button button-secondary" type="button" aria-pressed={senior} onClick={() => void preference({ senior_mode: !senior })} disabled={!ready}><Activity size={18} />{t("Senior Mode", "وضع كبار السن")}<span>{senior ? t("On", "مفعّل") : t("Off", "متوقف")}</span></button><button className="button button-secondary" type="button" aria-pressed={theme === "dark"} onClick={() => void preference({ theme: theme === "dark" ? "light" : "dark" })} disabled={!ready}>{theme === "dark" ? <Moon size={18} /> : <Sun size={18} />}{theme === "dark" ? t("Dark theme", "المظهر الداكن") : t("Light theme", "المظهر الفاتح")}</button></div>
        </section>
      </div>
      <footer className="dashboard-footer"><span>{online ? <ShieldCheck size={15} /> : <WifiOff size={15} />}{online ? t("Saved locally. Ready to sync.", "محفوظ محلياً. جاهز للمزامنة.") : t("You're offline. Your training keeps going.", "أنت دون اتصال. تدريبك مستمر.")}</span><span className="mono">{local?.queue.length ?? 0} {t("QUEUED", "في الانتظار")} · {local?.logs.length ?? 0} {t("SETS TODAY", "مجموعات اليوم")}</span></footer>
      <p className="dashboard-status" role="status" aria-live="polite">{notice}</p>
    </main>
  );
}
