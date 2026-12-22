"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/browser";
import { db, type WorkoutPlanRecord } from "@/lib/offline/db";
import { scheduleSyncAttempt, setOfflineOwner } from "@/lib/offline/sync";
import { persistProfileUpdate } from "@/lib/offline/profile-outbox";
import { defaultProfile, type AppProfile, type Language } from "@/lib/app/types";
import { revisionSchema } from "@/core/contracts";
import { userProfileSchema } from "@/domains/profile";
import { applyDisplayPreferences, displayDefaults, isLanguage, publicPreferences, savePublicPreferences, type DisplayPreferences } from "@/lib/app/display-preferences";
import { AppShell } from "./AppShell";
import { PwaRegister } from "@/components/pwa-register";

type ProfileSyncState = "idle" | "pending" | "syncing" | "offline" | "error";
interface AppContextValue {
  userId: string | null;
  ready: boolean;
  profileReady: boolean;
  profile: AppProfile | null;
  language: Language;
  senior: boolean;
  theme: "light" | "dark";
  profileSyncState: ProfileSyncState;
  t: (en: string, ar: string) => string;
  updateProfile: (patch: Partial<AppProfile>) => Promise<void>;
}
const AppContext = createContext<AppContextValue | null>(null);
export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error("AppProvider is required.");
  return context;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const boundedNumber = (value: unknown, min: number, max: number, integer = false): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
const isTheme = (value: unknown): value is AppProfile["theme"] => value === "light" || value === "dark";
const isRole = (value: unknown): value is AppProfile["family_role"] => value === "adult" || value === "senior" || value === "youth";
const isGoal = (value: unknown): value is AppProfile["goal"] => ["muscle_gain", "fat_loss", "strength", "general_fitness"].includes(String(value));
const isInjuries = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 20
  && value.every((entry) => typeof entry === "string" && entry.trim().length > 0 && entry.length <= 500);

/** Only known, bounded fields enter React state, even from an old or malformed cache. */
function cleanProfile(value: unknown, fallback: AppProfile, id: string): AppProfile {
  const data = isObject(value) ? value : {};
  const age = boundedNumber(data.age, 8, 110, true) ? data.age : fallback.age;
  let role = isRole(data.family_role) ? data.family_role : fallback.family_role;
  if (age < 18) role = "youth";
  else if (role === "youth") role = "adult";
  const goal = isGoal(data.goal) ? data.goal : fallback.goal;
  const days = boundedNumber(data.days_per_week, 1, 6, true) ? data.days_per_week : fallback.days_per_week;
  return {
    user_id: id,
    display_name: typeof data.display_name === "string" && data.display_name.trim() ? data.display_name.trim().slice(0, 200) : fallback.display_name,
    family_role: role, age,
    height_cm: boundedNumber(data.height_cm, 80, 250) ? data.height_cm : fallback.height_cm,
    weight_kg: boundedNumber(data.weight_kg, 20, 350) ? data.weight_kg : fallback.weight_kg,
    goal: role === "youth" && goal === "fat_loss" ? "general_fitness" : goal,
    days_per_week: role === "youth" ? Math.min(3, days) : days,
    injuries: isInjuries(data.injuries) ? [...new Set(data.injuries.map((tag) => tag.trim()))] : [...fallback.injuries],
    medical_notes: typeof data.medical_notes === "string" ? data.medical_notes.slice(0, 2_000) : fallback.medical_notes,
    senior_mode: typeof data.senior_mode === "boolean" ? data.senior_mode : fallback.senior_mode,
    theme: "dark",
    language: isLanguage(data.language) ? data.language : fallback.language,
    onboarding_completed: typeof data.onboarding_completed === "boolean" ? data.onboarding_completed : fallback.onboarding_completed,
  };
}

function displayOf(value: AppProfile): DisplayPreferences {
  return { language: value.language, theme: value.theme, senior_mode: value.senior_mode };
}

