import type { SupabaseClient } from "@supabase/supabase-js";
import type { MutationId, UserId } from "../../core/contracts";
import { userProfileSchema } from "../../domains/profile";
import { profileCommandResultSchema } from "./profile-command-repository";

/** Owner-filtered reads also remain subject to the caller's Supabase RLS. */
export async function readProfileCommandReceipt(client: SupabaseClient, owner: UserId, commandId: MutationId) {
  const { data, error } = await client.from("command_receipts").select("result")
    .eq("user_id", owner).eq("command_id", commandId).abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
  if (error) throw new Error("Receipt read failed.");
  if (!data) return null;
  const result = profileCommandResultSchema.parse(data.result);
  const receipt = result.ok ? result.value.receipt : result.receipt;
  if (!receipt || receipt.commandId !== commandId || receipt.userId !== owner) throw new Error("Invalid stored receipt.");
  return result;
}

export async function readCanonicalProfile(client: SupabaseClient, owner: UserId) {
  const { data, error } = await client.from("profiles").select("phase1_profile,phase1_revision")
    .eq("user_id", owner).abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
  if (error) throw new Error("Profile read failed.");
  if (!data) return null;
  if (data.phase1_profile === null && data.phase1_revision === null) return { profile: null, revision: null };
  const profile = userProfileSchema.parse(data.phase1_profile);
  if (profile.userId !== owner || profile.revision === null || profile.revision !== data.phase1_revision) {
    throw new Error("Invalid persisted canonical profile.");
  }
  return { profile, revision: profile.revision };
}
