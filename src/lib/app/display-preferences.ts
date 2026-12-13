import type { AppProfile } from "./types";

export type DisplayPreferences = Pick<AppProfile, "language" | "theme" | "senior_mode">;

export const displayDefaults: DisplayPreferences = {
  language: "ar",
  theme: "dark",
  senior_mode: false,
};

const themeColors = { dark: "#171a16", light: "#f5f5f0", seniorDark: "#11140f", seniorLight: "#ffffff" };

export function publicPreferences(): DisplayPreferences {
  try {
    const data: unknown = JSON.parse(localStorage.getItem("ironpulse-display") ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return displayDefaults;
    const saved = data as Record<string, unknown>;
    return { language: "ar", theme: saved.theme === "light" ? "light" : "dark", senior_mode: saved.senior_mode === true };
  } catch { return displayDefaults; }
}

export function applyDisplayPreferences(value: DisplayPreferences) {
  const root = document.documentElement;
  root.lang = value.language;
  root.dir = value.language === "ar" ? "rtl" : "ltr";
  root.dataset.theme = value.theme;
  root.dataset.senior = String(value.senior_mode);
  const color = value.senior_mode
    ? value.theme === "dark" ? themeColors.seniorDark : themeColors.seniorLight
    : themeColors[value.theme];
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", color);
}

// Trusted, static code: apply device preferences before the first paint, even
// when storage is unavailable or React has not hydrated the offline shell yet.
export const displayPreferenceScript = `(() => {
  let theme = ${JSON.stringify(displayDefaults.theme)}, senior = false;
  try {
    const saved = JSON.parse(localStorage.getItem("ironpulse-display") || "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      if (saved.theme === "light" || saved.theme === "dark") theme = saved.theme;
      senior = saved.senior_mode === true;
    }
  } catch {}
  const root = document.documentElement;
  root.lang = "ar";
  root.dir = "rtl";
  root.dataset.theme = theme;
  root.dataset.senior = String(senior);
  const colors = ${JSON.stringify(themeColors)};
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = senior ? (theme === "dark" ? colors.seniorDark : colors.seniorLight) : colors[theme];
})();`;
