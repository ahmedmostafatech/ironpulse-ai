import catalog from "@/data/exercises-index.json";
import { createClient } from "@/lib/supabase/browser";
import { db } from "./db";
import { getOfflineOwner } from "./sync-engine";

const MEDIA_CACHE = "ironpulse-media-v10";

export function planPhotoPaths(plan: unknown): string[] {
  if (!plan || typeof plan !== "object" || !("days" in plan) || !Array.isArray(plan.days)
    || plan.days.length > 7) return [];
  const paths = new Set<string>();
  for (const day of plan.days) {
    if (!Array.isArray(day?.exercises) || day.exercises.length > 12) return [];
    for (const movement of day.exercises) {
      // Resolve local photos only. A plan can contain a UUID, a slug or an old name.
      const slug = movement?.exercise_slug || movement?.exercise_id;
      const row = catalog.find(item => item.slug === slug)
        ?? catalog.find(item => item.name_en === movement?.name_en);
      for (const path of row?.image_urls ?? []) {
        if (/^\/exercises\/[a-z0-9-]+\/[01]\.jpg$/.test(path)) paths.add(path);
      }
    }
  }
  return [...paths];
}

async function activePlan(owner: string) {
  if (!navigator.onLine) {
    const plans = await db.active_plan.where("owner_user_id").equals(owner)
      .filter(row => row.status === "active").sortBy("created_at");
    return plans.at(-1)?.plan;
  }
  // The local copy can still contain a plan retired on a different device.
  const { data, error } = await createClient().from("workout_plans").select("user_id,status,plan")
    .eq("user_id", owner).eq("status", "active").order("created_at", { ascending: false })
    .limit(1).abortSignal(AbortSignal.timeout(15_000));
  if (error) throw error;
  const latest = data?.[0];
  return latest?.user_id === owner && latest.status === "active" ? latest.plan : undefined;
}

export async function savePlanPhotos(owner: string) {
  if (getOfflineOwner() !== owner || !navigator.serviceWorker?.controller || !("caches" in window)) {
    throw new Error("Offline storage unavailable");
  }
  const paths = planPhotoPaths(await activePlan(owner));
  if (getOfflineOwner() !== owner) throw new Error("Account changed");
  if (!paths.length) return "empty";
  // A first visit to the library may have prepared only the public library.
  navigator.serviceWorker.controller.postMessage({ type: "CACHE_SHELL", path: "/offline" });
  const cache = await caches.open(MEDIA_CACHE);
  let cursor = 0;
  let saved = 0;
  async function download() {
    while (cursor < paths.length && getOfflineOwner() === owner) {
      const path = paths[cursor++];
      try {
        if (await cache.match(path)) { saved++; continue; }
        if (!navigator.onLine || getOfflineOwner() !== owner) continue;
        const response = await fetch(path, { credentials: "omit", signal: AbortSignal.timeout(25_000) });
        // The worker writes the response before returning it. Check storage
        // because HTTP success alone doesn't guarantee that quota was available.
        if (response.ok && await cache.match(path)) saved++;
      } catch { /* Keep saved images. The next click retries missing photos. */ }
    }
  }
  await Promise.all(Array.from({ length: 4 }, download));
  return saved === paths.length ? "ready" : "partial";
}
