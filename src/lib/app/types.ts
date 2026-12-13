export type Language = "en" | "ar";
export interface AppProfile {
  user_id: string;
  display_name: string;
  family_role: "adult" | "senior" | "youth";
  age: number;
  height_cm: number;
  weight_kg: number;
  goal: "muscle_gain" | "fat_loss" | "strength" | "general_fitness";
  days_per_week: number;
  injuries: string[];
  medical_notes: string;
  senior_mode: boolean;
  theme: "light" | "dark";
  language: Language;
  onboarding_completed: boolean;
}

export const defaultProfile: AppProfile = {
  user_id: "", display_name: "Athlete", family_role: "adult", age: 28,
  height_cm: 175, weight_kg: 75, goal: "muscle_gain", days_per_week: 3,
  injuries: [], medical_notes: "", senior_mode: false, theme: "light",
  language: "ar", onboarding_completed: false,
};

export interface ProfileRecord {
  id: string;
  profile: AppProfile;
  dirty: boolean;
}

export interface ReadinessRecord {
  id: string;
  owner_user_id: string | null;
  tracked_on: string;
  score: number;
}
