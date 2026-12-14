"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Dumbbell, Heart, LoaderCircle, ShieldCheck, Sparkles, Users } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import type { WorkoutPlanRecord } from "@/lib/offline/db";
import type { AppProfile } from "@/lib/app/types";
import PlanEditor from "@/components/plan/PlanEditor";
import { draftResponse, planPreferences } from "@/lib/app/plan-editor";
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

const initialDraft: Draft = {
  family_role: "adult", age: "30", height_cm: "175", weight_kg: "75", goal: "muscle_gain",
  days_per_week: 3, injuries: [], medical_notes: "",
};

export function OnboardingWizard() {
  const { userId, ready, profileReady, profile, t, language, updateProfile } = useApp();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<WorkoutPlanRecord | null>(null);
  const initialized = useRef<string | null | undefined>(undefined);
  const currentUser = useRef(userId);
  currentUser.current = userId;
  const heading = useRef<HTMLHeadingElement>(null);
  const requestController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!ready || !profileReady || initialized.current === userId) return;
    initialized.current = userId;
    requestController.current?.abort();
    setResult(null);
    setError("");
    setStep(0);
    setDraft(profile ? {
      family_role: profile.family_role ?? "adult", age: String(profile.age ?? 30),
      height_cm: String(profile.height_cm ?? 175), weight_kg: String(profile.weight_kg ?? 75),
      goal: profile.goal ?? "muscle_gain", days_per_week: profile.days_per_week ?? 3,
      injuries: profile.injuries ?? [], medical_notes: profile.medical_notes ?? "",
    } : initialDraft);
  }, [ready, profileReady, profile, userId]);

  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step, result]);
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
      setError(t("Your display preference could not be saved. Please try again.", "معرفناش نحفظ شكل العرض. جرب تاني."));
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
        setError(t("Choose Youth for ages 8–17, or Adult / Senior for ages 18 and above.", "من ٨ لـ ١٧ سنة اختار شباب، ومن ١٨ سنة اختار بالغ أو كبير في السن."));
        return;
      }
      await updateProfile(profilePatch());
      setStep((current) => Math.min(3, current + 1));
    } catch {
      setError(t("Your details could not be saved. Try again.", "معرفناش نحفظ بياناتك. جرب تاني."));
    } finally { setBusy(false); }
  }

  async function generate() {
    if (!userId || !profile || busy) return;
    const ownerId = userId;
    setBusy(true);
    setError("");
    try {
      if (!navigator.onLine) throw new Error(t("Connect to the internet to generate your plan. Your details are saved.", "اتصل بالنت عشان نجهز خطتك. بياناتك محفوظة."));
      const controller = new AbortController();
      requestController.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), 165_000);
      let response: Response;
      let body: { plan?: unknown };
      try {
        response = await fetch("/api/ai/generate-plan", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
          body: JSON.stringify(planPreferences({ ...profile, ...profilePatch(), language })),
        });
        body = await response.json();
      } finally { window.clearTimeout(timeout); }
      if (!response.ok) {
        const english = response.status === 401 ? "Sign in to create your plan."
          : response.status === 429 ? "You have reached the request limit. Please try again later."
            : response.status === 422 ? "We could not find suitable exercises or evidence for these restrictions. Review your details or consult a professional."
              : "Your plan could not be created right now. Your details are saved and you can try again.";
        const arabic = response.status === 401 ? "سجل دخولك عشان نجهز خطتك."
          : response.status === 429 ? "طلبت خطط كتير في وقت قصير. جرب كمان شوية."
            : response.status === 422 ? "ملقيناش تمارين أو أبحاث كفاية تناسب حالتك. راجع بياناتك أو اسأل مختص."
              : "معرفناش نجهز خطتك دلوقتي. بياناتك محفوظة، جرب تاني.";
        throw new Error(t(english, arabic));
      }
      const checked = draftResponse.safeParse(body.plan);
      if (!checked.success) throw new Error(t("The plan response was incomplete. Please try again.", "بيانات الخطة ناقصة. جرب تاني."));
      if (currentUser.current !== ownerId) return;
      setResult({ ...checked.data, owner_user_id: ownerId, updated_at: checked.data.created_at });
    } catch (cause) {
      if (currentUser.current !== ownerId) return;
      setError(cause instanceof DOMException && cause.name === "AbortError"
        ? t("Generation took too long. Please retry when your connection is stable.", "الخطة أخدت وقت طويل. اتأكد من النت وجرب تاني.")
        : cause instanceof Error && !(cause instanceof TypeError || cause instanceof SyntaxError) ? cause.message : t("Your plan could not be generated. Please retry.", "معرفناش نجهز خطتك. جرب تاني."));
    } finally { setBusy(false); requestController.current = null; }
  }

  const steps = [t("Your profile", "ملفك"), t("Your direction", "هدفك"), t("Your health", "صحتك"), t("Your plan", "خطتك")];
  const roles = [
    { id: "adult" as const, name: t("Adult", "بالغ"), detail: t("Your next level starts here.", "هنبدأ من مستواك دلوقتي."), icon: Dumbbell },
    { id: "senior" as const, name: t("Senior", "كبار السن"), detail: t("Larger text. Steady, supported progress.", "خط أكبر وتمارين على مهلك."), icon: Heart },
    { id: "youth" as const, name: t("Youth", "شباب"), detail: t("Technique first. Joint-friendly movement.", "نتعلم الحركة صح ونراعي المفاصل."), icon: Users },
  ];
  const goals = [
    { id: "muscle_gain" as const, name: t("Muscle Hypertrophy", "بناء العضلات"), detail: t("Build muscle, rep by rep.", "كبر عضلاتك واحدة واحدة.") },
    { id: "fat_loss" as const, name: t("Fat Loss", "تقليل الدهون"), detail: t("Sustainable habits. Consistent movement.", "خلي الحركة جزء من يومك.") },
    { id: "strength" as const, name: t("Strength & Conditioning", "القوة واللياقة"), detail: t("Move stronger. Build capacity.", "زود قوتك وقدرتك على التحمل.") },
    { id: "general_fitness" as const, name: t("General Fitness", "اللياقة العامة"), detail: t("More energy for everyday life.", "خلي عندك طاقة أكتر طول اليوم.") },
  ];
  const injuries = [
    { id: "knee_pain", name: t("Knee Pain", "وجع الركبة") },
    { id: "lower_back", name: t("Lower Back / Disc", "وجع أسفل الضهر أو الغضروف") },
    { id: "shoulder_impingement", name: t("Shoulder Impingement", "وجع من انحشار الكتف") },
    { id: "high_blood_pressure", name: t("High Blood Pressure", "ضغط عالي") },
  ];

  return (
    <main id="main-content" className={cn("app-page", styles.page)}>
      <div className={styles.intro}>
        <h1 className="page-heading">{t("Built around you.", "خطتك على مقاسك.")}</h1>
        <p className="muted">{t("Four simple steps. One focused training week.", "في أربع خطوات هتجهز جدول تمرينك للأسبوع.")}</p>
      </div>
      <div className={styles.layout}>
        <aside className={styles.sidebar} aria-label={t("Onboarding progress", "خطوات تجهيز خطتك")}>
          <ol className={styles.steps}>
            {steps.map((label, index) => <li key={label} className={cn(styles.step, index === step && styles.current, index < step && styles.done)} aria-current={index === step ? "step" : undefined}>
              <span className={styles.stepNumber}>{index < step ? <Check size={17} aria-hidden="true" /> : <bdi dir="ltr">0{index + 1}</bdi>}</span>
              <span className={styles.stepLabel}>{label}</span>
            </li>)}
          </ol>
          <div className={styles.sideNote}><ShieldCheck size={22} aria-hidden="true" /><strong>{t("Your pace. Your starting point.", "ابدأ على مهلك.")}</strong><p>{t("Your health context shapes exercise choices, starting loads and recovery. You can update it anytime.", "بنختار التمارين والأوزان والراحة على حسب صحتك. تقدر تعدل بياناتك في أي وقت.")}</p></div>
        </aside>
        <section className={cn("panel", styles.content)} aria-busy={busy}>
          {!result && <h2 ref={heading} tabIndex={-1} className={styles.title}>{[t("Who are we training?", "مين هيتمرن معانا؟"), t("Find your direction.", "عايز توصل لإيه؟"), t("Train with your body.", "إيه اللي نراعيه وإنت بتتمرن؟"), t("Review your details.", "راجع بياناتك.")][step]}</h2>}
          {(!ready || !profileReady) && <p role="status" className="muted">{t("Loading your profile…", "بنفتح ملفك…")}</p>}
          {ready && profileReady && <>
            {step < 3 ? <form onSubmit={next}>
              {step === 0 && <>
                <p className="muted">{t("Choose a profile, then give us your starting measurements.", "اختار الفئة اللي تناسبك واكتب مقاساتك دلوقتي.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Profile role", "فئتك")}</legend><div className={styles.roleGrid}>
                  {roles.map(({ id, name, detail, icon: Icon }) => <label key={id} className={cn(styles.choice, draft.family_role === id && styles.selected)}>
                    <input type="radio" name="family_role" value={id} checked={draft.family_role === id} onChange={() => selectRole(id)} />
                    <Icon size={25} aria-hidden="true" /><strong>{name}</strong><span>{detail}</span>
                  </label>)}
                </div></fieldset>
                <div className={styles.measurements}>
                  <label className="field-label">{t("Age (years)", "سنك (سنة)")}<input className="field mono" inputMode="numeric" type="number" required min={draft.family_role === "youth" ? 8 : 18} max={draft.family_role === "youth" ? 17 : 110} step="1" value={draft.age} onChange={(event) => patch("age", event.target.value)} /></label>
                  <label className="field-label">{t("Height (cm)", "الطول (سم)")}<input className="field mono" inputMode="decimal" type="number" required min="80" max="250" step="0.5" value={draft.height_cm} onChange={(event) => patch("height_cm", event.target.value)} /></label>
                  <label className="field-label">{t("Weight (kg)", "الوزن (كجم)")}<input className="field mono" inputMode="decimal" type="number" required min="20" max="350" step="0.1" value={draft.weight_kg} onChange={(event) => patch("weight_kg", event.target.value)} /></label>
                </div>
                {draft.family_role === "senior" && <p className={styles.callout}><CheckCircle2 size={19} aria-hidden="true" />{t("Senior Mode is on: larger controls, high contrast and a simpler layout.", "شغلنا وضع كبار السن عشان الأزرار تبقى أكبر والقراءة أسهل.")}</p>}
                {draft.family_role === "youth" && <p className={styles.callout}><ShieldCheck size={19} aria-hidden="true" />{t("Ages 8–17: supervised bodyweight practice, no maximal lifts, and recovery days between strength sessions.", "من ٨ لـ ١٧ سنة، اتمرن بوزن جسمك بس وتحت إشراف حد كبير. خد يوم راحة بين تمارين القوة.")}</p>}
              </>}
              {step === 1 && <>
                <p className="muted">{t("A realistic rhythm beats a perfect week on paper.", "اختار عدد أيام تقدر تلتزم بيه كل أسبوع.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Your main goal", "هدفك الأساسي")}</legend><div className={styles.goalGrid}>{goals.map(({ id, name, detail }) => <label key={id} className={cn(styles.choice, draft.goal === id && styles.selected, draft.family_role === "youth" && id === "fat_loss" && styles.disabled)}>
                  <input type="radio" name="goal" value={id} checked={draft.goal === id} disabled={draft.family_role === "youth" && id === "fat_loss"} onChange={() => patch("goal", id)} /><strong>{name}</strong><span>{detail}</span>
                </label>)}</div></fieldset>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Training days per week", "هتتمرن كام يوم في الأسبوع؟")}</legend><div className={styles.days}>{[2, 3, 4, 5, 6].map((day) => <label key={day} className={cn(styles.day, draft.days_per_week === day && styles.selected, draft.family_role === "youth" && day > 3 && styles.disabled)}><input type="radio" name="days_per_week" value={day} checked={draft.days_per_week === day} disabled={draft.family_role === "youth" && day > 3} onChange={() => patch("days_per_week", day)} /><bdi dir="ltr" className="mono">{day}</bdi><span>{t("days", "أيام")}</span></label>)}</div></fieldset>
                {draft.family_role === "youth" && <p className={styles.callout}>{t("Youth plans use 2–3 nonconsecutive strength days and support growth without a calorie deficit target.", "خطة الشباب فيها يومين أو تلاتة تمارين قوة وبينهم راحة. مش هنقلل السعرات وإنت لسه بتكبر.")}</p>}
              </>}
              {step === 2 && <>
                <p className="muted">{t("Tell us what needs extra care. Your plan will respect these restrictions.", "قولنا لو عندك إصابة أو مشكلة صحية عشان ناخدها في حسابنا.")}</p>
                <fieldset className={styles.fieldset}><legend className="field-label">{t("Injuries & medical conditions", "الإصابات والحالات الصحية")}</legend><div className={styles.healthChoices}>
                  {injuries.map(({ id, name }) => <label key={id} className={cn(styles.healthChoice, draft.injuries.includes(id) && styles.selected)}><input type="checkbox" checked={draft.injuries.includes(id)} onChange={() => toggleInjury(id)} /><span>{name}</span></label>)}
                  <label className={cn(styles.healthChoice, draft.injuries.length === 0 && styles.selected)}><input type="checkbox" checked={draft.injuries.length === 0} onChange={() => patch("injuries", [])} /><span>{t("None", "مفيش")}</span></label>
                </div></fieldset>
                <label className="field-label" htmlFor="medical-notes">{t("Anything else we should know?", "في حاجة تانية نراعيها؟")}</label>
                <textarea id="medical-notes" className={cn("field", styles.notes)} maxLength={2000} rows={4} value={draft.medical_notes} onChange={(event) => patch("medical_notes", event.target.value)} placeholder={t("Movement restrictions, medical advice, or exercises that cause discomfort…", "حركة صعبة عليك، نصيحة من الدكتور، أو تمرين بيوجعك…")} />
                <p className={styles.callout}><ShieldCheck size={20} aria-hidden="true" />{t("Pain is a reason to pause. Injury profiles use unloaded calibration; medical conditions need individual guidance for nutrition and exercise.", "لو حسيت بوجع وقف. لو عندك إصابة ابدأ من غير أوزان. اسأل مختص عن التمرين والأكل المناسبين لحالتك.")}</p>
              </>}
              <div className={styles.actions}>{step > 0 && <button type="button" className="button button-secondary" disabled={busy} onClick={() => { setStep((current) => current - 1); setError(""); }}><ArrowLeft size={17} aria-hidden="true" />{t("Back", "رجوع")}</button>}<button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={18} className={styles.spin} aria-hidden="true" /> : null}{t("Continue", "كمل")}<ArrowRight size={17} aria-hidden="true" /></button></div>
            </form> : <>
              {!result && <>
                <p className="muted">{t("Your weekly split, starting weights and daily nutrition guidance — grounded in our research library.", "هنجهزلك جدول الأسبوع وأوزان البداية ونصايح للأكل. هتقدر تراجع الخطة وتعدلها قبل ما تحفظها.")}</p>
                <dl className={styles.review}><div><dt>{t("Profile", "الملف")}</dt><dd>{roles.find((role) => role.id === draft.family_role)?.name}</dd></div><div><dt>{t("Measurements", "القياسات")}</dt><dd className={styles.measurementSummary}><bdi dir="auto"><bdi dir="ltr">{draft.age}</bdi> {t("years", "سنة")}</bdi> · <bdi dir="auto"><bdi dir="ltr">{draft.height_cm}</bdi> {t("cm", "سم")}</bdi> · <bdi dir="auto"><bdi dir="ltr">{draft.weight_kg}</bdi> {t("kg", "كجم")}</bdi></dd></div><div><dt>{t("Direction", "الهدف")}</dt><dd>{goals.find((goal) => goal.id === draft.goal)?.name}</dd></div><div><dt>{t("Weekly rhythm", "أيام التمرين")}</dt><dd><bdi dir="auto"><bdi dir="ltr">{draft.days_per_week}</bdi> {t("training days", "أيام تمرين")}</bdi></dd></div><div><dt>{t("Health context", "الحالة الصحية")}</dt><dd>{draft.injuries.length ? injuries.filter((entry) => draft.injuries.includes(entry.id)).map((entry) => entry.name).join(" · ") : t("No listed conditions", "مفيش مشاكل مسجلة")}{draft.medical_notes && ` · ${t("Notes included", "في ملاحظات")}`}</dd></div></dl>
                <div className={styles.generationNote}><Sparkles size={22} aria-hidden="true" /><div><strong>{t("Made for your starting point.", "ابدأ بوزن مريح.")}</strong><p className="muted">{t("Weights are estimates to calibrate during your warm-up. Your plan will be ready for your next session.", "الأوزان المقترحة تقديرية. جربها وإنت بتسخن وعدلها على حسب قدرتك.")}</p></div></div>
                {!userId && <p className={styles.callout}>{t("Sign in with Google to create and save your personal plan.", "سجل دخولك بجوجل عشان نجهز خطتك وتقدر تحفظها.")} <Link href="/login?next=/onboarding">{t("Sign in", "تسجيل الدخول")}</Link></p>}
                {busy && <p role="status" className={styles.callout}><LoaderCircle size={20} className={styles.spin} aria-hidden="true" />{t("Finding relevant research and building your week. This can take up to a minute…", "بندور في الأبحاث وبنجهز جدولك. ممكن ناخد شوية وقت…")}</p>}
                <div className={styles.actions}><button type="button" className="button button-secondary" disabled={busy} onClick={() => { setStep(2); setError(""); }}><ArrowLeft size={17} aria-hidden="true" />{t("Back", "رجوع")}</button><button type="button" className="button button-primary" disabled={busy || !userId} onClick={generate}><Sparkles size={18} aria-hidden="true" />{busy ? t("Building your plan…", "بنجهز خطتك…") : t("Generate my plan", "جهز خطتي")}</button></div>
              </>}
              {result && result.owner_user_id === userId && <PlanEditor record={result}
                onCancel={() => { setResult(null); setError(""); }}
                onSaved={async () => {
                  if (currentUser.current !== result.owner_user_id) return;
                  await updateProfile({ onboarding_completed: true });
                  if (currentUser.current === result.owner_user_id) router.replace("/dashboard");
                }} />}
            </>}
          </>}
          {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>
      </div>
    </main>
  );
}
