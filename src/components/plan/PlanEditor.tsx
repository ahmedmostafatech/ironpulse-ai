"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, Repeat2, ShieldCheck } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import type { WorkoutPlanRecord } from "@/lib/offline/db";
import { alternatives, catalogEntry, editablePlan, editorLimits, exerciseDetails, planContext, planPreferences, swapExercise, validateEditablePlan } from "@/lib/app/plan-editor";
import { savePlan } from "@/lib/app/save-plan";
import { muscleNames } from "@/lib/offline/exercise-labels";
import styles from "./plan.module.css";

type Props = {
  record: WorkoutPlanRecord;
  onCancel: () => void;
  onSaved: () => void | Promise<void>;
};

function plainText(value: string) {
  return value.replace(/[\u064B-\u065F\u0670]/g, "");
}

export default function PlanEditor({ record, onCancel, onSaved }: Props) {
  const { profile, userId, t } = useApp();
  const [draft, setDraft] = useState(() => editablePlan.safeParse(record.plan).data);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const initial = record.status === "draft";
  const preferences = useMemo(() => profile && planPreferences(profile), [profile]);
  const context = useMemo(() => planContext(record.plan,
    initial && profile ? planPreferences(profile) : undefined,
    !initial ? profile ?? undefined : undefined), [record.plan, initial, profile]);
  const reviewCount = useMemo(() => draft
    ? validateEditablePlan(draft, context).issues.filter((issue) => issue.severity === "review").length
    : 0, [draft, context]);
  const limits = useMemo(() => editorLimits(context), [context]);
  useEffect(() => { heading.current?.focus(); }, []);

  if (!draft || !preferences || !userId || userId !== record.owner_user_id) {
    return <div><p role="alert">{t("This plan could not be opened.", "مش قادرين نفتح الخطة دي.")}</p>
      <button className="button button-secondary" onClick={onCancel}>{t("Back", "رجوع")}</button></div>;
  }
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !draft) return;
    setError("");
    if (!navigator.onLine) {
      setError(t("Reconnect to save your edits.", "اتصل بالنت عشان تحفظ تعديلاتك."));
      return;
    }

    const form = event.currentTarget;
    const data = new FormData(form);
    const plan = structuredClone(draft);
    for (const day of plan.days) {
      for (const [index, exercise] of day.exercises.entries()) {
        const key = `${day.day}.${index}`;
        exercise.sets = Number(data.get(`${key}.sets`));
        exercise.reps_min = Number(data.get(`${key}.reps_min`));
        exercise.reps_max = Number(data.get(`${key}.reps_max`));
        exercise.starting_weight_kg = limits.youth ? 0 : Number(data.get(`${key}.starting_weight_kg`));
        if (exercise.reps_min > exercise.reps_max) {
          const field = form.elements.namedItem(`${key}.reps_max`) as HTMLInputElement;
          field.setCustomValidity(t("Use a maximum at least as large as the minimum.", "خلي الرقم التاني قد الأول أو أكبر منه."));
          field.reportValidity();
          return;
        }
      }
    }
    const validation = validateEditablePlan(plan, context);
    if (!validation.canSave) {
      setError(t("This plan has changes that need correction before saving.", "في تعديلات محتاجة تتصلح قبل حفظ الخطة."));
      return;
    }
    setBusy(true);
    try {
      await savePlan(record, plan, context);
      await onSaved();
    } catch {
      setError(t("Saving did not finish. Check your connection and retry.", "الحفظ مكملش. اتأكد من النت وجرب تاني."));
      setBusy(false);
    }
  }

  return <form className={styles.editor} onSubmit={confirm} aria-busy={busy} onKeyDown={(event) => {
    // Enter while editing one field must not activate the whole plan.
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
  }}>
    <h2 ref={heading} tabIndex={-1}>{t("Review and customize your plan", "راجع خطتك وعدلها براحتك")}</h2>
    <p className="muted">{plainText(record.title)} · {draft.days.length} {t("training days", "أيام تمرين")}</p>
    <p className={styles.tip}><ShieldCheck size={20} aria-hidden="true" />{limits.youth
      ? t("Use bodyweight only, with adult supervision.", "اتمرن بوزن جسمك بس، وخلي حد كبير معاك.")
      : t("Starting weights are estimates. Warm up first. For a zero weight, check with a coach before adding resistance.", "أوزان البداية تقديرية. سخن الأول، ولو الوزن صفر اسأل الكابتن قبل ما تزود أي وزن.")}</p>
    <fieldset disabled={busy}>
      {draft.days.map((day, dayIndex) => <section className={styles.day} key={day.day}>
        <h3><span>{t("Day", "اليوم")} {day.day}</span><bdi>{plainText(day.name)}</bdi></h3>
        {day.exercises.map((exercise, index) => {
          const key = `${day.day}.${index}`;
          const suggestions = alternatives(context, day.exercises, exercise);
          const options = suggestions.recommended
            .map((candidate) => catalogEntry(candidate.exercise.slug))
            .filter((entry): entry is NonNullable<typeof entry> => !!entry);
          const reviewOptions = suggestions.requiresReview
            .map((candidate) => candidate.exercise);
          const details = exerciseDetails(exercise);
          const timed = exercise.rep_unit === "seconds";
          const weightLabel = exercise.load_unit === "per_hand_kg" ? t("Each hand", "كل إيد")
            : exercise.load_unit === "assistance_kg" ? t("Assistance", "مساعدة")
              : exercise.load_unit === "added_kg" ? t("Added weight", "وزن زيادة") : t("Weight", "الوزن");
          return <div key={key} className={styles.exercise}>
            <div className={styles.row}>
              <strong lang="en" dir="ltr">{exercise.name_en}</strong>
              {details && <span>{t(details.primary_muscle, muscleNames[details.primary_muscle])}</span>}
              {options.length || reviewOptions.length ? <label className={styles.swap}>
                <Repeat2 size={16} aria-hidden="true" />{t("Swap exercise", "بدل التمرين")}
                <select value="" aria-label={`${t("Swap exercise", "بدل التمرين")} ${exercise.name_en}`} dir="ltr"
                  onChange={(event) => {
                    const next = options.find((item) => item.slug === event.target.value);
                    if (!next) return;
                    const updated = structuredClone(draft);
                    updated.days[dayIndex].exercises[index] = swapExercise(preferences, context, exercise, next);
                    setDraft(updated);
                  }}>
                  <option value="" disabled>{t("Same muscle alternatives", "بدائل لنفس العضلة")}</option>
                  {options.map((entry) => <option key={entry.slug} value={entry.slug}>{entry.name_en}</option>)}
                  {reviewOptions.length > 0 && <optgroup label={t("Needs review", "محتاجة مراجعة")}>
                    {reviewOptions.map((entry) => <option key={entry.slug} value={entry.slug} disabled>{entry.name.en}</option>)}
                  </optgroup>}
                </select>
              </label> : <small>{t("No suitable swap", "مفيش بديل مناسب")}</small>}
            </div>
            <div className={styles.fields} onInput={(event) => {
              const field = (event.target as HTMLInputElement).form?.elements.namedItem(`${key}.reps_max`);
              if (field instanceof HTMLInputElement) field.setCustomValidity("");
            }}>
              <label>{t("Sets", "مجموعات")}
                <input className="field mono" type="number" name={`${key}.sets`} defaultValue={exercise.sets} min={1} max={limits.maxSets} inputMode="numeric" required />
              </label>
              <label>{timed ? t("Min seconds", "ثواني من") : t("Min reps", "تكرار من")}
              <input key={`min-${timed}`} className="field mono" type="number" name={`${key}.reps_min`} defaultValue={exercise.reps_min} min={limits.minReps} max={limits.maxReps} inputMode="numeric" required />
              </label>
              <label>{timed ? t("Max seconds", "ثواني لحد") : t("Max reps", "تكرار لحد")}
                <input key={`max-${timed}`} className="field mono" type="number" name={`${key}.reps_max`} defaultValue={exercise.reps_max} min={limits.minReps} max={limits.maxReps} inputMode="numeric" required />
              </label>
              <label>{weightLabel} <bdi dir="ltr">kg</bdi>
                <input key={exercise.exercise_id} className="field mono" type="number" name={`${key}.starting_weight_kg`} defaultValue={limits.youth ? 0 : exercise.starting_weight_kg} min={0} max={limits.maxWeight} step="0.25" inputMode="decimal" disabled={limits.youth} required />
              </label>
            </div>
          </div>;
        })}
      </section>)}
    </fieldset>
    {reviewCount > 0 && <p role="status" className={styles.tip}>{t(
      `${reviewCount} plan item(s) need review because some profile or catalog details are missing.`,
      `${reviewCount} عنصر في الخطة محتاج مراجعة بسبب نقص بعض بيانات الملف أو التمرين.`,
    )}</p>}
    {draft.nutrition && <div className={styles.nutrition}>
      {draft.nutrition.calories != null && <strong>{draft.nutrition.calories} {t("kcal / day", "سعر حراري في اليوم")}</strong>}
      {draft.nutrition.protein_g != null && <strong>{draft.nutrition.protein_g} {t("g protein", "جم بروتين")}</strong>}
      <p className="muted">{plainText(draft.nutrition.note)}</p>
    </div>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.actions}>
      <button type="button" className="button button-secondary" disabled={busy} onClick={onCancel}>{initial ? t("Review my details", "راجع بياناتي") : t("Cancel", "إلغاء")}</button>
      <button type="submit" className="button button-primary" disabled={busy}><Check size={18} aria-hidden="true" />
        {busy ? t("Saving…", "بنحفظ خطتك…") : initial ? t("Save & start plan", "اعتماد الخطة وابدأ") : t("Save changes", "احفظ التعديلات")}
      </button>
    </div>
  </form>;
}
