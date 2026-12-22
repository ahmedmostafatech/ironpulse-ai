"use client";

import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { Utensils } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type DailyTrackerRecord } from "@/lib/offline/db";
import { summarizeDay, type MealDocument } from "@/domains/nutrition";

export function DashboardNutritionCard({
  day,
  tracker,
}: {
  day: string;
  tracker?: DailyTrackerRecord;
}) {
  const { userId } = useApp();
  return (
    <OwnedNutritionCard key={userId ?? "local"} day={day} tracker={tracker} />
  );
}

function OwnedNutritionCard({
  day,
  tracker,
}: {
  day: string;
  tracker?: DailyTrackerRecord;
}) {
  const { userId, ready, t } = useApp();
  const query = useLiveQuery(async () => {
    if (!ready || !userId) return null;
    try {
      const rows = await db.nutrition_records
        .where("owner_user_id")
        .equals(userId)
        .toArray();
      const meals = rows.flatMap((row) =>
        row.document.kind === "meal" ? [row.document as MealDocument] : [],
      );
      const goals = rows.find((row) => row.document.kind === "goals")?.document;
      return {
        ownerUserId: userId,
        day,
        error: false,
        summary: summarizeDay(meals, day, "Africa/Cairo", userId),
        goals: goals?.kind === "goals" ? goals.targets : null,
      };
    } catch {
      return {
        ownerUserId: userId,
        day,
        error: true,
        summary: null,
        goals: null,
      };
    }
  }, [userId, ready, day]);
  const data =
    ready && userId && query?.ownerUserId === userId && query.day === day
      ? query
      : undefined;
  return (
    <section className="panel nutrition-card" aria-labelledby="nutrition-title">
      <div className="dashboard-card-heading">
        <div>
          <p className="eyebrow">{t("YOUR FOOD LOG", "سجل أكلك")}</p>
          <h2 id="nutrition-title">{t("Daily nutrition", "أكل النهاردة")}</h2>
        </div>
        <Utensils size={22} />
      </div>
      <div className="nutrition-meters">
        {(["proteinG", "calories"] as const).map((metric) => {
          const value = data?.error ? undefined : data?.summary?.facts[metric];
          const target = data?.error ? undefined : data?.goals?.[metric];
          return (
            <div key={metric}>
              <div className="nutrition-meter-label">
                <span>
                  {metric === "proteinG"
                    ? t("Protein", "البروتين")
                    : t("Energy", "السعرات")}
                </span>
                <bdi className="mono" dir="ltr">
                  {value ?? "—"} / {target ?? "—"}{" "}
                  {metric === "proteinG" ? "g" : "kcal"}
                </bdi>
              </div>
              {value !== null &&
                value !== undefined &&
                target !== null &&
                target !== undefined &&
                target > 0 && (
                  <progress
                    value={Math.min(value, target)}
                    max={target}
                    aria-label={
                      metric === "proteinG"
                        ? t("Protein target progress", "هدف البروتين")
                        : t("Energy target progress", "هدف السعرات")
                    }
                  />
                )}
            </div>
          );
        })}
      </div>
      {data?.error ? (
        <p className="muted" role="status">
          {t(
            "Nutrition records could not be read. Your training remains available; reopen the food log to retry.",
            "معرفناش نقرأ سجل الأكل. تمرينك لسه متاح؛ افتح سجل الأكل عشان تجرب تاني.",
          )}
        </p>
      ) : !ready || (userId && !data) ? (
        <p className="muted" role="status">
          {t("Reading your food log…", "بنقرأ سجل أكلك…")}
        </p>
      ) : (
        <p className="muted">
          {data?.summary?.entryCount
            ? data.summary.complete
              ? t(
                  "From your logged foods · Cairo day",
                  "من الأصناف المسجلة · يوم القاهرة",
                )
              : t(
                  "Some logged foods have missing nutrition values.",
                  "في أصناف مسجلة بقيم غذائية ناقصة.",
                )
            : t(
                "Log your meals to see intake. Daily targets are optional and chosen by you.",
                "سجل وجباتك عشان تشوف أكلك. الأهداف اليومية اختيارية ومن اختيارك.",
              )}
        </p>
      )}
      <Link
        className="button button-primary"
        prefetch={false}
        href="/nutrition"
      >
        {t("Open food log", "افتح سجل الأكل")}
      </Link>
      {tracker && (
        <details className="nutrition-editor">
          <summary>
            {t("Previous manual totals", "الأرقام اليدوية السابقة")}
          </summary>
          <p className="muted">
            {tracker.calories} kcal · {tracker.protein_g} g{" "}
            {t(
              "protein. Kept separately from logged foods.",
              "بروتين. منفصلة عن سجل الأصناف.",
            )}
          </p>
        </details>
      )}
    </section>
  );
}
