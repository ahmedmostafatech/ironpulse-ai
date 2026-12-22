"use client";

import { useState, type FormEvent } from "react";
import { useApp } from "@/components/app/AppProvider";
import { type NutritionGoalsDocument } from "@/domains/nutrition";
import { emptyFacts, FactInputs, formError } from "./NutritionFields";

export function GoalsEditor({
  existing,
  onSave,
  onCancel,
}: {
  existing?: NutritionGoalsDocument;
  onSave: (document: NutritionGoalsDocument) => Promise<void>;
  onCancel: () => void;
}) {
  const { t, language, userId } = useApp();
  const [targets, setTargets] = useState(existing?.targets ?? emptyFacts);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!userId || busy) return;
    setBusy(true);
    setError("");
    const now = new Date().toISOString();
    try {
      await onSave({
        schemaVersion: 1,
        id: userId,
        ownerUserId: userId,
        kind: "goals",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        targets,
        provenance: {
          source: "user_reported",
          recordedOn: now.slice(
            0,
            10,
          ) as NutritionGoalsDocument["provenance"]["recordedOn"],
        },
      });
    } catch (failure) {
      setError(formError(failure, language === "ar"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel nutrition-editor-panel">
      <h2>{t("Your optional daily targets", "أهدافك اليومية الاختيارية")}</h2>
      <p className="muted">
        {t(
          "Enter targets you chose. Blank means no target. Plan estimates are kept separate and never applied here.",
          "اكتب الأهداف اللي اخترتها. الفاضي معناه مفيش هدف. تقديرات خطة التمرين مش بتتحط هنا تلقائياً.",
        )}
      </p>
      <form onSubmit={save}>
        <FactInputs value={targets} onChange={setTargets} />
        {error && (
          <p role="alert" className="nutrition-error">
            {error}
          </p>
        )}
        <div className="nutrition-actions">
          <button className="button button-primary" disabled={busy}>
            {busy
              ? t("Saving…", "بنحفظ…")
              : t("Save my targets", "احفظ أهدافي")}
          </button>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={onCancel}
          >
            {t("Cancel", "إلغاء")}
          </button>
        </div>
      </form>
    </section>
  );
}