async function readCanonicalDisplayName(ownerId: string): Promise<{ revision: number | null; displayName: string | null } | null> {
  try {
    const response = await fetch("/api/commands/profile", {
      credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const value: unknown = await response.json();
    if (!isObject(value) || value.ok !== true || !isObject(value.value)) return null;
    const rawProfile = value.value.profile;
    const rawRevision = value.value.revision;
    const revision = rawRevision === null ? null : revisionSchema.safeParse(rawRevision).data;
    if (rawRevision !== null && revision === undefined) return null;
    if (rawProfile === null) return revision === null ? { revision: null, displayName: null } : null;
    const parsed = userProfileSchema.safeParse(rawProfile);
    if (!parsed.success || parsed.data.userId !== ownerId || parsed.data.revision !== revision) return null;
    const field = parsed.data.personal.displayName;
    return { revision, displayName: field.status === "known" ? field.value : null };
  } catch { return null; }
}

function assertPatch(patch: Partial<AppProfile>, id: string | null) {
  const rules: Record<keyof AppProfile, (value: unknown) => boolean> = {
    user_id: (value) => value === (id ?? ""),
    display_name: (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 200,
    family_role: isRole, age: (value) => boundedNumber(value, 8, 110, true),
    height_cm: (value) => boundedNumber(value, 80, 250), weight_kg: (value) => boundedNumber(value, 20, 350),
    goal: isGoal, days_per_week: (value) => boundedNumber(value, 1, 6, true), injuries: isInjuries,
    medical_notes: (value) => typeof value === "string" && value.length <= 2_000,
    senior_mode: (value) => typeof value === "boolean", theme: isTheme, language: isLanguage,
    onboarding_completed: (value) => typeof value === "boolean",
  };
  for (const [key, value] of Object.entries(patch)) {
    const validate = rules[key as keyof AppProfile];
    if (!validate || !validate(value)) throw new Error("A profile field is invalid. Please review your details.");
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [profile, setProfile] = useState<AppProfile | null>(null);
  const [display, setDisplay] = useState<DisplayPreferences>(displayDefaults);
  const [displayReady, setDisplayReady] = useState(false);
  const [profileSyncState, setProfileSyncState] = useState<ProfileSyncState>("idle");
  const owner = useRef<string | null>(null);
  const currentProfile = useRef<AppProfile | null>(null);
  const currentDisplay = useRef<DisplayPreferences>(displayDefaults);
  const generation = useRef(0);
  const editVersion = useRef(0);
  const syncTask = useRef<Promise<void> | null>(null);
  const syncRequested = useRef(false);
  const mounted = useRef(true);

  const publishDisplay = useCallback((value: DisplayPreferences, persist = true) => {
    currentDisplay.current = value;
    applyDisplayPreferences(value);
    if (mounted.current) setDisplay(value);
    if (persist) savePublicPreferences(value);
  }, []);

  const publishProfile = useCallback((value: AppProfile) => {
    currentProfile.current = value;
    if (mounted.current) setProfile(value);
    publishDisplay(displayOf(value));
  }, [publishDisplay]);

  const syncProfile = useCallback((): Promise<void> => {
    syncRequested.current = true;
    if (syncTask.current) return syncTask.current;
    syncTask.current = (async () => {
      // A second edit while a request is in flight asks the loop to send the latest snapshot.
      for (let pass = 0; pass < 4 && syncRequested.current; pass += 1) {
        syncRequested.current = false;
        const id = owner.current;
        const version = generation.current;
        if (!id || !mounted.current) return;
        const active = () => mounted.current && owner.current === id && generation.current === version;
        try {
          const local = await db.profiles.get(id);
          if (!active()) continue;
          if (!local?.dirty) { setProfileSyncState("idle"); continue; }
          if (local.profile?.user_id !== id) { setProfileSyncState("error"); continue; }
          if (!navigator.onLine) { setProfileSyncState("offline"); continue; }
          setProfileSyncState("syncing");
          const client = createClient();
          const { data, error: sessionError } = await client.auth.getSession();
          if (!active()) continue;
          if (sessionError || data.session?.user.id !== id) { setProfileSyncState("pending"); continue; }
          const snapshot = cleanProfile(local.profile, { ...defaultProfile, user_id: id }, id);
          const legacyName = local.canonical_display_name
            ? local.legacy_display_name ?? snapshot.display_name
            : snapshot.display_name;
          const { error } = await client.from("profiles").upsert({
            user_id: id, display_name: legacyName,
            preferred_language: snapshot.language, high_contrast: snapshot.senior_mode,
            preferences: { ...snapshot, display_name: legacyName },
          }, { onConflict: "user_id" }).abortSignal(AbortSignal.timeout(15_000));
          if (!active()) continue;
          if (error) { setProfileSyncState("error"); continue; }
          const clean = await db.transaction("rw", db.profiles, async () => {
            const latest = await db.profiles.get(id);
            if (!active()) return false;
            // Acknowledge only the exact snapshot sent; a newer edit must remain dirty.
            if (JSON.stringify(latest?.profile) !== JSON.stringify(local.profile)) return false;
            await db.profiles.update(id, { dirty: false });
            return true;
          });
          if (!active()) continue;
          setProfileSyncState(clean ? "idle" : "pending");
          if (!clean) syncRequested.current = true;
        } catch {
          // Network/configuration errors leave the dirty row intact for automatic retries.
          if (active()) setProfileSyncState(navigator.onLine ? "error" : "offline");
        }
      }
    })().finally(() => { syncTask.current = null; });
    return syncTask.current;
  }, []);

  useEffect(() => {
    mounted.current = true;
    publishDisplay(publicPreferences());
    setDisplayReady(true);
    let disposed = false;
    let identity: string | null | undefined;
    async function hydrate(user: User, version: number) {
      const id = user.id;
      const initialEdit = editVersion.current;
      const active = () => !disposed && version === generation.current && owner.current === id;
      if (!active()) return;
      const name: unknown = user.user_metadata?.full_name ?? user.user_metadata?.name;
      // Device/public appearance must never seed a different owner's profile.
      const fallback: AppProfile = { ...defaultProfile, user_id: id,
        display_name: typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : "Athlete" };
      let baseline: string | undefined;
      let base = fallback;
      try {
        const local = await db.transaction("rw", db.profiles, async () => {
          if (!active()) return null;
          const existing = await db.profiles.get(id);
          if (existing?.profile?.user_id === id) return existing;
          const fresh = { id, profile: fallback, dirty: false };
          await db.profiles.put(fresh);
          return fresh;
        });
        if (!active()) return;
        if (local) {
          baseline = JSON.stringify(local.profile);
          base = cleanProfile(local.profile, fallback, id);
          setProfileSyncState(local.dirty ? (navigator.onLine ? "pending" : "offline") : "idle");
        }
      } catch { /* IndexedDB failures are surfaced by save actions; authentication still works. */ }
      if (!active()) return;
      if (editVersion.current === initialEdit) publishProfile(base);
      setReady(true);
      if (!navigator.onLine) { setProfileReady(true); return; }
      try {
        const client = createClient();
        const [remote, plans, trackers, logs, canonical] = await Promise.all([
          client.from("profiles").select("user_id,preferences,display_name,preferred_language,high_contrast").eq("user_id", id).abortSignal(AbortSignal.timeout(15_000)).maybeSingle(),
          client.from("workout_plans").select("*").eq("user_id", id).eq("status", "active").order("created_at", { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(15_000)),
          client.from("daily_trackers").select("*").eq("user_id", id).order("tracked_on", { ascending: false }).limit(7).abortSignal(AbortSignal.timeout(15_000)),
          client.from("workout_logs").select("*").eq("user_id", id).order("performed_at", { ascending: false }).limit(500).abortSignal(AbortSignal.timeout(15_000)),
          readCanonicalDisplayName(id),
        ]);
        if (!active()) return;
        const hasLegacyProfile = !remote.error && remote.data?.user_id === id;
        let value = base;
        let legacyDisplayName = base.display_name;
        if (hasLegacyProfile) {
          const row = remote.data!;
          const preferences = isObject(row.preferences) ? row.preferences : {};
          value = cleanProfile({
            ...preferences,
            language: isLanguage(preferences.language) ? preferences.language : row.preferred_language,
            display_name: typeof row.display_name === "string" ? row.display_name : base.display_name,
            senior_mode: typeof row.high_contrast === "boolean" ? row.high_contrast : preferences.senior_mode,
          }, base, id);
          legacyDisplayName = typeof row.display_name === "string" ? row.display_name
            : typeof preferences.display_name === "string" ? preferences.display_name : base.display_name;
        }
        if (canonical?.displayName) value = { ...value, display_name: canonical.displayName };
        if (hasLegacyProfile || canonical !== null) {
          const applied = await db.transaction("rw", db.profiles, db.sync_queue, async () => {
            const latest = await db.profiles.get(id);
            const queuedCommands = await db.sync_queue.where("owner_user_id").equals(id)
              .filter(item => item.kind === "profile_command" && (item.status === "pending" || item.status === "in_flight"
                || item.status === "retry_wait" || item.status === "conflict" || item.status === "permanent_failure"))
              .toArray();
            // The comparison and write share a transaction, so hydration cannot replace
            // an edit committed while any network request was in flight.
            if (!active() || editVersion.current !== initialEdit || !latest?.profile || latest.dirty
              || JSON.stringify(latest?.profile) !== baseline) return false;
            const preserveLocalName = queuedCommands.length > 0 || (latest.canonical_display_name && canonical === null);
            const hydrated = preserveLocalName ? { ...value, display_name: latest.profile.display_name } : value;
            await db.profiles.put({
              ...latest,
              id,
              profile: hydrated,
              dirty: false,
              ...(canonical !== null ? { canonical_revision: canonical.revision } : {}),
              ...(canonical?.displayName || latest.canonical_display_name || queuedCommands.length ? {
                canonical_display_name: true,
                legacy_display_name: latest.legacy_display_name ?? legacyDisplayName,
              } : {}),
            });
            return true;
          });
          if (!active()) return;
          if (applied && editVersion.current === initialEdit) {
            const local = await db.profiles.get(id);
            if (active() && editVersion.current === initialEdit && local?.profile?.user_id === id) publishProfile(local.profile);
          }
        }
        await db.transaction("rw", db.active_plan, db.workout_plans, db.daily_trackers, db.workout_logs, async () => {
          if (!active()) return;
          for (const row of plans.data ?? []) {
            if (!active()) return;
            if (row.user_id !== id || typeof row.id !== "string" || !isObject(row.plan)) continue;
            const existing = await db.active_plan.get(row.id);
            if (!active()) return;
            if (existing && existing.owner_user_id !== id) continue;
            const plan: WorkoutPlanRecord = { ...row, owner_user_id: id };
            await db.active_plan.put(plan);
            await db.workout_plans.put(plan);
          }
          for (const row of trackers.data ?? []) {
            if (!active()) return;
            if (row.user_id !== id || typeof row.tracked_on !== "string") continue;
            const key = `${id}:${row.tracked_on}`;
            const existing = await db.daily_trackers.get(key);
            if (!active()) return;
            if (!existing || existing.sync_state === "synced") await db.daily_trackers.put({
              ...row, id: key, owner_user_id: id, sync_state: "synced", creatine_taken: row.creatine_g > 0,
            });
          }
          for (const row of logs.data ?? []) {
            if (!active()) return;
            if (row.user_id !== id || typeof row.id !== "string") continue;
            const existing = await db.workout_logs.get(row.id);
            if (!active()) return;
            if (!existing) await db.workout_logs.put({ ...row, owner_user_id: id, sync_state: "synced" });
          }
        });
      } catch { /* Cached state remains available during a network failure. */ }
      finally {
        if (active()) {
          setProfileReady(true);
          void syncProfile();
        }
      }
    }
    let unsubscribe: (() => void) | undefined;
    try {
      const client = createClient();
      // INITIAL_SESSION also covers signed-out users. Avoid a competing getSession
      // on mount and ignore same-user notifications from tab focus/token refresh.
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        const nextOwner = session?.user.id ?? null;
        if (disposed || identity === nextOwner) return;
        identity = nextOwner;
        const version = ++generation.current;
        owner.current = nextOwner;
        currentProfile.current = null;
        setOfflineOwner(nextOwner);
        setUserId(nextOwner);
        setProfile(null);
        setProfileSyncState("idle");
        setReady(!session);
        setProfileReady(!session);
        if (!session) { publishDisplay(publicPreferences()); return; }
        // Clear the previous account's locale before any asynchronous hydration.
        publishDisplay(displayDefaults, false);
        // Run outside the Supabase session lock.
        window.setTimeout(() => void hydrate(session.user, version), 0);
      });
      unsubscribe = () => data.subscription.unsubscribe();
    } catch { setReady(true); setProfileReady(true); }
    const refreshCommandState = async () => {
      const id = owner.current;
      if (!id) return;
      const records = await db.sync_queue.where("owner_user_id").equals(id)
        .filter(item => item.kind === "profile_command").toArray();
      if (disposed || owner.current !== id) return;
      if (records.some(item => item.status === "conflict" || item.status === "permanent_failure")) {
        setProfileSyncState("error");
      } else if (records.some(item => item.status === "pending" || item.status === "in_flight" || item.status === "retry_wait")) {
        setProfileSyncState(navigator.onLine ? "pending" : "offline");
      } else if (!records.length || records.some(item => item.status === "synced")) {
        const stored = await db.profiles.get(id);
        if (!disposed && owner.current === id && !stored?.dirty) setProfileSyncState("idle");
      }
    };
    const reconnect = () => { void syncProfile(); void refreshCommandState(); };
    const offline = () => { if (owner.current) setProfileSyncState("offline"); };
    const syncChanged = () => { void refreshCommandState(); };
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", reconnect);
    window.addEventListener("ironpulse:sync-state", syncChanged);
    const retry = window.setInterval(reconnect, 30_000);
    return () => {
      disposed = true; mounted.current = false; generation.current++;
      unsubscribe?.(); window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", offline); window.removeEventListener("focus", reconnect);
      window.removeEventListener("ironpulse:sync-state", syncChanged); window.clearInterval(retry);
    };
  }, [publishDisplay, publishProfile, syncProfile]);

  const updateProfile = useCallback(async (patch: Partial<AppProfile>) => {
    const id = owner.current;
    const version = generation.current;
    assertPatch(patch, id);
    const edit = ++editVersion.current;
    if (!id) {
      // Public display settings belong to the device and survive separate guest updates.
      const value = cleanProfile({ ...defaultProfile, ...currentDisplay.current, ...patch }, defaultProfile, "");
      publishDisplay(displayOf(value));
      return;
    }
    const active = () => mounted.current && owner.current === id && generation.current === version;
    if (Object.hasOwn(patch, "display_name")) {
      try {
        const fallback = currentProfile.current?.user_id === id ? currentProfile.current
          : { ...defaultProfile, user_id: id };
        const committed = await persistProfileUpdate(
          id,
          fallback,
          previous => cleanProfile({ ...previous, ...patch }, previous, id),
          (previous, next) => Object.keys(patch).some(key => key !== "display_name"
            && JSON.stringify(previous[key as keyof AppProfile]) !== JSON.stringify(next[key as keyof AppProfile])),
        );
        if (!active()) throw new Error("The signed-in account changed. Try again.");
        if (edit === editVersion.current) publishProfile(committed.record.profile);
        if (committed.queuedCommand) {
          setProfileSyncState(navigator.onLine ? "pending" : "offline");
          scheduleSyncAttempt();
        }
        if (committed.record.dirty) void syncProfile();
        return;
      } catch (error) {
        if (active() && edit === editVersion.current) {
          try {
            const latest = await db.profiles.get(id);
            if (active() && latest?.profile?.user_id === id) publishProfile(cleanProfile(latest.profile, defaultProfile, id));
          } catch { /* Preserve the last readable state if storage itself is unavailable. */ }
        }
        throw error;
      }
    }
    try {
      const { value, dirty } = await db.transaction("rw", db.profiles, async () => {
        if (!active()) throw new Error("The signed-in account changed. Try again.");
        const stored = await db.profiles.get(id);
        const fallback = currentProfile.current?.user_id === id ? currentProfile.current
          : { ...defaultProfile, user_id: id };
        const previous = stored?.profile?.user_id === id ? cleanProfile(stored.profile, fallback, id) : fallback;
        const next = cleanProfile({ ...previous, ...patch }, previous, id);
        if (stored?.profile?.user_id === id && JSON.stringify(previous) === JSON.stringify(next)) {
          return { value: previous, dirty: stored.dirty };
        }
        await db.profiles.put({ ...(stored?.profile?.user_id === id ? stored : {}), id, profile: next, dirty: true });
        return { value: next, dirty: true };
      });
      if (!active()) throw new Error("The signed-in account changed. Try again.");
      if (edit === editVersion.current) publishProfile(value);
      if (!dirty) return;
      setProfileSyncState(navigator.onLine ? "pending" : "offline");
      void syncProfile();
    } catch (error) {
      // If a later concurrent patch failed, still display the earlier committed patch.
      if (active() && edit === editVersion.current) {
        try {
          const latest = await db.profiles.get(id);
          if (active() && latest?.profile?.user_id === id) publishProfile(cleanProfile(latest.profile, defaultProfile, id));
        } catch { /* Preserve the last readable state if storage itself is unavailable. */ }
      }
      throw error;
    }
  }, [publishDisplay, publishProfile, syncProfile]);

  const t = useCallback((en: string, ar: string) => display.language === "ar" ? ar : en, [display.language]);
  // SSR and the first hydration render are identical and contain no locale text.
  // The prepaint script owns only root display attributes; release localized UI
  // after applying the same validated device snapshot, including cached shells.
  if (!displayReady) return <div data-app-loading="true" role="status" aria-label="IronPulse AI" />;
  return <AppContext.Provider value={{ userId, ready, profileReady, profile, language: display.language,
    senior: display.senior_mode, theme: display.theme, profileSyncState,
    t, updateProfile }}>
    <AppShell>{children}</AppShell>
    <PwaRegister />
  </AppContext.Provider>;
}
