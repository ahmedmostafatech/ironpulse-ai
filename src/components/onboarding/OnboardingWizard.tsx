"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Dumbbell, Heart, LoaderCircle, ShieldCheck, Sparkles, Users } from "lucide-react";
import { z } from "zod";
import { useApp } from "@/components/app/AppProvider";
import { db, type WorkoutPlanRecord } from "@/lib/offline/db";
import type { AppProfile } from "@/lib/app/types";
import { cn } from "@/lib/utils";
import styles from "./onboarding.module.css";

type FamilyRole = "adult" | "senior" | "youth";
type Goal = "muscle_gain" | "fat_loss" | "strength" | "general_fitness";
interface Draft {
  family_role: FamilyRole;
  age: string;
  height_cm: string;
  weight_kg: string;
  goal: Goal;
  days_per_week: number;
  injuries: string[];
  medical_notes: string;
}

const planResponse = z.object({
  id: z.string().uuid(),
  title: z.string(),
  goal: z.string(),
  status: z.literal("active"),
  created_at: z.string(),
  plan: z.object({
    days: z.array(z.object({
      day: z.number(), name: z.string(), exercises: z.array(z.object({
        exercise_id: z.string(), name_en: z.string(), name_ar: z.string(),
        starting_weight_kg: z.number(), sets: z.number(), reps_min: z.number(), reps_max: z.number(),
      }).passthrough()),
    }).passthrough()).min(1),
    nutrition: z.object({ calories: z.number().nullable(), protein_g: z.number().nullable(), note: z.string() }),
  }).passthrough(),
});

const initialDraft: Draft = {
  family_role: "adult", age: "30", height_cm: "175", weight_kg: "75", goal: "muscle_gain",
  days_per_week: 3, injuries: [], medical_notes: "",
};

