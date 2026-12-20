import { profileUpdateCommandSchema } from "@/application/commands/profile-command";
import type { AppProfile, ProfileRecord } from "@/lib/app/types";
import { db, type SyncQueueRecord } from "@/lib/offline/db";

export interface ProfileUpdateCommit {
  record: ProfileRecord;
  changed: boolean;
  queuedCommand: boolean;
}

/** Atomically saves the optimistic profile and its immutable Phase 2A command. */
export async function persistProfileUpdate(
  ownerId: string,
  fallback: AppProfile,
  normalize: (previous: AppProfile) => AppProfile,
  hasLegacyChanges: (previous: AppProfile, next: AppProfile) => boolean,
): Promise<ProfileUpdateCommit> {
  return db.transaction("rw", db.profiles, db.sync_queue, async () => {
    const stored = await db.profiles.get(ownerId);
    const previous = stored?.profile?.user_id === ownerId ? stored.profile : fallback;
    const next = normalize(previous);
    const displayNameChanged = previous.display_name !== next.display_name;
    const otherChanges = hasLegacyChanges(previous, next);
    const changed = displayNameChanged || otherChanges;
    if (!changed && stored?.profile?.user_id === ownerId) return { record: stored, changed: false, queuedCommand: false };

    let command: ReturnType<typeof profileUpdateCommandSchema.parse> | undefined;
    if (displayNameChanged) {
      const commands = await db.sync_queue.orderBy("id").toArray();
      const previousCommands = commands.filter(item => item.kind === "profile_command" && item.owner_user_id === ownerId);
      let expectedRevision = stored && Object.hasOwn(stored, "canonical_revision")
        ? stored.canonical_revision ?? null
        : null;
      const unresolved = previousCommands.filter(item => item.status === "pending" || item.status === "in_flight"
        || item.status === "retry_wait" || item.status === "conflict" || item.status === "permanent_failure");
      const latest = unresolved.at(-1);
      if (latest) {
        const prior = profileUpdateCommandSchema.parse(latest.payload);
        expectedRevision = prior.expectedRevision === null ? 1 : prior.expectedRevision + 1;
        if (!Number.isSafeInteger(expectedRevision)) throw new Error("The profile revision cannot advance safely.");
      }
      command = profileUpdateCommandSchema.parse({
        schemaVersion: 1,
        commandId: crypto.randomUUID(),
        commandType: "profile.update-display-name",
        userId: ownerId,
        expectedRevision,
        createdAt: new Date().toISOString(),
        payload: { displayName: next.display_name },
      });
    }

    const record: ProfileRecord = {
      ...(stored?.profile?.user_id === ownerId ? stored : { id: ownerId, profile: previous, dirty: false }),
      id: ownerId,
      profile: next,
      dirty: Boolean(stored?.dirty || otherChanges),
      ...(displayNameChanged ? {
        canonical_display_name: true,
        canonical_revision: stored && Object.hasOwn(stored, "canonical_revision") ? stored.canonical_revision ?? null : null,
        legacy_display_name: stored?.legacy_display_name ?? previous.display_name,
      } : {}),
    };
    await db.profiles.put(record);
    if (command) {
      const item: SyncQueueRecord = {
        kind: "profile_command",
        table: "profiles",
        operation: "command",
        record_id: ownerId,
        owner_user_id: ownerId,
        payload: command,
        created_at: command.createdAt,
        attempts: 0,
        client_mutation_id: command.commandId,
        command_type: command.commandType,
        status: "pending",
      };
      await db.sync_queue.add(item);
    }
    return { record, changed, queuedCommand: Boolean(command) };
  });
}
