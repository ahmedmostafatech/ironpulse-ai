"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CommandCenter } from "@/components/dashboard/CommandCenter";
import { WorkoutSession } from "@/components/workout/WorkoutSession";
import { NutritionSpace } from "@/components/nutrition/NutritionSpace";

function OfflineSpace() {
  // One anonymous cached document serves both destinations. Wait for the
  // browser URL so a workout never hydrates the dashboard or loads its photo.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const params = useSearchParams();
  if (!mounted) return null;
  const session = params.get("session");
  if (params.get("space") === "nutrition") return <NutritionSpace />;
  return session && /^[a-f0-9-]+__\d+$/.test(session) ? <WorkoutSession sessionId={session} /> : <CommandCenter />;
}

export default function OfflinePage() {
  return <Suspense><OfflineSpace /></Suspense>;
}