export function OnboardingWizard() {
  const { userId, ready, profile, t, language, updateProfile } = useApp();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<z.infer<typeof planResponse> | null>(null);
  const [saved, setSaved] = useState(false);
  const initialized = useRef<string | null | undefined>(undefined);
  const currentUser = useRef(userId);
  currentUser.current = userId;
  const heading = useRef<HTMLHeadingElement>(null);
  const requestController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!ready || initialized.current === userId) return;
    initialized.current = userId;
    requestController.current?.abort();
    setResult(null);
    setSaved(false);
    setStep(0);
    if (profile) setDraft({
      family_role: profile.family_role ?? "adult", age: String(profile.age ?? 30),
      height_cm: String(profile.height_cm ?? 175), weight_kg: String(profile.weight_kg ?? 75),
      goal: profile.goal ?? "muscle_gain", days_per_week: profile.days_per_week ?? 3,
      injuries: profile.injuries ?? [], medical_notes: profile.medical_notes ?? "",
    });
  }, [ready, profile, userId]);

  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  useEffect(() => () => requestController.current?.abort(), []);

  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError("");
  };

  function selectRole(role: FamilyRole) {
    const age = Number(draft.age);
    const selected = { ...draft, family_role: role,
      age: String(role === "youth" ? (age >= 8 && age < 18 ? age : 14) : role === "senior" ? Math.max(65, age) : Math.max(18, age)),
      days_per_week: role === "youth" ? Math.min(3, draft.days_per_week) : draft.days_per_week,
      goal: role === "youth" && draft.goal === "fat_loss" ? "general_fitness" as const : draft.goal,
    };
    setDraft(selected);
    void updateProfile({ family_role: role, age: Number(selected.age), days_per_week: selected.days_per_week, goal: selected.goal, senior_mode: role === "senior" }).catch(() => {
      setError(t("Your display preference could not be saved. Please try again.", "تعذر حفظ تفضيل العرض. حاول مرة أخرى."));
    });
  }

  function toggleInjury(tag: string) {
    patch("injuries", draft.injuries.includes(tag) ? draft.injuries.filter((entry) => entry !== tag) : [...draft.injuries, tag]);
  }

  function profilePatch(): Partial<AppProfile> {
    return {
      family_role: draft.family_role, age: Number(draft.age), height_cm: Number(draft.height_cm),
      weight_kg: Number(draft.weight_kg), goal: draft.goal, days_per_week: draft.days_per_week,
      injuries: draft.injuries, medical_notes: draft.medical_notes.trim(),
      senior_mode: draft.family_role === "senior" ? true : profile?.senior_mode ?? false,
    };
  }

  async function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (step === 0 && ((Number(draft.age) < 18) !== (draft.family_role === "youth"))) {
        throw new Error(t("Choose Youth for ages 8–17, or Adult / Senior for ages 18 and above.", "اختر فئة الشباب لعمر ٨–١٧ أو البالغين / كبار السن من عمر ١٨."));
      }
      await updateProfile(profilePatch());
      setStep((current) => Math.min(3, current + 1));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Your details could not be saved. Try again.", "تعذر حفظ بياناتك. حاول مرة أخرى."));
    } finally { setBusy(false); }
  }

  async function generate() {
    if (!userId || busy) return;
    const ownerId = userId;
    setBusy(true);
    setError("");
    try {
      let generated = result;
      if (!generated) {
        // Commit the complete draft locally before any network request so a
        // failed attempt or reload can resume from the saved answers.
        await updateProfile(profilePatch());
        if (currentUser.current !== ownerId) return;
        if (!navigator.onLine) throw new Error(t("Connect to the internet to generate your plan. Your details are saved.", "اتصل بالإنترنت لإنشاء خطتك. بياناتك محفوظة."));
        const controller = new AbortController();
        requestController.current = controller;
        const timeout = window.setTimeout(() => controller.abort(), 165_000);
        let response: Response;
        let body: { error?: { message?: unknown }; plan?: unknown };
        try {
          response = await fetch("/api/ai/generate-plan", {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
            body: JSON.stringify({
              metrics: { age: Number(draft.age), height_cm: Number(draft.height_cm), weight_kg: Number(draft.weight_kg), experience: "beginner", sex: "unspecified" },
              goal: draft.goal, family_role: draft.family_role, injuries: draft.injuries,
              medical_notes: draft.medical_notes.trim(), days_per_week: draft.days_per_week, session_minutes: 45,
              equipment: [], language,
            }),
          });
          body = await response.json();
        } finally { window.clearTimeout(timeout); }
        if (!response.ok) {
          const english = response.status === 401 ? "Sign in to create your plan."
            : response.status === 429 ? "You have reached the request limit. Please try again later."
              : response.status === 422 ? "We could not find suitable exercises or evidence for these restrictions. Review your details or consult a professional."
                : "Your plan could not be created right now. Your details are saved and you can try again.";
          const arabic = response.status === 401 ? "سجل الدخول لإنشاء خطتك."
            : response.status === 429 ? "وصلت إلى حد الطلبات. حاول لاحقاً."
              : response.status === 422 ? "لم نجد تمارين أو أدلة كافية لهذه القيود. راجع بياناتك أو استشر مختصاً."
                : "تعذر إنشاء خطتك الآن. بياناتك محفوظة ويمكنك المحاولة مرة أخرى.";
          throw new Error(t(english, arabic));
        }
        const checked = planResponse.safeParse(body.plan);
        if (!checked.success) throw new Error(t("The plan response was incomplete. Please try again.", "لم تكتمل بيانات الخطة. حاول مرة أخرى."));
        if (currentUser.current !== ownerId) return;
        generated = checked.data;
        setResult(generated);
      }
      if (currentUser.current !== ownerId) throw new Error(t("Your account changed. Return to your profile before saving this plan.", "تغير حسابك. ارجع إلى ملفك قبل حفظ هذه الخطة."));
      const localPlan: WorkoutPlanRecord = {
        id: generated.id, owner_user_id: ownerId, title: generated.title, goal: generated.goal,
        status: "active", created_at: generated.created_at, updated_at: generated.created_at, plan: generated.plan,
      };
      await db.transaction("rw", db.active_plan, db.workout_plans, async () => {
        await db.active_plan.where("owner_user_id").equals(ownerId).modify({ status: "archived" });
        await db.workout_plans.where("owner_user_id").equals(ownerId).modify({ status: "archived" });
        await db.active_plan.put(localPlan);
        await db.workout_plans.put(localPlan);
      });
      if (currentUser.current !== ownerId) throw new Error(t("Your account changed. Your plan remains saved to its original account.", "تغير حسابك. تظل خطتك محفوظة في حسابها الأصلي."));
      await updateProfile({ ...profilePatch(), onboarding_completed: true });
      setSaved(true);
    } catch (cause) {
      if (currentUser.current !== ownerId) return;
      setError(cause instanceof DOMException && cause.name === "AbortError"
        ? t("Generation took too long. Please retry when your connection is stable.", "استغرق إنشاء الخطة وقتاً طويلاً. أعد المحاولة مع اتصال مستقر.")
        : cause instanceof Error ? cause.message : t("Your plan could not be saved. Please retry.", "تعذر حفظ خطتك. حاول مرة أخرى."));
    } finally { setBusy(false); requestController.current = null; }
  }

  const steps = [t("Your profile", "ملفك"), t("Your direction", "هدفك"), t("Your health", "صحتك"), t("Your plan", "خطتك")];
  const roles = [
    { id: "adult" as const, name: t("Adult", "بالغ"), detail: t("Your next level starts here.", "مستواك القادم يبدأ هنا."), icon: Dumbbell },
    { id: "senior" as const, name: t("Senior — والدك", "كبار السن — والدك"), detail: t("Larger text. Steady, supported progress.", "خط أكبر. وتقدّم ثابت ومدعوم."), icon: Heart },
    { id: "youth" as const, name: t("Youth — أخوك الصغير", "شباب — أخوك الصغير"), detail: t("Technique first. Joint-friendly movement.", "التقنية أولاً. حركة تراعي المفاصل."), icon: Users },
  ];
  const goals = [
    { id: "muscle_gain" as const, name: t("Muscle Hypertrophy", "بناء العضلات"), detail: t("Build muscle, rep by rep.", "ابنِ عضلاتك، تكراراً بعد تكرار.") },
    { id: "fat_loss" as const, name: t("Fat Loss", "خفض الدهون"), detail: t("Sustainable habits. Consistent movement.", "عادات مستمرة. وحركة منتظمة.") },
    { id: "strength" as const, name: t("Strength & Conditioning", "القوة واللياقة"), detail: t("Move stronger. Build capacity.", "تحرك بقوة. وطوّر قدراتك.") },
    { id: "general_fitness" as const, name: t("General Fitness", "اللياقة العامة"), detail: t("More energy for everyday life.", "طاقة أكبر لحياتك اليومية.") },
  ];
  const injuries = [
    { id: "knee_pain", name: t("Knee Pain", "ألم الركبة") },
    { id: "lower_back", name: t("Lower Back / Disc", "أسفل الظهر / الغضروف") },
    { id: "shoulder_impingement", name: t("Shoulder Impingement", "انحشار الكتف") },
    { id: "high_blood_pressure", name: t("High Blood Pressure", "ارتفاع ضغط الدم") },
  ];

  return (
    <main id="main-content" className={cn("app-page", styles.page)}>
      <div className={styles.intro}>
        <h1 className="page-heading">{t("Built around you.", "خطتك على مقاسك.")}</h1>
        <p className="muted">{t("Four simple steps. One focused training week.", "أربع خطوات بسيطة. وأسبوع تدريبي واضح.")}</p>
      </div>
      <div className={styles.layout}>
        <aside className={styles.sidebar} aria-label={t("Onboarding progress", "تقدم الإعداد")}>
          <ol className={styles.steps}>
            {steps.map((label, index) => <li key={label} className={cn(styles.step, index === step && styles.current, index < step && styles.done)} aria-current={index === step ? "step" : undefined}>
              <span className={styles.stepNumber}>{index < step ? <Check size={17} aria-hidden="true" /> : <bdi dir="ltr">0{index + 1}</bdi>}</span>
              <span className={styles.stepLabel}>{label}</span>
            </li>)}
          </ol>
          <div className={styles.sideNote}><ShieldCheck size={22} aria-hidden="true" /><strong>{t("Your pace. Your starting point.", "إيقاعك. ونقطة بدايتك.")}</strong><p>{t("Your health context shapes exercise choices, starting loads and recovery. You can update it anytime.", "تساعد حالتك الصحية في اختيار التمارين والأوزان والراحة. يمكنك تعديلها في أي وقت.")}</p></div>
        </aside>
        <section className={cn("panel", styles.content)} aria-busy={busy}>
          <h2 ref={heading} tabIndex={-1} className={styles.title}>{[t("Who are we training?", "مين هيتمرّن معانا؟"), t("Find your direction.", "حدد وجهتك."), t("Train with your body.", "تمرّن بما يناسب جسمك."), saved ? t("Your week is ready.", "أسبوعك جاهز.") : t("Make it your own.", "خلّيها خطتك.")][step]}</h2>
          {!ready && <p role="status" className="muted">{t("Loading your profile…", "جارٍ تحميل ملفك…")}</p>}
          {ready && <>
            {step < 3 ? <form onSubmit={next}>
              {step === 0 && <>
                <p className="muted">{t("Choose a profile, then give us your starting measurements.", "اختر ملفاً، ثم أدخل قياساتك الحالية.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Profile role", "نوع الملف")}</legend><div className={styles.roleGrid}>
                  {roles.map(({ id, name, detail, icon: Icon }) => <label key={id} className={cn(styles.choice, draft.family_role === id && styles.selected)}>
                    <input type="radio" name="family_role" value={id} checked={draft.family_role === id} onChange={() => selectRole(id)} />
                    <Icon size={25} aria-hidden="true" /><strong>{name}</strong><span>{detail}</span>
                  </label>)}
                </div></fieldset>
                <div className={styles.measurements}>
                  <label className="field-label">{t("Age (years)", "العمر (سنة)")}<input className="field mono" inputMode="numeric" type="number" required min={draft.family_role === "youth" ? 8 : 18} max={draft.family_role === "youth" ? 17 : 110} step="1" value={draft.age} onChange={(event) => patch("age", event.target.value)} /></label>
                  <label className="field-label">{t("Height (cm)", "الطول (سم)")}<input className="field mono" inputMode="decimal" type="number" required min="80" max="250" step="0.5" value={draft.height_cm} onChange={(event) => patch("height_cm", event.target.value)} /></label>
                  <label className="field-label">{t("Weight (kg)", "الوزن (كجم)")}<input className="field mono" inputMode="decimal" type="number" required min="20" max="350" step="0.1" value={draft.weight_kg} onChange={(event) => patch("weight_kg", event.target.value)} /></label>
                </div>
                {draft.family_role === "senior" && <p className={styles.callout}><CheckCircle2 size={19} aria-hidden="true" />{t("Senior Mode is on: larger controls, high contrast and a simpler layout.", "وضع كبار السن مفعّل: أزرار أكبر، وتباين أوضح، وتخطيط أبسط.")}</p>}
                {draft.family_role === "youth" && <p className={styles.callout}><ShieldCheck size={19} aria-hidden="true" />{t("Ages 8–17: supervised bodyweight practice, no maximal lifts, and recovery days between strength sessions.", "عمر ٨–١٧: تمارين بوزن الجسم مع إشراف، دون أوزان قصوى، وأيام راحة بين جلسات القوة.")}</p>}
              </>}
              {step === 1 && <>
                <p className="muted">{t("A realistic rhythm beats a perfect week on paper.", "إيقاع يناسب حياتك أهم من أسبوع مثالي على الورق.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Your main goal", "هدفك الأساسي")}</legend><div className={styles.goalGrid}>{goals.map(({ id, name, detail }) => <label key={id} className={cn(styles.choice, draft.goal === id && styles.selected, draft.family_role === "youth" && id === "fat_loss" && styles.disabled)}>
                  <input type="radio" name="goal" value={id} checked={draft.goal === id} disabled={draft.family_role === "youth" && id === "fat_loss"} onChange={() => patch("goal", id)} /><strong>{name}</strong><span>{detail}</span>
                </label>)}</div></fieldset>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Training days per week", "أيام التدريب أسبوعياً")}</legend><div className={styles.days}>{[2, 3, 4, 5, 6].map((day) => <label key={day} className={cn(styles.day, draft.days_per_week === day && styles.selected, draft.family_role === "youth" && day > 3 && styles.disabled)}><input type="radio" name="days_per_week" value={day} checked={draft.days_per_week === day} disabled={draft.family_role === "youth" && day > 3} onChange={() => patch("days_per_week", day)} /><bdi dir="ltr" className="mono">{day}</bdi><span>{t("days", "أيام")}</span></label>)}</div></fieldset>
                {draft.family_role === "youth" && <p className={styles.callout}>{t("Youth plans use 2–3 nonconsecutive strength days and support growth without a calorie deficit target.", "تتضمن خطط الشباب يومين إلى ثلاثة أيام قوة غير متتالية، وتدعم النمو دون هدف لعجز السعرات.")}</p>}
              </>}
              {step === 2 && <>
                <p className="muted">{t("Tell us what needs extra care. Your plan will respect these restrictions.", "أخبرنا بما يحتاج عناية إضافية. ستراعي خطتك هذه القيود.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Injuries & medical conditions", "الإصابات والحالات الصحية")}</legend><div className={styles.healthChoices}>
                  {injuries.map(({ id, name }) => <label key={id} className={cn(styles.healthChoice, draft.injuries.includes(id) && styles.selected)}><input type="checkbox" checked={draft.injuries.includes(id)} onChange={() => toggleInjury(id)} /><span>{name}</span></label>)}
                  <label className={cn(styles.healthChoice, draft.injuries.length === 0 && styles.selected)}><input type="checkbox" checked={draft.injuries.length === 0} onChange={() => patch("injuries", [])} /><span>{t("None", "لا يوجد")}</span></label>
                </div></fieldset>
                <label className="field-label" htmlFor="medical-notes">{t("Anything else we should know?", "أي تفاصيل أخرى نحتاج نعرفها؟")}</label>
                <textarea id="medical-notes" className={cn("field", styles.notes)} maxLength={2000} rows={4} value={draft.medical_notes} onChange={(event) => patch("medical_notes", event.target.value)} placeholder={t("Movement restrictions, medical advice, or exercises that cause discomfort…", "قيود الحركة، نصائح الطبيب، أو تمارين تسبب لك الانزعاج…")} />
                <p className={styles.callout}><ShieldCheck size={20} aria-hidden="true" />{t("Pain is a reason to pause. Injury profiles use unloaded calibration; medical conditions need individual guidance for nutrition and exercise.", "الألم سبب للتوقف. تبدأ ملفات الإصابات بمعايرة دون أوزان موصوفة، وتحتاج الحالات الصحية إرشاداً فردياً للتغذية والتمرين.")}</p>
              </>}
              <div className={styles.actions}>{step > 0 && <button type="button" className="button button-secondary" disabled={busy} onClick={() => { setStep((current) => current - 1); setError(""); }}><ArrowLeft size={17} aria-hidden="true" />{t("Back", "رجوع")}</button>}<button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={18} className={styles.spin} aria-hidden="true" /> : null}{t("Continue", "متابعة")}<ArrowRight size={17} aria-hidden="true" /></button></div>
            </form> : <>
              {!saved && <>
                <p className="muted">{t("Your weekly split, starting weights and daily nutrition guidance — grounded in our research library.", "تقسيم أسبوعك وأوزان البداية وإرشادات التغذية اليومية، استناداً إلى مكتبتنا البحثية.")}</p>
                <dl className={styles.review}><div><dt>{t("Profile", "الملف")}</dt><dd>{roles.find((role) => role.id === draft.family_role)?.name}</dd></div><div><dt>{t("Measurements", "القياسات")}</dt><dd className={styles.measurementSummary}><bdi dir="auto"><bdi dir="ltr">{draft.age}</bdi> {t("years", "سنة")}</bdi> · <bdi dir="auto"><bdi dir="ltr">{draft.height_cm}</bdi> {t("cm", "سم")}</bdi> · <bdi dir="auto"><bdi dir="ltr">{draft.weight_kg}</bdi> {t("kg", "كجم")}</bdi></dd></div><div><dt>{t("Direction", "الهدف")}</dt><dd>{goals.find((goal) => goal.id === draft.goal)?.name}</dd></div><div><dt>{t("Weekly rhythm", "الإيقاع الأسبوعي")}</dt><dd><bdi dir="auto"><bdi dir="ltr">{draft.days_per_week}</bdi> {t("training days", "أيام تدريب")}</bdi></dd></div><div><dt>{t("Health context", "الحالة الصحية")}</dt><dd>{draft.injuries.length ? injuries.filter((entry) => draft.injuries.includes(entry.id)).map((entry) => entry.name).join(" · ") : t("No listed conditions", "لا توجد حالات محددة")}{draft.medical_notes && ` · ${t("Notes included", "ملاحظات مرفقة")}`}</dd></div></dl>
                <div className={styles.generationNote}><Sparkles size={22} aria-hidden="true" /><div><strong>{t("Made for your starting point.", "مصممة لنقطة بدايتك.")}</strong><p className="muted">{t("Weights are estimates to calibrate during your warm-up. Your plan will be ready for your next session.", "الأوزان تقديرات تُراجع أثناء الإحماء. ستكون خطتك جاهزة لجلستك القادمة.")}</p></div></div>
                {!userId && <p className={styles.callout}>{t("Sign in with Google to create and save your personal plan.", "سجّل الدخول بجوجل لإنشاء خطتك الشخصية وحفظها.")} <Link href="/login?next=/onboarding">{t("Sign in", "تسجيل الدخول")}</Link></p>}
                {busy && <p role="status" className={styles.callout}><LoaderCircle size={20} className={styles.spin} aria-hidden="true" />{t("Finding relevant research and building your week. This can take up to a minute…", "نبحث عن الأدلة ونبني أسبوعك التدريبي. قد يستغرق ذلك دقيقة…")}</p>}
                <div className={styles.actions}><button type="button" className="button button-secondary" disabled={busy || !!result} onClick={() => { setStep(2); setError(""); }}><ArrowLeft size={17} aria-hidden="true" />{t("Back", "رجوع")}</button><button type="button" className="button button-primary" disabled={busy || !userId} onClick={generate}><Sparkles size={18} aria-hidden="true" />{busy ? t("Building your plan…", "جارٍ إنشاء خطتك…") : result ? t("Retry saving my plan", "إعادة حفظ خطتي") : t("Generate my plan", "إنشاء خطتي")}</button></div>
              </>}
              {saved && result && <div className={styles.success}><div className={styles.successIcon}><CheckCircle2 size={32} aria-hidden="true" /></div><h3>{result.title}</h3><p className="muted">{t("Your plan is saved and ready for your next session.", "حُفظت خطتك وأصبحت جاهزة لجلستك القادمة.")}</p><div className={styles.planDays}>{result.plan.days.map((day) => <div key={day.day}><span className="mono"><bdi dir="ltr">0{day.day}</bdi></span><strong>{day.name}</strong><span className="muted"><bdi dir="ltr">{day.exercises.length}</bdi> {t("exercises", "تمارين")}</span></div>)}</div><div className={styles.nutritionSummary}>{result.plan.nutrition.calories !== null && <bdi dir="auto"><bdi className="mono" dir="ltr">{result.plan.nutrition.calories}</bdi> {t("kcal / day", "سعرة حرارية يومياً")}</bdi>}{result.plan.nutrition.protein_g !== null && <bdi dir="auto"><bdi className="mono" dir="ltr">{result.plan.nutrition.protein_g}</bdi> {t("g protein", "جم بروتين")}</bdi>}</div><p className="muted">{result.plan.nutrition.note}</p><Link className="button button-primary" href="/dashboard">{t("Open my command center", "افتح مركز تدريبي")}<ArrowRight size={18} aria-hidden="true" /></Link></div>}
            </>}
          </>}
          {error && <p role="alert" className={styles.error}>{error}{result && !saved ? ` ${t("Your plan is safe. Retry to finish saving it.", "خطتك محفوظة. أعد المحاولة لإكمال الحفظ.")}` : ""}</p>}
        </section>
      </div>
    </main>
  );
}
