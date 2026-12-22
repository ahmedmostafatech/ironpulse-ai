"use client";

import { useState, type FormEvent } from "react";
import { useApp } from "@/components/app/AppProvider";
import {
  calculateNutrition,
  type MealDocument,
  type MealEntry,
} from "@/domains/nutrition";
import {
  mealTimeInput,
  mealTimeForEdit,
} from "@/application/nutrition/time-input";
import { CatalogPicker, type CatalogDocument } from "./CatalogPicker";
import {
  emptyFacts,
  FactValues,
  QuantityFields,
  snapshotUnits,
  formError,
} from "./NutritionFields";

export function MealEditor({
  existing,
  day,
  timeZone,
  catalog,
  onSave,
  onCancel,
}: {
  existing?: MealDocument;
  day: string;
  timeZone: string;
  catalog: CatalogDocument[];
  onSave: (document: MealDocument) => Promise<void>;
  onCancel: () => void;
}) {
  const { t, language, userId } = useApp();
  const [zone, setZone] = useState(existing?.timeZone ?? timeZone);
  const [wallTime, setWallTime] = useState(
    existing
      ? mealTimeInput(existing.occurredAt, existing.timeZone)
      : `${day}T${mealTimeInput(new Date().toISOString(), timeZone).slice(11)}`,
  );
  const [category, setCategory] = useState(existing?.category ?? "breakfast");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [entries, setEntries] = useState<MealEntry[]>(existing?.entries ?? []);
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
        id: existing?.id ?? crypto.randomUUID(),
        ownerUserId: userId,
        kind: "meal",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        occurredAt: mealTimeForEdit(wallTime, zone, existing),
        timeZone: zone,
        category,
        notes: notes || null,
        entries: entries.map((entry) => ({
          ...entry,
          nutrition: calculateNutrition(entry.snapshot, entry.quantity),
        })),
      });
    } catch (failure) {
      setError(formError(failure, language === "ar"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel nutrition-editor-panel">
      <h2>
        {existing
          ? t("Edit logged meal", "عدل الوجبة المسجلة")
          : t("Log a meal", "سجل وجبة")}
      </h2>
      <form onSubmit={save}>
        <div className="nutrition-fields">
          <label className="field-label">
            {t("Meal category", "نوع الوجبة")}
            <input
              className="field"
              list="meal-categories"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              required
              maxLength={200}
              dir="auto"
            />
            <datalist id="meal-categories">
              <option value="breakfast">{t("Breakfast", "فطار")}</option>
              <option value="lunch">{t("Lunch", "غدا")}</option>
              <option value="dinner">{t("Dinner", "عشا")}</option>
              <option value="snacks">{t("Snacks", "سناك")}</option>
            </datalist>
          </label>
          <label className="field-label">
            {t("Meal date and time", "تاريخ ووقت الوجبة")}
            <input
              className="field"
              type="datetime-local"
              value={wallTime}
              required
              onChange={(event) => setWallTime(event.target.value)}
            />
          </label>
          <label className="field-label">
            {t("Meal timezone (IANA)", "توقيت الوجبة (IANA)")}
            <input
              className="field"
              value={zone}
              onChange={(event) => setZone(event.target.value)}
              required
              dir="ltr"
              placeholder="Africa/Cairo"
              maxLength={100}
            />
          </label>
        </div>
        <p className="muted">
          {t(
            "The clock time above belongs to this timezone. You can use your own meal category.",
            "الساعة المكتوبة فوق حسب التوقيت المختار. تقدر تكتب نوع وجبة خاص بيك.",
          )}
        </p>
        <label className="field-label">
          {t("Notes (optional)", "ملاحظات (اختياري)")}
          <textarea
            className="field"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={2000}
            dir="auto"
          />
        </label>
        <h3>{t("Logged foods", "الأصناف المسجلة")}</h3>
        {!entries.length && (
          <p className="muted">
            {t(
              "No foods added. An empty meal records no intake.",
              "لسه مفيش أصناف. الوجبة الفاضية مش بتسجل أكل.",
            )}
          </p>
        )}
        {entries.map((entry, index) => {
          let facts = null;
          try {
            facts = calculateNutrition(entry.snapshot, entry.quantity);
          } catch {
            /* Keep invalid draft editable. */
          }
          return (
            <div className="nutrition-entry" key={entry.id}>
              <strong dir="auto">
                {language === "ar"
                  ? (entry.snapshot.name.ar ?? entry.snapshot.name.en)
                  : entry.snapshot.name.en}
              </strong>
              <QuantityFields
                value={entry.quantity}
                units={snapshotUnits(entry.snapshot)}
                onChange={(quantity) =>
                  setEntries(
                    entries.map((item, position) =>
                      position === index ? { ...item, quantity } : item,
                    ),
                  )
                }
              />
              {facts ? (
                <FactValues facts={facts} />
              ) : (
                <p className="nutrition-error">
                  {t(
                    "Check this quantity and conversion.",
                    "راجع الكمية والتحويل.",
                  )}
                </p>
              )}
              <p className="muted">
                {t("Saved source", "المصدر وقت التسجيل")}:{" "}
                {entry.snapshot.source.reference ??
                  t("User entered", "إدخال المستخدم")}
              </p>
              <button
                className="button button-secondary"
                type="button"
                onClick={() =>
                  setEntries(entries.filter((item) => item.id !== entry.id))
                }
              >
                {t("Remove entry", "احذف الصنف")}
              </button>
            </div>
          );
        })}
        <CatalogPicker
          catalog={catalog}
          onAdd={(snapshot, quantity) =>
            setEntries([
              ...entries,
              {
                id: crypto.randomUUID(),
                snapshot,
                quantity,
                nutrition: emptyFacts,
              },
            ])
          }
        />
        <p className="muted">
          {t(
            "Each saved entry keeps the nutrition source used here, even if its food or recipe changes later.",
            "كل صنف بيحتفظ بالقيم ومصدرها وقت التسجيل، حتى لو الصنف أو الوصفة اتعدلوا بعد كده.",
          )}
        </p>
        {error && (
          <p role="alert" className="nutrition-error">
            {error}
          </p>
        )}
        <div className="nutrition-actions">
          <button className="button button-primary" disabled={busy}>
            {busy
              ? t("Saving…", "بنحفظ…")
              : t("Confirm and save meal", "أكد واحفظ الوجبة")}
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
