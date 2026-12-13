"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";

const spaces = [
  { image: "upper-body", en: "Upper body", ar: "الجزء العلوي" },
  { image: "lower-body", en: "Lower body", ar: "الجزء السفلي" },
  { image: "push", en: "Push", ar: "الدفع" },
  { image: "pull", en: "Pull", ar: "السحب" },
  { image: "recovery", en: "Recovery", ar: "التعافي" },
];
export function TrainingSpaces() {
  const { t } = useApp();
  return <section className="training-spaces" aria-labelledby="training-spaces-title">
    <p className="eyebrow">{t("FIND YOUR FOCUS", "اختر تركيزك")}</p>
    <h2 id="training-spaces-title">{t("Train with intention.", "تدرّب بهدف.")}</h2>
    <div className="training-space-grid">{spaces.map((space, index) => <Link key={space.image} href="/exercises" className="training-space">
      <img src={`/images/editorial/${space.image}.jpg`} alt={t(`${space.en} training`, `تدريب ${space.ar}`)} width="600" height="800" loading="lazy" />
      <span className="mono">0{index + 1}</span><strong>{t(space.en, space.ar)}</strong><ArrowUpRight size={18} aria-hidden="true" />
    </Link>)}</div>
  </section>;
}
