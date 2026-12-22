"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, ArrowRight, BookOpen, Plus, Utensils } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type StoredNutritionRecord } from "@/lib/offline/db";
import { getOfflineOwner, getOfflineAuthGeneration } from "@/lib/offline/sync";
import {
  listNutritionRecords,
  persistNutritionDocument,
  refreshNutritionRecords,
  exportNutritionConflict,
  acceptRemoteNutritionConflict,
} from "@/application/nutrition/service";
import {
  dayInTimeZone,
  nutritionMetrics,
  summarizeDay,
  type FoodDocument,
  type RecipeDocument,
  type MealDocument,
  type NutritionDocument,
  type NutritionEntityType,
  type NutritionGoalsDocument,
} from "@/domains/nutrition";
import { FoodEditor } from "./FoodEditor";
import { RecipeEditor } from "./RecipeEditor";
import { MealEditor } from "./MealEditor";
import { GoalsEditor } from "./GoalsEditor";
import { FactValues, metricLabels } from "./NutritionFields";
import "./nutrition.css";

type Editor = { kind: NutritionEntityType; record?: StoredNutritionRecord };
const mealLabels: Record<string, readonly [string, string]> = {
  breakfast: ["Breakfast", "فطار"],
  lunch: ["Lunch", "غدا"],
  dinner: ["Dinner", "عشا"],
  snacks: ["Snacks", "سناك"],
};

export function NutritionSpace() {
  const { userId } = useApp();
  return <OwnedNutritionSpace key={userId ?? "signed-out"} />;
}

