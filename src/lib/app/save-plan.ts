import { db, type WorkoutPlanRecord } from "@/lib/offline/db";
import { getOfflineOwner } from "@/lib/offline/sync-engine";
import { createClient } from "@/lib/supabase/browser";
import { editablePlan, planContext, type EditablePlan, validateEditablePlan } from "./plan-editor";
import type { TrainingUserContext } from "@/domains/training";

export async function savePlan(record: WorkoutPlanRecord, edits: EditablePlan, context?: TrainingUserContext) {
  const owner = record.owner_user_id;
  if (!owner || getOfflineOwner() !== owner || !navigator.onLine) throw new Error("Account unavailable");
  const plan = editablePlan.parse(edits);
  const validation = validateEditablePlan(plan, context ?? planContext(record.plan));
  if (!validation.canSave) throw new Error("Training plan does not pass deterministic validation");
  const client = createClient();
  const exercises = plan.days.flatMap((day) => day.exercises);
  const swaps = exercises.filter((entry) => entry.exercise_id === entry.exercise_slug);
  if (swaps.length) {
    // Resolve bundled substitutions to server UUIDs where available. Gym mode also
    // accepts local-only slugs, for which workout_logs.exercise_id remains null.
    const slugs = [...new Set(swaps.map((entry) => entry.exercise_id))];
    const { data, error } = await client.from("exercises").select("id,slug").in("slug", slugs)
      .eq("is_active", true).abortSignal(AbortSignal.timeout(15_000));
    if (error || !data || getOfflineOwner() !== owner) throw new Error("Catalog unavailable");
    const ids = new Map(data.map((row) => [row.slug, row.id]));
    for (const swap of swaps) swap.exercise_id = ids.get(swap.exercise_id) ?? swap.exercise_id;
  }

  // A retried confirmation reuses the draft ID. Editing an existing plan must
  // never recreate an archived or deleted plan from an outdated local copy.
  const query = record.status === "draft"
    ? client.from("workout_plans").upsert({
      id: record.id, user_id: owner, title: record.title, goal: record.goal, status: "active", plan,
    }, { onConflict: "id" })
    : client.from("workout_plans").update({ plan })
      .eq("user_id", owner).eq("id", record.id).eq("status", "active");
  const { data, error } = await query.select("id,user_id,created_at,updated_at")
    .abortSignal(AbortSignal.timeout(15_000)).single();
  if (error || data?.user_id !== owner || data.id !== record.id || getOfflineOwner() !== owner) {
    throw new Error("Plan was not confirmed");
  }
  if (record.status === "draft") {
    const archived = await client.from("workout_plans").update({ status: "archived" })
      .eq("user_id", owner).eq("status", "active").lt("created_at", data.created_at)
      .abortSignal(AbortSignal.timeout(15_000));
    if (archived.error) throw new Error("Previous plan was not archived");
  }

  const saved: WorkoutPlanRecord = {
    ...record, plan, status: "active", created_at: data.created_at, updated_at: data.updated_at,
  };
  await db.transaction("rw", db.active_plan, db.workout_plans, async () => {
    if (getOfflineOwner() !== owner) throw new Error("Account changed");
    for (const table of [db.active_plan, db.workout_plans]) {
      if (record.status === "draft") {
        await table.where("owner_user_id").equals(owner)
          .filter((row) => row.status === "active" && row.created_at < saved.created_at)
          .modify({ status: "archived" });
      }
      await table.put(saved);
    }
  });
  if (getOfflineOwner() !== owner) throw new Error("Account changed");
}
