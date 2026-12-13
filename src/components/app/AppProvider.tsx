"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/browser";
import { db, type WorkoutPlanRecord } from "@/lib/offline/db";
import { setOfflineOwner } from "@/lib/offline/sync";
import { defaultProfile, type AppProfile, type Language } from "@/lib/app/types";
import { AppShell } from "./AppShell";

type DisplayPreferences = Pick<AppProfile, "language" | "theme" | "senior_mode">;
type ProfileSyncState = "idle" | "pending" | "syncing" | "offline" | "error";
interface AppContextValue {
  userId: string | null;
  ready: boolean;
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

const displayDefaults: DisplayPreferences = { language: "en", theme: "light", senior_mode: false };
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const boundedNumber = (value: unknown, min: number, max: number, integer = false): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
const isLanguage = (value: unknown): value is Language => value === "en" || value === "ar";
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
    theme: isTheme(data.theme) ? data.theme : fallback.theme,
    language: isLanguage(data.language) ? data.language : fallback.language,
    onboarding_completed: typeof data.onboarding_completed === "boolean" ? data.onboarding_completed : fallback.onboarding_completed,
  };
}

function displayOf(value: AppProfile): DisplayPreferences {
  return { language: value.language, theme: value.theme, senior_mode: value.senior_mode };
}

