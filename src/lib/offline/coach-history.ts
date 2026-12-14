import { z } from "zod";
import { createClient } from "@/lib/supabase/browser";
import { db, type CoachMessageRecord } from "./db";

const citation = z.object({
  id: z.string().optional(), document_id: z.string().optional(),
  title: z.string().max(1_000), source: z.string().max(2_000).optional(), source_url: z.string().nullish(),
}).transform(({ id, document_id, ...fields }) => ({ id: document_id ?? id ?? "", ...fields }))
  .refine(item => Boolean(item.id));

export const coachAnswer = z.object({
  answer: z.string().trim().min(1).max(8_000),
  citations: z.array(citation).max(8),
  grounded: z.boolean(),
}).refine(answer => !answer.grounded || answer.citations.length > 0);

const storedMessage = z.object({
  id: z.string().uuid(), user_id: z.string().uuid(), role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(8_000), citations: z.array(citation).max(8),
  created_at: z.coerce.date().transform(date => date.toISOString()),
}).refine(message => message.role !== "user" || message.content.length <= 2_000);

export function recentHistory(messages: CoachMessageRecord[], owner: string) {
  return messages.filter(message => message.user_id === owner).slice(-10).map(({ role, content }) => ({
    role, content: content.slice(0, role === "user" ? 2_000 : 8_000),
  }));
}

export function coachHistory(owner: string) {
  return db.coach_messages.where("user_id").equals(owner).sortBy("created_at");
}

export function recordExchange(owner: string, question: string, response: z.infer<typeof coachAnswer>) {
  const now = Date.now();
  const common = { user_id: owner, sync_state: "pending" as const };
  const messages: CoachMessageRecord[] = [
    { ...common, id: crypto.randomUUID(), role: "user", content: question, citations: [], created_at: new Date(now - 1).toISOString() },
    { ...common, id: crypto.randomUUID(), role: "assistant", content: response.answer, citations: response.citations, created_at: new Date(now).toISOString() },
  ];
  return messages;
}

export async function clearCoachHistory(owner: string) {
  await db.transaction("rw", db.coach_messages, db.coach_resets, async () => {
    // Keep a cutoff while offline. A retry must not clear a newer conversation.
    const latest = await db.coach_messages.where("[user_id+created_at]").between([owner, ""], [owner, "\uffff"]).last();
    const through = new Date(Math.max(Date.now(), Date.parse(latest?.created_at ?? "") || 0)).toISOString();
    await db.coach_resets.put({ user_id: owner, through });
    await db.coach_messages.where("user_id").equals(owner).delete();
  });
}

const timeout = () => AbortSignal.timeout(15_000);

async function synchronize(owner: string, refresh: boolean) {
  const reset = await db.coach_resets.get(owner);
  const pending = await db.coach_messages.where("[user_id+sync_state]").equals([owner, "pending"]).toArray();
  if (!reset && !pending.length && !refresh) return;

  const client = createClient();
  async function checkOwner() {
    const { data, error } = await client.auth.getSession();
    if (error || data.session?.user.id !== owner) throw new Error("Coach account changed");
  }
  await checkOwner();
  if (reset) {
    const { error } = await client.from("coach_messages").delete()
      .eq("user_id", owner).lte("created_at", reset.through).abortSignal(timeout());
    if (error) throw error;
    await checkOwner();
    await db.coach_resets.where("user_id").equals(owner).and(row => row.through === reset.through).delete();
  }

  if (pending.length) {
    const rows = pending.map(({ sync_state: _, ...row }) => row);
    const { error } = await client.from("coach_messages")
      .upsert(rows, { onConflict: "id", ignoreDuplicates: true }).abortSignal(timeout());
    if (error) throw error;
    await db.coach_messages.bulkUpdate(rows.map(row => ({
      key: [owner, row.id], changes: { sync_state: "synced" },
    })));
  }
  if (!refresh) return;

  // Fetch all pages before replacing the mirror so a failed refresh loses nothing.
  const history: CoachMessageRecord[] = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await client.from("coach_messages")
      .select("id,user_id,role,content,citations,created_at").eq("user_id", owner)
      .order("created_at").order("id").range(start, start + pageSize - 1).abortSignal(timeout());
    if (error || !data) throw error ?? new Error("Chat history unavailable");
    for (const row of data) {
      const parsed = storedMessage.safeParse(row);
      if (parsed.success && parsed.data.user_id === owner) history.push({ ...parsed.data, sync_state: "synced" });
    }
    if (data.length < pageSize) break;
  }
  await checkOwner();
  await db.transaction("rw", db.coach_messages, db.coach_resets, async () => {
    if (await db.coach_resets.get(owner)) return;
    await db.coach_messages.where("[user_id+sync_state]").equals([owner, "synced"]).delete();
    await db.coach_messages.bulkPut(history);
  });
}

// Serialize uploads, clears and refreshes across tabs, with a same-tab fallback.
let inFlight: Promise<void> = Promise.resolve();
export async function syncCoachHistory(owner: string, refresh = false): Promise<void> {
  if (!navigator.onLine) return;
  const task = () => synchronize(owner, refresh);
  if (navigator.locks) {
    await navigator.locks.request("ironpulse-coach-" + owner, task);
    return;
  }
  inFlight = inFlight.catch(() => {}).then(task);
  return inFlight;
}
