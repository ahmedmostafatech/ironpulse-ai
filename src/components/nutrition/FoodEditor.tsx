"use client";

import { useState, type FormEvent } from "react";
import { useApp } from "@/components/app/AppProvider";
import type { FoodDocument, NutritionQuantity } from "@/domains/nutrition";
import {
  emptyFacts,
  FactInputs,
  formError,
  QuantityFields,
} from "./NutritionFields";

export function FoodEditor({
  existing,
  onSave,
  onCancel,
}: {
  existing?: FoodDocument;
  onSave: (document: FoodDocument) => Promise<void>;
  onCancel: () => void;
}) {
  const { userId, t, language } = useApp();
  const [name, setName] = useState(existing?.name.en ?? "");
  const [arabicName, setArabicName] = useState(existing?.name.ar ?? "");
  const [category, setCategory] = useState(existing?.category ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [facts, setFacts] = useState(existing?.nutrition.facts ?? emptyFacts);
  const [basis, setBasis] = useState<NutritionQuantity>(
    existing?.nutrition.basis ?? { value: 100, unit: "g" },
  );
  const [customUnit, setCustomUnit] = useState(
    existing?.nutrition.basis.unit.startsWith("custom:")
      ? existing.nutrition.basis.unit.slice(7)
      : "",
  );
  const [sourceKind, setSourceKind] = useState<FoodDocument["source"]["kind"]>(
    existing?.source.kind ?? "user",
  );
  const [reference, setReference] = useState(existing?.source.reference ?? "");
  const [density, setDensity] = useState(
    existing?.gramsPerMilliliter?.toString() ?? "",
  );
  const [conversions, setConversions] = useState(existing?.conversions ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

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
        kind: "food",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        name: { en: name, ar: arabicName || null },
        category,
        description: description || null,
        nutrition: { basis, facts },
        conversions,
        gramsPerMilliliter: density === "" ? null : Number(density),
        source: { kind: sourceKind, reference: reference || null },
        quality:
          sourceKind === "label"
            ? "label"
            : sourceKind === "reference"
              ? "reference"
              : "user_entered",
        imageRef: existing?.imageRef ?? null,
      });
    } catch (failure) {
      setError(formError(failure, language === "ar"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="panel nutrition-editor-panel"
      aria-labelledby="food-editor-title"
    >
      <h2 id="food-editor-title">
        {existing
          ? t("Edit food", "عدل الصنف")
          : t("Create your food", "ضيف صنف بتاعك")}
      </h2>
      <form onSubmit={save}>
        <div className="nutrition-fields">
          <label className="field-label">
            {t("Food name", "اسم الصنف")}
            <input
              className="field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={200}
              dir="auto"
            />
          </label>
          <label className="field-label">
            {t("Arabic name (optional)", "الاسم بالعربي (اختياري)")}
            <input
              className="field"
              value={arabicName}
              onChange={(event) => setArabicName(event.target.value)}
              maxLength={200}
              dir="auto"
            />
          </label>
          <label className="field-label">
            {t("Food category", "نوع الصنف")}
            <input
              className="field"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              required
              maxLength={200}
              dir="auto"
            />
          </label>
        </div>
        <label className="field-label">
          {t("Description (optional)", "الوصف (اختياري)")}
          <textarea
            className="field"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={2000}
            dir="auto"
          />
        </label>
        <fieldset>
          <legend>
            {t("Nutrition measurement basis", "القيم دي لكل كمية قد إيه؟")}
          </legend>
          <QuantityFields value={basis} onChange={setBasis} />
          <label className="field-label">
            {t("Named serving (optional)", "اسم حصة خاصة (اختياري)")}
            <input
              className="field"
              value={customUnit}
              maxLength={80}
              onChange={(event) => {
                setCustomUnit(event.target.value);
                if (event.target.value)
                  setBasis({ ...basis, unit: `custom:${event.target.value}` });
                else if (basis.unit.startsWith("custom:"))
                  setBasis({ ...basis, unit: "serving" });
              }}
              placeholder={t("For example: my cup", "مثلاً: كوباية البيت")}
            />
          </label>
          <p className="muted">
            {t(
              "Enter only values you know for this exact quantity. Leave missing facts blank.",
              "اكتب القيم المعروفة للكمية دي بالضبط. سيب المعلومة الناقصة فاضية.",
            )}
          </p>
          <FactInputs value={facts} onChange={setFacts} />
        </fieldset>
        <div className="nutrition-fields">
          <label className="field-label">
            {t("Source", "مصدر القيم")}
            <select
              className="field"
              value={sourceKind}
              onChange={(event) =>
                setSourceKind(
                  event.target.value as FoodDocument["source"]["kind"],
                )
              }
            >
              <option value="user">
                {t("Values I entered", "قيم دخلتها بنفسي")}
              </option>
              <option value="label">{t("Package label", "ملصق العبوة")}</option>
              <option value="reference">
                {t("Named reference", "مرجع معروف")}
              </option>
            </select>
          </label>
          <label className="field-label">
            {t("Source details", "تفاصيل المصدر")}
            <input
              className="field"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              required={sourceKind === "label" || sourceKind === "reference"}
              maxLength={2000}
              dir="auto"
            />
          </label>
        </div>
        <details>
          <summary>
            {t(
              "Explicit serving and density conversions",
              "تحويلات الحصص والكثافة المعروفة",
            )}
          </summary>
          <p className="muted">
            {t(
              "Add only food-specific conversions you know. A milliliter is never assumed to be a gram.",
              "ضيف بس تحويل معروف للصنف ده. الملليلتر مش معناه جرام.",
            )}
          </p>
          <label className="field-label">
            {t("Grams per milliliter, if known", "جرام لكل ملليلتر لو معروف")}
            <input
              className="field"
              type="number"
              step="0.001"
              min="0.001"
              max="1000000000"
              value={density}
              onChange={(event) => setDensity(event.target.value)}
            />
          </label>
          {conversions.map((conversion, index) => (
            <div className="nutrition-conversion" key={index}>
              <label className="field-label">
                {t("Serving label", "اسم الحصة")}
                <input
                  className="field"
                  value={conversion.label}
                  required
                  maxLength={80}
                  onChange={(event) =>
                    setConversions(
                      conversions.map((item, position) =>
                        position === index
                          ? {
                              ...item,
                              label: event.target.value,
                              unit: `custom:${event.target.value}`,
                            }
                          : item,
                      ),
                    )
                  }
                />
              </label>
              <QuantityFields
                value={conversion.quantity}
                units={["g", "ml"]}
                onChange={(quantity) =>
                  setConversions(
                    conversions.map((item, position) =>
                      position === index
                        ? {
                            ...item,
                            quantity: {
                              value: quantity.value,
                              unit: quantity.unit as "g" | "ml",
                            },
                          }
                        : item,
                    ),
                  )
                }
              />
              <button
                className="button button-secondary"
                type="button"
                onClick={() =>
                  setConversions(
                    conversions.filter((_, position) => position !== index),
                  )
                }
              >
                {t("Remove conversion", "احذف التحويل")}
              </button>
            </div>
          ))}
          <button
            className="button button-secondary"
            type="button"
            disabled={conversions.length >= 50}
            onClick={() =>
              setConversions([
                ...conversions,
                {
                  unit: "custom:",
                  label: "",
                  quantity: { value: 1, unit: "g" },
                },
              ])
            }
          >
            {t("Add known serving", "ضيف حصة معروفة")}
          </button>
        </details>
        {error && (
          <p role="alert" className="nutrition-error">
            {error}
          </p>
        )}
        <div className="nutrition-actions">
          <button className="button button-primary" disabled={busy}>
            {busy ? t("Saving…", "بنحفظ…") : t("Save food", "احفظ الصنف")}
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
