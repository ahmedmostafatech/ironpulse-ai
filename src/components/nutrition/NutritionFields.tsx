"use client";

import { useApp } from "@/components/app/AppProvider";
import {
  nutritionMetrics,
  type NutritionFacts,
  type NutritionQuantity,
  type NutritionUnit,
  type FoodSnapshot,
} from "@/domains/nutrition";

export const emptyFacts: NutritionFacts = {
  calories: null,
  proteinG: null,
  carbohydrateG: null,
  fatG: null,
  fiberG: null,
};
export const metricLabels = {
  calories: ["Energy · kcal", "السعرات · kcal"],
  proteinG: ["Protein · g", "البروتين · جم"],
  carbohydrateG: ["Carbohydrate · g", "الكربوهيدرات · جم"],
  fatG: ["Fat · g", "الدهون · جم"],
  fiberG: ["Fiber · g", "الألياف · جم"],
} as const;

export function FactInputs({
  value,
  onChange,
}: {
  value: NutritionFacts;
  onChange: (value: NutritionFacts) => void;
}) {
  const { t } = useApp();
  return (
    <div className="nutrition-fields">
      {nutritionMetrics.map((metric) => (
        <label className="field-label" key={metric}>
          {t(metricLabels[metric][0], metricLabels[metric][1])}
          <input
            className="field mono"
            type="number"
            inputMode="decimal"
            min="0"
            max="1000000000"
            step="0.001"
            value={value[metric] ?? ""}
            placeholder={t("Unknown", "غير معروف")}
            onChange={(event) =>
              onChange({
                ...value,
                [metric]:
                  event.target.value === "" ? null : Number(event.target.value),
              })
            }
          />
        </label>
      ))}
    </div>
  );
}

export function FactValues({ facts }: { facts: NutritionFacts }) {
  const { t } = useApp();
  return (
    <dl className="nutrition-facts">
      {nutritionMetrics.map((metric) => (
        <div key={metric}>
          <dt>{t(metricLabels[metric][0], metricLabels[metric][1])}</dt>
          <dd>
            <bdi>{facts[metric] ?? t("Unknown", "غير معروف")}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function QuantityFields({
  value,
  onChange,
  units,
}: {
  value: NutritionQuantity;
  onChange: (value: NutritionQuantity) => void;
  units?: NutritionUnit[];
}) {
  const { t } = useApp();
  const labels: Record<string, string> = {
    g: t("Gram", "جرام"),
    kg: t("Kilogram", "كيلوجرام"),
    ml: t("Milliliter", "ملليلتر"),
    l: t("Liter", "لتر"),
    piece: t("Piece", "قطعة"),
    serving: t("Serving", "حصة"),
  };
  const available = [
    ...new Set(units ?? ["g", "kg", "ml", "l", "piece", "serving", value.unit]),
  ];
  return (
    <div className="nutrition-quantity">
      <label className="field-label">
        {t("Quantity", "الكمية")}
        <input
          className="field mono"
          type="number"
          min="0.001"
          max="1000000000"
          step="0.001"
          required
          inputMode="decimal"
          value={value.value || ""}
          onChange={(event) =>
            onChange({ ...value, value: Number(event.target.value) })
          }
        />
      </label>
      <label className="field-label">
        {t("Unit", "الوحدة")}
        <select
          className="field"
          value={value.unit}
          onChange={(event) =>
            onChange({ ...value, unit: event.target.value as NutritionUnit })
          }
        >
          {available.map((unit) => (
            <option key={unit} value={unit}>
              {labels[unit] ?? unit.replace(/^custom:/, "")}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function snapshotUnits(snapshot: FoodSnapshot): NutritionUnit[] {
  const units: NutritionUnit[] = [
    snapshot.nutrition.basis.unit,
    ...snapshot.conversions.map((conversion) => conversion.unit),
  ];
  if (snapshot.servingCount !== null) units.push("serving");
  const bases = [
    snapshot.nutrition.basis.unit,
    ...snapshot.conversions.map((conversion) => conversion.quantity.unit),
  ];
  if (
    bases.some((unit) => unit === "g" || unit === "kg") ||
    snapshot.gramsPerMilliliter
  )
    units.push("g", "kg");
  if (
    bases.some((unit) => unit === "ml" || unit === "l") ||
    snapshot.gramsPerMilliliter
  )
    units.push("ml", "l");
  return [...new Set(units)];
}

export function formError(error: unknown, ar: boolean): string {
  const code = error instanceof Error ? error.message : "";
  if (/ambiguous_meal_time|nonexistent_meal_time/.test(code))
    return ar
      ? "الوقت ده بيتكرر أو مش موجود بسبب تغيير الساعة. اختار وقت واضح أو استخدم UTC."
      : "This clock time is ambiguous or missing during a daylight-saving change. Choose another time or use UTC.";
  if (/conflict|revision|stale/i.test(code))
    return ar
      ? "البيانات اتغيرت بعد ما فتحتها. التعديلات لسه ظاهرة هنا؛ افتح أحدث نسخة قبل الحفظ."
      : "This record changed while you were editing. Your draft is still here; reopen the latest version before saving.";
  return ar
    ? "راجع القيم والوحدات ومصدر البيانات. استخدم أرقام موجبة بحد أقصى ٣ منازل عشرية، وتأكد إن الحساب لسه مفتوح."
    : "Check values, units and source information. Use positive quantities with at most three decimal places, and check that you are still signed in.";
}