function publicPreferences(): DisplayPreferences {
  try {
    const data: unknown = JSON.parse(localStorage.getItem("ironpulse-display") ?? "{}");
    if (!isObject(data)) return displayDefaults;
    return { language: isLanguage(data.language) ? data.language : "en",
      theme: isTheme(data.theme) ? data.theme : "light", senior_mode: data.senior_mode === true };
  } catch { return displayDefaults; }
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
  const [profile, setProfile] = useState<AppProfile | null>(null);
  const [display, setDisplay] = useState<DisplayPreferences>(displayDefaults);
  const [profileSyncState, setProfileSyncState] = useState<ProfileSyncState>("idle");
  const owner = useRef<string | null>(null);
  const currentProfile = useRef<AppProfile | null>(null);
  const currentDisplay = useRef<DisplayPreferences>(displayDefaults);
  const generation = useRef(0);
  const editVersion = useRef(0);
  const syncTask = useRef<Promise<void> | null>(null);
  const syncRequested = useRef(false);
  const mounted = useRef(true);

  const publishDisplay = useCallback((value: DisplayPreferences) => {
    currentDisplay.current = value;
    if (mounted.current) setDisplay(value);
    try { localStorage.setItem("ironpulse-display", JSON.stringify(value)); } catch { /* The in-memory preference remains usable. */ }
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
          const { error } = await client.from("profiles").upsert({
            user_id: id, display_name: snapshot.display_name,
            preferred_language: snapshot.language, high_contrast: snapshot.senior_mode,
            preferences: snapshot,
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
    let disposed = false;
    let identity: string | null | undefined;
    let authEventVersion = 0;
    async function hydrate(user: User | null) {
      const id = user?.id ?? null;
      if (identity === id) { void syncProfile(); return; }
      identity = id;
      const version = ++generation.current;
      const initialEdit = editVersion.current;
      const active = () => !disposed && version === generation.current && owner.current === id;
      owner.current = id;
      setOfflineOwner(id);
      setUserId(id);
      setReady(false);
      setProfile(null);
      setProfileSyncState("idle");
      currentProfile.current = null;
      if (!id || !user) { publishDisplay(publicPreferences()); if (active()) setReady(true); return; }
      const name: unknown = user.user_metadata?.full_name ?? user.user_metadata?.name;
      const fallback: AppProfile = { ...defaultProfile, ...currentDisplay.current, user_id: id,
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
      if (!navigator.onLine) return;
      try {
        const client = createClient();
        const [remote, plans, trackers, logs] = await Promise.all([
          client.from("profiles").select("user_id,preferences,display_name,preferred_language,high_contrast").eq("user_id", id).abortSignal(AbortSignal.timeout(15_000)).maybeSingle(),
          client.from("workout_plans").select("*").eq("user_id", id).eq("status", "active").order("created_at", { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(15_000)),
          client.from("daily_trackers").select("*").eq("user_id", id).order("tracked_on", { ascending: false }).limit(7).abortSignal(AbortSignal.timeout(15_000)),
          client.from("workout_logs").select("*").eq("user_id", id).order("performed_at", { ascending: false }).limit(500).abortSignal(AbortSignal.timeout(15_000)),
        ]);
        if (!active()) return;
        if (!remote.error && remote.data?.user_id === id) {
          const row = remote.data;
          const preferences = isObject(row.preferences) ? row.preferences : {};
          const value = cleanProfile({
            ...preferences,
            display_name: typeof row.display_name === "string" ? row.display_name : base.display_name,
            language: isLanguage(row.preferred_language) ? row.preferred_language : preferences.language,
            senior_mode: typeof row.high_contrast === "boolean" ? row.high_contrast : preferences.senior_mode,
          }, base, id);
          const applied = await db.transaction("rw", db.profiles, async () => {
            const latest = await db.profiles.get(id);
            // The comparison and write share a transaction, so hydration cannot replace
            // an edit committed while any network request was in flight.
            if (!active() || editVersion.current !== initialEdit || latest?.dirty
              || JSON.stringify(latest?.profile) !== baseline) return false;
            await db.profiles.put({ id, profile: value, dirty: false });
            return true;
          });
          if (!active()) return;
          if (applied && editVersion.current === initialEdit) publishProfile(value);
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
      finally { if (active()) void syncProfile(); }
    }
    let unsubscribe: (() => void) | undefined;
    try {
      const client = createClient();
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        const eventVersion = ++authEventVersion;
        const nextOwner = session?.user.id ?? null;
        if (owner.current !== nextOwner) {
          // Invalidate pending local work immediately; only Supabase requests need deferral.
          generation.current++;
          identity = undefined;
          owner.current = nextOwner;
          currentProfile.current = null;
          setOfflineOwner(nextOwner);
          setUserId(nextOwner);
          setProfile(null);
          setReady(false);
        }
        // Run outside Supabase's session lock, dropping superseded auth events.
        window.setTimeout(() => {
          if (!disposed && eventVersion === authEventVersion) void hydrate(session?.user ?? null);
        }, 0);
      });
      unsubscribe = () => data.subscription.unsubscribe();
      const sessionVersion = authEventVersion;
      void client.auth.getSession().then(({ data }) => {
        if (!disposed && sessionVersion === authEventVersion) void hydrate(data.session?.user ?? null);
      }).catch(() => { if (!disposed) setReady(true); });
    } catch { setReady(true); }
    const reconnect = () => { void syncProfile(); };
    const offline = () => { if (owner.current) setProfileSyncState("offline"); };
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", reconnect);
    const retry = window.setInterval(reconnect, 30_000);
    return () => {
      disposed = true; mounted.current = false; generation.current++;
      unsubscribe?.(); window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", offline); window.removeEventListener("focus", reconnect); window.clearInterval(retry);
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
    try {
      const value = await db.transaction("rw", db.profiles, async () => {
        if (!active()) throw new Error("The signed-in account changed. Try again.");
        const stored = await db.profiles.get(id);
        const fallback = currentProfile.current?.user_id === id ? currentProfile.current
          : { ...defaultProfile, ...currentDisplay.current, user_id: id };
        const previous = stored?.profile?.user_id === id ? cleanProfile(stored.profile, fallback, id) : fallback;
        const next = cleanProfile({ ...previous, ...patch }, previous, id);
        await db.profiles.put({ id, profile: next, dirty: true });
        return next;
      });
      if (!active()) throw new Error("The signed-in account changed. Try again.");
      if (edit === editVersion.current) publishProfile(value);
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

  useEffect(() => {
    document.documentElement.lang = display.language;
    document.documentElement.dir = display.language === "ar" ? "rtl" : "ltr";
    document.documentElement.dataset.theme = display.theme;
    document.documentElement.dataset.senior = String(display.senior_mode);
  }, [display]);

  return <AppContext.Provider value={{ userId, ready, profile, language: display.language,
    senior: display.senior_mode, theme: display.theme, profileSyncState,
    t: (en, ar) => display.language === "ar" ? ar : en, updateProfile }}>
    <AppShell>{children}</AppShell>
  </AppContext.Provider>;
}