function OwnedNutritionSpace() {
  const { userId, ready, t, language } = useApp();
  const [zone, setZone] = useState("UTC");
  const [zoneInput, setZoneInput] = useState("UTC");
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [tab, setTab] = useState<"day" | "catalog">("day");
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [remoteError, setRemoteError] = useState(false);
  const [online, setOnline] = useState(true);
  const [confirmRemote, setConfirmRemote] = useState<string | null>(null);
  const [busyRecovery, setBusyRecovery] = useState(false);

  useEffect(() => {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setZone(detected);
    setZoneInput(detected);
    setDay(dayInTimeZone(new Date().toISOString(), detected));
  }, []);
  useEffect(() => {
    if (!ready || !userId) return;
    let disposed = false;
    let refreshing = false;
    const refresh = async () => {
      setOnline(navigator.onLine);
      if (
        disposed ||
        refreshing ||
        !navigator.onLine ||
        getOfflineOwner() !== userId
      )
        return;
      refreshing = true;
      try {
        await refreshNutritionRecords(userId);
        if (!disposed) setRemoteError(false);
      } catch {
        if (!disposed) setRemoteError(true);
      } finally {
        refreshing = false;
      }
    };
    const changed = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    window.addEventListener("ironpulse:sync-state", refresh);
    document.addEventListener("visibilitychange", changed);
    const periodic = window.setInterval(refresh, 60_000);
    return () => {
      disposed = true;
      window.clearInterval(periodic);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      window.removeEventListener("ironpulse:sync-state", refresh);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [ready, userId]);

  const local = useLiveQuery(async () => {
    if (!ready || !userId || getOfflineOwner() !== userId) return undefined;
    try {
      const [records, tracker, queue] = await Promise.all([
        listNutritionRecords(userId),
        db.daily_trackers.get(`${userId}:${day}`),
        db.sync_queue
          .where("owner_user_id")
          .equals(userId)
          .filter(
            (row) =>
              row.kind === "nutrition_command" &&
              !row.resolved_at &&
              row.status !== "synced" &&
              row.status !== "cancelled",
          )
          .toArray(),
      ]);
      return { owner: userId, day, records, tracker, queue, error: false };
    } catch {
      return {
        owner: userId,
        day,
        records: [],
        tracker: undefined,
        queue: [],
        error: true,
      };
    }
  }, [userId, ready, day]);
  const data =
    local?.owner === userId && local?.day === day ? local : undefined;
  const records = data?.records ?? [];
  const catalog = records.flatMap((record) =>
    record.document.kind === "food" || record.document.kind === "recipe"
      ? [record.document]
      : [],
  );
  const meals = records.flatMap((record) =>
    record.document.kind === "meal" ? [record.document] : [],
  );
  const goalsRecord = records.find((record) => record.entity_type === "goals");
  const goals =
    goalsRecord?.document.kind === "goals" ? goalsRecord.document : undefined;
  let summary = null;
  try {
    if (data && !data.error)
      summary = summarizeDay(meals, day, zone, userId ?? undefined);
  } catch {
    /* A corrupt local record never fabricates totals. */
  }
  const unresolved = data?.queue ?? [];
  const blocked = records.filter(
    (record) =>
      record.sync_state === "conflict" ||
      unresolved.some(
        (row) =>
          row.record_id === record.id && row.status === "permanent_failure",
      ),
  );
  const storageReady = Boolean(ready && userId && data && !data.error);

  async function save(document: NutritionDocument) {
    if (!userId) throw new Error("Account unavailable");
    await persistNutritionDocument(
      userId,
      document.kind,
      document,
      editor?.record?.revision ?? null,
    );
    setEditor(null);
    setNotice(
      t(
        "Saved on this device. Synchronization resumes when connected.",
        "اتحفظ على الجهاز. المزامنة بتكمل أول ما النت يرجع.",
      ),
    );
  }
  async function exportRecord(id: string) {
    if (!userId || busyRecovery) return;
    const generation = getOfflineAuthGeneration();
    setBusyRecovery(true);
    try {
      const content = await exportNutritionConflict(userId, id);
      if (
        getOfflineOwner() !== userId ||
        getOfflineAuthGeneration() !== generation
      )
        return;
      const url = URL.createObjectURL(
        new Blob([content], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `ironpulse-nutrition-${id}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(t("Recovery file downloaded.", "ملف الاسترجاع اتحمل."));
    } catch {
      setNotice(
        t(
          "The recovery file could not be prepared.",
          "معرفناش نجهز ملف الاسترجاع.",
        ),
      );
    } finally {
      setBusyRecovery(false);
    }
  }
  async function acceptRemote(id: string) {
    if (!userId || busyRecovery) return;
    setBusyRecovery(true);
    try {
      await acceptRemoteNutritionConflict(userId, id);
      setConfirmRemote(null);
      setNotice(
        t(
          "Using the server version. Your previous draft remains in the recovery export.",
          "بنستخدم نسخة الخادم. نسختك القديمة لسه موجودة في ملف الاسترجاع.",
        ),
      );
    } catch {
      setNotice(
        t(
          "The server version could not be restored. Your draft is still saved.",
          "معرفناش نسترجع نسخة الخادم. مسودتك لسه محفوظة.",
        ),
      );
    } finally {
      setBusyRecovery(false);
    }
  }
  function moveDay(offset: number) {
    const next = new Date(`${day}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + offset);
    setDay(next.toISOString().slice(0, 10));
  }

  if (!ready)
    return (
      <main className="app-page" id="main-content">
        <p role="status">
          {t("Opening your nutrition space…", "بنفتح سجل أكلك…")}
        </p>
      </main>
    );
  if (!userId)
    return (
      <main className="app-page" id="main-content">
        <h1>{t("Your nutrition space", "سجل أكلك")}</h1>
        <p>
          {t(
            "Sign in to keep your food records separate and available offline.",
            "سجل دخول عشان تحفظ أصنافك ووجباتك في حسابك وتستخدمها من غير نت.",
          )}
        </p>
        <Link
          className="button button-primary"
          href="/login?next=/nutrition"
          prefetch={false}
        >
          {t("Sign in", "سجل دخول")}
        </Link>
      </main>
    );

  return (
    <main id="main-content" className="app-page nutrition-space">
      <div className="nutrition-heading">
        <div>
          <p className="eyebrow">{t("FOOD & NUTRITION", "الأكل والتغذية")}</p>
          <h1 className="page-heading">
            {t("Your food, recorded.", "أكلك، في سجلك.")}
          </h1>
          <p className="muted">
            {t(
              "Known quantities. Clear sources. Your own targets.",
              "كميات معروفة. مصادر واضحة. وأهداف من اختيارك.",
            )}
          </p>
        </div>
        <Link
          className="button button-secondary"
          href="/dashboard"
          prefetch={false}
        >
          {t("Dashboard", "الرئيسية")}
        </Link>
      </div>
      <p role="status" className="nutrition-sync">
        {!online
          ? t(
              "Offline · changes stay on this device until connected",
              "من غير نت · التعديلات محفوظة على الجهاز لحد الاتصال",
            )
          : unresolved.length
            ? t(
                `${unresolved.length} changes awaiting synchronization`,
                `${unresolved.length} تعديلات مستنية المزامنة`,
              )
            : t(
                "Saved records available on this device",
                "سجلك المحفوظ متاح على الجهاز ده",
              )}
      </p>
      {remoteError && (
        <p className="nutrition-warning" role="status">
          {t(
            "Server refresh is unavailable. Local records and new offline entries remain available.",
            "تحديث الخادم مش متاح دلوقتي. سجلك المحلي وتسجيل الوجبات لسه شغالين.",
          )}
        </p>
      )}
      {data?.error && (
        <p role="alert" className="nutrition-error">
          {t(
            "Local storage could not be opened. Allow site storage and reopen this page.",
            "معرفناش نفتح البيانات المحلية. اسمح للموقع يحفظ البيانات وافتح الصفحة تاني.",
          )}
        </p>
      )}
      {!data && (
        <p role="status">{t("Reading saved records…", "بنقرأ سجلك…")}</p>
      )}
      <p role="status" aria-live="polite">
        {notice}
      </p>

      {blocked.map((record) => (
        <section className="panel nutrition-recovery" key={record.id}>
          <h2>
            {t("A saved change needs review", "في تعديل محفوظ محتاج مراجعة")}
          </h2>
          <p>
            {t(
              "Your version is preserved. Export it before choosing the server version; dependent changes are paused.",
              "نسختك محفوظة. حملها قبل ما تختار نسخة الخادم؛ التعديلات اللي بعدها متوقفة.",
            )}
          </p>
          <code>{record.id}</code>
          <div className="nutrition-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={busyRecovery}
              onClick={() => void exportRecord(record.id)}
            >
              {t("Download recovery copy", "حمل نسخة للاسترجاع")}
            </button>
            {record.conflict?.remote_state && (
              <button
                type="button"
                className="button button-secondary"
                disabled={busyRecovery}
                onClick={() => setConfirmRemote(record.id)}
              >
                {t("Review server choice", "راجع اختيار نسخة الخادم")}
              </button>
            )}
          </div>
          {confirmRemote === record.id && (
            <div>
              <p>
                {t(
                  "Use the server document and stop sending this draft and its dependent changes? The draft stays in recovery history.",
                  "تستخدم نسخة الخادم وتوقف إرسال المسودة والتعديلات اللي بعدها؟ المسودة هتفضل في سجل الاسترجاع.",
                )}
              </p>
              <button
                type="button"
                className="button button-primary"
                disabled={busyRecovery}
                onClick={() => void acceptRemote(record.id)}
              >
                {t("Confirm server version", "أكد نسخة الخادم")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setConfirmRemote(null)}
              >
                {t("Keep my draft", "خلي مسودتي")}
              </button>
            </div>
          )}
        </section>
      ))}

      {editor ? (
        <>
          {editor.kind === "food" && (
            <FoodEditor
              existing={editor.record?.document as FoodDocument | undefined}
              onSave={save}
              onCancel={() => setEditor(null)}
            />
          )}
          {editor.kind === "recipe" && (
            <RecipeEditor
              existing={editor.record?.document as RecipeDocument | undefined}
              catalog={catalog}
              onSave={save}
              onCancel={() => setEditor(null)}
            />
          )}
          {editor.kind === "meal" && (
            <MealEditor
              existing={editor.record?.document as MealDocument | undefined}
              day={day}
              timeZone={zone}
              catalog={catalog}
              onSave={save}
              onCancel={() => setEditor(null)}
            />
          )}
          {editor.kind === "goals" && (
            <GoalsEditor
              existing={
                editor.record?.document as NutritionGoalsDocument | undefined
              }
              onSave={save}
              onCancel={() => setEditor(null)}
            />
          )}
        </>
      ) : (
        <>
          <nav
            className="nutrition-actions"
            aria-label={t("Nutrition views", "صفحات التغذية")}
          >
            <button
              type="button"
              className={`button ${tab === "day" ? "button-primary" : "button-secondary"}`}
              aria-pressed={tab === "day"}
              onClick={() => setTab("day")}
            >
              <Utensils size={18} />
              {t("Daily log & history", "سجل اليوم والأيام اللي فاتت")}
            </button>
            <button
              type="button"
              className={`button ${tab === "catalog" ? "button-primary" : "button-secondary"}`}
              aria-pressed={tab === "catalog"}
              onClick={() => setTab("catalog")}
            >
              <BookOpen size={18} />
              {t("My foods & recipes", "أصنافي ووصفاتي")}
            </button>
          </nav>
          {tab === "day" ? (
            <>
              <section className="panel nutrition-toolbar">
                <div className="nutrition-actions">
                  <button
                    type="button"
                    className="button button-secondary"
                    aria-label={t("Previous day", "اليوم اللي فات")}
                    onClick={() => moveDay(-1)}
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <label className="field-label">
                    {t("Log date", "تاريخ السجل")}
                    <input
                      className="field"
                      type="date"
                      value={day}
                      required
                      onChange={(event) => {
                        if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value))
                          setDay(event.target.value);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="button button-secondary"
                    aria-label={t("Next day", "اليوم اللي بعده")}
                    onClick={() => moveDay(1)}
                  >
                    <ArrowRight size={18} />
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      setDay(dayInTimeZone(new Date().toISOString(), zone))
                    }
                  >
                    {t("Today", "النهاردة")}
                  </button>
                </div>
                <form
                  className="nutrition-actions"
                  onSubmit={(event) => {
                    event.preventDefault();
                    try {
                      dayInTimeZone(new Date().toISOString(), zoneInput);
                      setZone(zoneInput);
                      setNotice("");
                    } catch {
                      setNotice(
                        t(
                          "Enter a valid IANA timezone, such as Africa/Cairo.",
                          "اكتب توقيت IANA صحيح زي Africa/Cairo.",
                        ),
                      );
                    }
                  }}
                >
                  <label className="field-label">
                    {t("Summary timezone", "توقيت ملخص اليوم")}
                    <input
                      className="field"
                      dir="ltr"
                      value={zoneInput}
                      onChange={(event) => setZoneInput(event.target.value)}
                      required
                      maxLength={100}
                    />
                  </label>
                  <button className="button button-secondary">
                    {t("Apply timezone", "طبق التوقيت")}
                  </button>
                </form>
              </section>
              <section
                className="nutrition-summary"
                aria-label={t("Daily nutrition summary", "ملخص تغذية اليوم")}
              >
                {nutritionMetrics.map((metric) => (
                  <article className="panel" key={metric}>
                    <h2>
                      {t(metricLabels[metric][0], metricLabels[metric][1])}
                    </h2>
                    <p className="nutrition-value">
                      <bdi>
                        {summary?.facts[metric] ?? t("Unknown", "غير معروف")}
                      </bdi>
                    </p>
                    {summary && summary.missing[metric] > 0 && (
                      <p className="muted">
                        {t(
                          `Known subtotal: ${summary.knownSubtotal[metric]}; ${summary.missing[metric]} missing`,
                          `المجموع المعروف: ${summary.knownSubtotal[metric]}؛ ${summary.missing[metric]} ناقص`,
                        )}
                      </p>
                    )}
                    <p className="muted">
                      {t("Your target", "هدفك")}:{" "}
                      <bdi>
                        {goals?.targets[metric] ?? t("Not set", "مش محدد")}
                      </bdi>
                    </p>
                    {summary?.facts[metric] !== null &&
                      summary?.facts[metric] !== undefined &&
                      (goals?.targets[metric] ?? 0) > 0 && (
                        <progress
                          value={Math.min(
                            summary.facts[metric]!,
                            goals!.targets[metric]!,
                          )}
                          max={goals!.targets[metric]!}
                          aria-label={t(
                            metricLabels[metric][0],
                            metricLabels[metric][1],
                          )}
                        />
                      )}
                  </article>
                ))}
              </section>
              <div className="nutrition-actions">
                <button
                  type="button"
                  className="button button-primary"
                  disabled={!storageReady}
                  onClick={() => setEditor({ kind: "meal" })}
                >
                  <Plus size={18} />
                  {t("Log a meal", "سجل وجبة")}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={!storageReady}
                  onClick={() =>
                    setEditor({ kind: "goals", record: goalsRecord })
                  }
                >
                  {t("Set my targets", "حدد أهدافي")}
                </button>
              </div>
              {summary && (
                <p className="muted">
                  {t("Calendar day in", "اليوم حسب توقيت")} <bdi>{zone}</bdi> ·{" "}
                  {summary.entryCount} {t("logged entries", "أصناف مسجلة")} ·{" "}
                  {summary.complete
                    ? t("Known values complete", "القيم المعروفة مكتملة")
                    : t(
                        "Some nutrition values are missing",
                        "في قيم غذائية ناقصة",
                      )}
                </p>
              )}
              {data && !data.error && !summary && (
                <p className="nutrition-error" role="alert">
                  {t(
                    "The daily summary could not be calculated from saved records.",
                    "معرفناش نحسب ملخص اليوم من السجل المحفوظ.",
                  )}
                </p>
              )}
              {summary?.meals.length === 0 && (
                <section className="panel nutrition-empty">
                  <Utensils size={32} />
                  <h2>{t("A fresh page for your day", "صفحة جديدة ليومك")}</h2>
                  <p>
                    {t(
                      "No meals logged for this day. Create a food, then record the quantity you ate.",
                      "مفيش وجبات مسجلة لليوم ده. ضيف صنف وبعد كده سجل الكمية اللي أكلتها.",
                    )}
                  </p>
                </section>
              )}
              {summary?.meals.map((meal) => (
                <section className="panel nutrition-meal" key={meal.id}>
                  <div className="nutrition-heading">
                    <div>
                      <h2 dir="auto">
                        {mealLabels[meal.category]
                          ? t(...mealLabels[meal.category])
                          : meal.category}
                      </h2>
                      <time dateTime={meal.occurredAt}>
                        {new Intl.DateTimeFormat(
                          language === "ar" ? "ar-EG" : "en-GB",
                          {
                            timeZone: zone,
                            hour: "2-digit",
                            minute: "2-digit",
                          },
                        ).format(new Date(meal.occurredAt))}
                      </time>
                    </div>
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={
                        !storageReady ||
                        blocked.some((row) => row.id === meal.id)
                      }
                      onClick={() =>
                        setEditor({
                          kind: "meal",
                          record: records.find((row) => row.id === meal.id),
                        })
                      }
                    >
                      {t("Edit meal", "عدل الوجبة")}
                    </button>
                  </div>
                  {meal.notes && <p dir="auto">{meal.notes}</p>}
                  {meal.entries.map((entry) => (
                    <details className="nutrition-history-entry" key={entry.id}>
                      <summary>
                        <span dir="auto">
                          {language === "ar"
                            ? (entry.snapshot.name.ar ?? entry.snapshot.name.en)
                            : entry.snapshot.name.en}
                        </span>
                        <bdi>
                          {entry.quantity.value}{" "}
                          {entry.quantity.unit.replace(/^custom:/, "")}
                        </bdi>
                      </summary>
                      <FactValues facts={entry.nutrition} />
                      <p className="muted">
                        {t("Historical source", "المصدر وقت التسجيل")}:{" "}
                        {entry.snapshot.source.reference ??
                          t("User entered", "إدخال المستخدم")}{" "}
                        · {entry.snapshot.nutrition.basis.value}{" "}
                        {entry.snapshot.nutrition.basis.unit.replace(
                          /^custom:/,
                          "",
                        )}
                      </p>
                    </details>
                  ))}
                </section>
              ))}
              {data?.tracker && (
                <details className="panel nutrition-legacy">
                  <summary>
                    {t(
                      "Previous manual totals · Cairo calendar day",
                      "الأرقام اليدوية السابقة · يوم القاهرة",
                    )}
                  </summary>
                  <p>
                    {t(
                      "These legacy totals are kept for reference and are separate from the food log above.",
                      "الأرقام القديمة محفوظة للرجوع ليها، ومنفصلة عن سجل الأصناف فوق.",
                    )}
                  </p>
                  <p>
                    {data.tracker.calories} kcal · {data.tracker.protein_g} g{" "}
                    {t("protein", "بروتين")}
                  </p>
                </details>
              )}
            </>
          ) : (
            <section className="panel nutrition-catalog">
              <div className="nutrition-heading">
                <div>
                  <h2>{t("Your private food catalog", "أصنافك الخاصة")}</h2>
                  <p className="muted">
                    {t(
                      "No external food database is connected. Add label or reference values you know; local dish names never imply nutrition facts.",
                      "مفيش قاعدة أصناف خارجية متصلة. ضيف قيم معروفة من العبوة أو مرجع؛ اسم الأكلة لوحده مش بيحدد قيمها.",
                    )}
                  </p>
                </div>
              </div>
              <div className="nutrition-actions">
                <button
                  className="button button-primary"
                  disabled={!storageReady}
                  type="button"
                  onClick={() => setEditor({ kind: "food" })}
                >
                  {t("Create food", "ضيف صنف")}
                </button>
                <button
                  className="button button-secondary"
                  disabled={!storageReady}
                  type="button"
                  onClick={() => setEditor({ kind: "recipe" })}
                >
                  {t("Create recipe / composite", "ضيف وصفة / وجبة مركبة")}
                </button>
              </div>
              <label className="field-label">
                {t("Search foods and recipes", "دور في الأصناف والوصفات")}
                <input
                  className="field"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  dir="auto"
                />
              </label>
              {!catalog.length && (
                <p className="nutrition-empty">
                  {t(
                    "Your catalog is empty. Start with one food and its explicit measurement basis.",
                    "مكتبة أصنافك فاضية. ابدأ بصنف وحدد القيم لكل كمية قد إيه.",
                  )}
                </p>
              )}
              {catalog
                .filter((item) =>
                  `${item.name.en} ${item.name.ar ?? ""}`
                    .toLocaleLowerCase()
                    .includes(search.toLocaleLowerCase()),
                )
                .map((item) => (
                  <details className="nutrition-catalog-item" key={item.id}>
                    <summary>
                      <span dir="auto">
                        {language === "ar"
                          ? (item.name.ar ?? item.name.en)
                          : item.name.en}
                      </span>
                      <small>
                        {item.kind === "recipe"
                          ? t("Recipe", "وصفة")
                          : item.category}
                      </small>
                    </summary>
                    {item.description && <p dir="auto">{item.description}</p>}
                    <p>
                      {t("Values per", "القيم لكل")}{" "}
                      <bdi>
                        {item.nutrition.basis.value}{" "}
                        {item.nutrition.basis.unit.replace(/^custom:/, "")}
                      </bdi>
                    </p>
                    <FactValues facts={item.nutrition.facts} />
                    <p className="muted">
                      {t("Source", "المصدر")}:{" "}
                      {item.source.reference ??
                        (item.kind === "recipe"
                          ? t("Derived from ingredients", "محسوبة من المكونات")
                          : t("User entered", "إدخال المستخدم"))}
                    </p>
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={blocked.some((row) => row.id === item.id)}
                      onClick={() =>
                        setEditor({
                          kind: item.kind,
                          record: records.find((row) => row.id === item.id),
                        })
                      }
                    >
                      {t("Edit", "تعديل")}
                    </button>
                  </details>
                ))}
            </section>
          )}
          <details className="nutrition-archive">
            <summary>
              {t(
                "Export saved data and recovery history",
                "تصدير البيانات المحفوظة وسجل الاسترجاع",
              )}
            </summary>
            {records.map((record) => (
              <button
                type="button"
                className="button button-secondary"
                key={record.id}
                disabled={busyRecovery}
                onClick={() => void exportRecord(record.id)}
              >
                {record.document.kind === "food" ||
                record.document.kind === "recipe"
                  ? record.document.name.en
                  : record.document.kind === "meal"
                    ? `${record.document.category} · ${record.document.occurredAt.slice(0, 10)}`
                    : t("Nutrition goals", "أهداف التغذية")}
              </button>
            ))}
          </details>
        </>
      )}
    </main>
  );
}
