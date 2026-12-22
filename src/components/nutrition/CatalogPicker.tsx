"use client";

import { useState } from "react";
import { useApp } from "@/components/app/AppProvider";
import {
  calculateNutrition,
  createFoodSnapshot,
  createRecipeSnapshot,
  type FoodDocument,
  type RecipeDocument,
  type FoodSnapshot,
  type NutritionQuantity,
} from "@/domains/nutrition";
import {
  FactValues,
  QuantityFields,
  snapshotUnits,
  formError,
} from "./NutritionFields";

export type CatalogDocument = FoodDocument | RecipeDocument;
export function CatalogPicker({
  catalog,
  onAdd,
}: {
  catalog: CatalogDocument[];
  onAdd: (snapshot: FoodSnapshot, quantity: NutritionQuantity) => void;
}) {
  const { t, language } = useApp();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<FoodSnapshot | null>(null);
  const [quantity, setQuantity] = useState<NutritionQuantity>({
    value: 1,
    unit: "serving",
  });
  const [error, setError] = useState("");
  const matchName = (text: string) =>
    text
      .normalize("NFKD")
      .replace(/[\u064B-\u065F\u0670]/g, "")
      .toLocaleLowerCase();
  const matches = catalog.filter((item) =>
    matchName(
      `${item.name.en} ${item.name.ar ?? ""} ${item.category}`,
    ).includes(matchName(search)),
  );
  let calculation = null;
  try {
    if (selected) calculation = calculateNutrition(selected, quantity);
  } catch {
    /* Incompatible units keep Add disabled. */
  }
  return (
    <div className="nutrition-picker">
      <label className="field-label">
        {t("Search your foods and recipes", "دور في أصنافك ووصفاتك")}
        <input
          className="field"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          dir="auto"
        />
      </label>
      {!catalog.length && (
        <p className="muted">
          {t(
            "Create a food with known nutrition first, then return here.",
            "ضيف صنف بقيمه المعروفة الأول، وبعد كده ارجع هنا.",
          )}
        </p>
      )}
      {catalog.length > 0 && !matches.length && (
        <p className="muted">
          {t("No matching foods.", "مفيش أصناف بالاسم ده.")}
        </p>
      )}
      <div className="nutrition-search-results">
        {matches.slice(0, 30).map((item) => (
          <button
            className="button button-secondary"
            type="button"
            key={item.id}
            aria-pressed={selected?.sourceId === item.id}
            onClick={() => {
              try {
                const snapshot =
                  item.kind === "food"
                    ? createFoodSnapshot(item)
                    : createRecipeSnapshot(item);
                setSelected(snapshot);
                setQuantity({ ...snapshot.nutrition.basis });
                setError("");
              } catch (failure) {
                setError(formError(failure, language === "ar"));
              }
            }}
          >
            <span dir="auto">
              {language === "ar"
                ? (item.name.ar ?? item.name.en)
                : item.name.en}
            </span>
            <small>
              {item.nutrition.basis.value}{" "}
              {item.nutrition.basis.unit.replace(/^custom:/, "")}
            </small>
          </button>
        ))}
      </div>
      {matches.length > 30 && (
        <p className="muted">
          {t(
            "Refine the search to see more matches.",
            "حدد البحث أكتر عشان توصل للصنف.",
          )}
        </p>
      )}
      {selected && (
        <div className="nutrition-selection">
          <h3 dir="auto">
            {language === "ar"
              ? (selected.name.ar ?? selected.name.en)
              : selected.name.en}
          </h3>
          <QuantityFields
            value={quantity}
            onChange={setQuantity}
            units={snapshotUnits(selected)}
          />
          <p className="muted">
            {t("Source", "المصدر")}:{" "}
            {selected.source.reference ?? t("User entered", "إدخال المستخدم")} ·{" "}
            {t("Basis", "الأساس")}: {selected.nutrition.basis.value}{" "}
            {selected.nutrition.basis.unit.replace(/^custom:/, "")}
          </p>
          {calculation ? (
            <FactValues facts={calculation} />
          ) : (
            <p className="nutrition-error">
              {t(
                "This quantity cannot be converted with the known food information.",
                "الكمية دي ملهاش تحويل معروف للصنف ده.",
              )}
            </p>
          )}
          <button
            type="button"
            className="button button-primary"
            disabled={!calculation}
            onClick={() => {
              if (calculation) {
                onAdd(structuredClone(selected), { ...quantity });
                setSelected(null);
              }
            }}
          >
            {t("Add selection", "ضيف الاختيار")}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="nutrition-error">
          {error}
        </p>
      )}
    </div>
  );
}
