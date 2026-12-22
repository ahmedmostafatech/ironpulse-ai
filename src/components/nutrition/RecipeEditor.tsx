"use client";

import { useState, type FormEvent } from "react";
import { useApp } from "@/components/app/AppProvider";
import {
  normalizeNutritionDocument,
  type RecipeDocument,
  type RecipeIngredient,
  type NutritionQuantity,
} from "@/domains/nutrition";
import { CatalogPicker, type CatalogDocument } from "./CatalogPicker";
import {
  emptyFacts,
  FactValues,
  QuantityFields,
  snapshotUnits,
  formError,
} from "./NutritionFields";

export function RecipeEditor({
  existing,
  catalog,
  onSave,
  onCancel,
}: {
  existing?: RecipeDocument;
  catalog: CatalogDocument[];
  onSave: (document: RecipeDocument) => Promise<void>;
  onCancel: () => void;
}) {
  const { t, language, userId } = useApp();
  const [name, setName] = useState(existing?.name.en ?? "");
  const [arabicName, setArabicName] = useState(existing?.name.ar ?? "");
  const [composition, setComposition] = useState<RecipeDocument["composition"]>(
    existing?.composition ?? "recipe",
  );
  const [yieldQuantity, setYield] = useState<NutritionQuantity>(
    existing?.yield ?? { value: 1, unit: "serving" },
  );
  const [servingCount, setServingCount] = useState(
    existing?.servingCount?.toString() ?? "",
  );
  const [ingredients, setIngredients] = useState<RecipeIngredient[]>(
    existing?.ingredients ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const servingMismatch =
    yieldQuantity.unit === "serving" &&
    servingCount !== "" &&
    Number(servingCount) !== yieldQuantity.value;
  function document(): RecipeDocument {
    const now = new Date().toISOString();
    return {
      schemaVersion: 1,
      id: existing?.id ?? crypto.randomUUID(),
      ownerUserId: userId!,
      kind: "recipe",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      name: { en: name, ar: arabicName || null },
      category: existing?.category ?? composition,
      description: existing?.description ?? null,
      composition,
      yield: yieldQuantity,
      servingCount: servingCount === "" ? null : Number(servingCount),
      ingredients,
      nutrition: { basis: yieldQuantity, facts: emptyFacts },
      conversions: existing?.conversions ?? [],
      gramsPerMilliliter: existing?.gramsPerMilliliter ?? null,
      source: { kind: "recipe", reference: null },
      quality: "derived",
      imageRef: existing?.imageRef ?? null,
    };
  }
  let preview: RecipeDocument | null = null;
  try {
    if (userId && name && ingredients.length)
      preview = normalizeNutritionDocument(document()) as RecipeDocument;
  } catch {
    /* Incomplete form remains editable. */
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!userId || busy || servingMismatch) return;
    setBusy(true);
    setError("");
    try {
      await onSave(normalizeNutritionDocument(document()) as RecipeDocument);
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
          ? t("Edit recipe", "عدل الوصفة")
          : t("Create recipe or composite meal", "اعمل وصفة أو وجبة مركبة")}
      </h2>
      <form onSubmit={save}>
        <div className="nutrition-fields">
          <label className="field-label">
            {t("Recipe name", "اسم الوصفة")}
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
            {t("Composition", "نوع التركيب")}
            <select
              className="field"
              value={composition}
              onChange={(event) =>
                setComposition(
                  event.target.value as RecipeDocument["composition"],
                )
              }
            >
              <option value="recipe">{t("Recipe", "وصفة")}</option>
              <option value="composite">
                {t("Composite meal", "وجبة مركبة")}
              </option>
            </select>
          </label>
        </div>
        <fieldset>
          <legend>{t("Total recipe yield", "إجمالي كمية الوصفة")}</legend>
          <QuantityFields
            value={yieldQuantity}
            onChange={setYield}
            units={["g", "kg", "ml", "l", "piece", "serving"]}
          />
          <label className="field-label">
            {t("Number of servings, if known", "عدد الحصص لو معروف")}
            <input
              className="field"
              type="number"
              min="0.001"
              max="1000000000"
              step="0.001"
              value={servingCount}
              onChange={(event) => setServingCount(event.target.value)}
              aria-describedby="recipe-serving-help"
            />
          </label>
          <p
            className={servingMismatch ? "nutrition-error" : "muted"}
            id="recipe-serving-help"
            role={servingMismatch ? "alert" : undefined}
          >
            {t(
              "If yield is measured in servings, its quantity and the serving count must match. For a weighed recipe, enter the whole weight as yield and its serving count separately.",
              "لو كمية الوصفة بالحصص، لازم الكمية وعدد الحصص يبقوا نفس الرقم. لو الوصفة موزونة، اكتب وزنها كله ككمية وعدد حصصها لوحده.",
            )}
          </p>
        </fieldset>
        <h3>{t("Ingredients", "المكونات")}</h3>
        {ingredients.length === 0 && (
          <p className="muted">
            {t(
              "Add at least one ingredient from your catalog.",
              "ضيف مكون واحد على الأقل من أصنافك.",
            )}
          </p>
        )}
        {ingredients.map((ingredient, index) => (
          <div className="nutrition-entry" key={ingredient.id}>
            <strong dir="auto">
              {language === "ar"
                ? (ingredient.snapshot.name.ar ?? ingredient.snapshot.name.en)
                : ingredient.snapshot.name.en}
            </strong>
            <QuantityFields
              value={ingredient.quantity}
              units={snapshotUnits(ingredient.snapshot)}
              onChange={(quantity) =>
                setIngredients(
                  ingredients.map((item, position) =>
                    position === index ? { ...item, quantity } : item,
                  ),
                )
              }
            />
            <button
              className="button button-secondary"
              type="button"
              onClick={() =>
                setIngredients(
                  ingredients.filter((item) => item.id !== ingredient.id),
                )
              }
            >
              {t("Remove ingredient", "احذف المكون")}
            </button>
          </div>
        ))}
        <CatalogPicker
          catalog={catalog.filter((item) => item.id !== existing?.id)}
          onAdd={(snapshot, quantity) =>
            setIngredients([
              ...ingredients,
              { id: crypto.randomUUID(), snapshot, quantity },
            ])
          }
        />
        {preview && (
          <div className="nutrition-selection">
            <h3>
              {t(
                "Derived nutrition for the full yield",
                "القيم المحسوبة لإجمالي الوصفة",
              )}
            </h3>
            <FactValues facts={preview.nutrition.facts} />
            {Object.values(preview.nutrition.facts).some(
              (value) => value === null,
            ) && (
              <p className="muted">
                {t(
                  "Incomplete ingredient information keeps the affected totals unknown.",
                  "أي معلومة ناقصة في المكونات بتخلي إجماليها غير معروف.",
                )}
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="nutrition-error">
            {error}
          </p>
        )}
        <div className="nutrition-actions">
          <button
            className="button button-primary"
            disabled={busy || !ingredients.length || servingMismatch}
          >
            {busy ? t("Saving…", "بنحفظ…") : t("Save recipe", "احفظ الوصفة")}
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
