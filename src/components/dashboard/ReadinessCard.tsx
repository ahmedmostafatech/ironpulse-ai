"use client";

import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpRight, HeartPulse } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db } from "@/lib/offline/db";
import { getOfflineOwner } from "@/lib/offline/sync-engine";
import { cn } from "@/lib/utils";

function trailingDays(day: string): string[] {
  return Array.from({ length: 7 }, (_, index) => {
    const value = new Date(`${day}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() - (6 - index));
    return value.toISOString().slice(0, 10);
  });
}

export function ReadinessCard({ ownerId, day, ready }: { ownerId: string | null; day: string; ready: boolean }) {
  const { t, language } = useApp();
  const [score, setScore] = useState(70);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const checkins = useLiveQuery(async () => {
    if (!ready) return [];
    try { return await db.readiness.filter((record) => record.owner_user_id === ownerId && record.tracked_on >= trailingDays(day)[0] && record.tracked_on <= day).toArray(); }
    catch { return []; }
  }, [ready, ownerId, day], []);
  const ownedCheckins = checkins.filter((record) => record.owner_user_id === ownerId);
  const today = ownedCheckins.find((record) => record.tracked_on === day);
  const days = trailingDays(day);
  useEffect(() => { setScore(today?.score ?? 70); }, [today?.score, ownerId, day]);

  async function save() {
    if (!ready || getOfflineOwner() !== ownerId) return;
    setSaving(true);
    try {
      await db.readiness.put({ id: `${ownerId ?? "local"}:${day}`, owner_user_id: ownerId, tracked_on: day, score });
      setStatus(t("Your readiness check-in is saved on this device.", "حُفظ تقييم جاهزيتك على هذا الجهاز."));
    } catch { setStatus(t("The check-in could not be saved. Please try again.", "تعذّر حفظ التقييم. حاول مرة أخرى.")); }
    finally { setSaving(false); }
  }

  const values = days.map((date) => ownedCheckins.find((record) => record.tracked_on === date)?.score);
  const segments: string[] = [];
  let segment: string[] = [];
  values.forEach((value, index) => {
    if (value == null) { if (segment.length) segments.push(segment.join(" ")); segment = []; }
    else segment.push(`${18 + index * 44},${84 - value * 0.64}`);
  });
  if (segment.length) segments.push(segment.join(" "));
  const readinessLabel = today ? today.score >= 70 ? t("Feeling ready", "تشعر بالجاهزية") : today.score >= 40 ? t("Take it steady", "تدرّب بهدوء") : t("Make room for recovery", "امنح التعافي وقتاً") : t("How are you feeling?", "كيف تشعر اليوم؟");

  return (
    <section className="panel readiness-card" aria-labelledby="readiness-title">
      <div className="dashboard-card-heading"><p className="eyebrow">{t("LISTEN TO YOUR BODY", "استمع لجسمك")}</p><HeartPulse size={23} /></div>
      <div className="readiness-main"><div><h2 id="readiness-title">{readinessLabel}</h2><p className="muted">{t("Your own daily energy check-in.", "تقييمك الشخصي لطاقتك اليومية.")}</p></div><div className="readiness-number"><bdi className="mono" dir="ltr">{today?.score ?? "—"}</bdi><span>/ 100</span></div></div>
      <div className="readiness-bottom">
        <div className="sparkline-wrap">
          <svg viewBox="0 0 300 108" className="readiness-sparkline" role="img" aria-label={t("Seven-day readiness. Missing days are shown as gaps.", "جاهزية سبعة أيام. الأيام دون تقييم تظهر كفراغات.")}>
            {[20, 52, 84].map((y) => <line key={y} x1="12" x2="288" y1={y} y2={y} className="spark-guide" />)}
            {segments.map((points, index) => <polyline key={index} points={points} className="spark-line" />)}
            {values.map((value, index) => value != null && <circle key={days[index]} cx={18 + index * 44} cy={84 - value * 0.64} r="4" className="spark-dot" />)}
            {days.map((date, index) => <text key={date} x={18 + index * 44} y="104" textAnchor="middle" className="spark-day">{new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", { weekday: "narrow", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</text>)}
          </svg>
          <details className="readiness-history"><summary>{t("7-day check-in history", "سجل التقييم لسبعة أيام")}</summary><ul>{days.map((date, index) => <li key={date}><time dateTime={date}>{new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</time>{values[index] == null ? <span>{t("No check-in", "لا يوجد تقييم")}</span> : <bdi className="mono" dir="ltr">{values[index]} / 100</bdi>}</li>)}</ul></details>
        </div>
        <form className="readiness-checkin" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label htmlFor="readiness-score">{today ? t("Update today's energy", "حدّث طاقتك اليوم") : t("Rate your energy today", "قيّم طاقتك اليوم")}<output className="mono" htmlFor="readiness-score"><bdi dir="ltr">{score} / 100</bdi></output></label>
          <input id="readiness-score" type="range" min="0" max="100" step="5" value={score} onChange={(event) => setScore(Number(event.target.value))} disabled={!ready} />
          <div className="readiness-scale"><span>{t("Need rest", "أحتاج الراحة")}</span><span>{t("Energized", "مفعم بالطاقة")}</span></div>
          <button className={cn("button", today ? "button-secondary" : "button-primary")} type="submit" disabled={!ready || saving}>{saving ? t("Saving…", "جارٍ الحفظ…") : t("Save check-in", "احفظ التقييم")}<ArrowUpRight size={16} /></button>
        </form>
      </div>
      <p className="readiness-status" role="status">{status}</p>
    </section>
  );
}
