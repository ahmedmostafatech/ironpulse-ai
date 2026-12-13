"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { CommandCenter } from "@/components/dashboard/CommandCenter";
import { WorkoutSession } from "@/components/workout/WorkoutSession";

function OfflineSpace() {
  const params = useSearchParams();
  const session = params.get("session");
  return session && /^[a-f0-9-]+__\d+$/.test(session) ? <WorkoutSession sessionId={session} /> : <CommandCenter />;
}

export default function OfflinePage() {
  return <Suspense><OfflineSpace /></Suspense>;
}
