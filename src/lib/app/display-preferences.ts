import type { AppProfile, Language } from "./types";

export type DisplayPreferences = Pick<AppProfile, "language" | "theme" | "senior_mode">;

export const displayDefaults: DisplayPreferences = {
  language: "ar",
  theme: "dark",
  senior_mode: false,
};

const themeColors = { dark: "#171a16", seniorDark: "#11140f" };

export const isLanguage = (value: unknown): value is Language => value === "ar" || value === "en";

function displayPreferences(value: unknown): DisplayPreferences {
  const saved = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  return {
    language: isLanguage(saved.language) ? saved.language : displayDefaults.language,
    theme: "dark",
    senior_mode: saved.senior_mode === true,
  };
}

export function publicPreferences(): DisplayPreferences {
  try {
    return displayPreferences(JSON.parse(localStorage.getItem("ironpulse-display") ?? "{}"));
  } catch { return displayDefaults; }
}

/** Public/offline appearance contains no account identifiers or profile fields. */
export function savePublicPreferences(value: DisplayPreferences): void {
  try { localStorage.setItem("ironpulse-display", JSON.stringify(displayPreferences(value))); }
  catch { /* The active in-memory preference still works when storage is blocked. */ }
}

export function applyDisplayPreferences(value: DisplayPreferences) {
  const root = document.documentElement;
  root.lang = value.language;
  root.dir = value.language === "ar" ? "rtl" : "ltr";
  root.dataset.theme = "dark";
  root.dataset.senior = String(value.senior_mode);
  const color = value.senior_mode ? themeColors.seniorDark : themeColors.dark;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", color);
}

// Trusted, static code: apply device preferences before the first paint, even
// when storage is unavailable or React has not hydrated the offline shell yet.
export const displayPreferenceScript = `(() => {
  const theme = ${JSON.stringify(displayDefaults.theme)};
  let language = ${JSON.stringify(displayDefaults.language)};
  let senior = false;
  try {
    const saved = JSON.parse(localStorage.getItem("ironpulse-display") || "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      if (saved.language === "ar" || saved.language === "en") language = saved.language;
      senior = saved.senior_mode === true;
    }
  } catch {}
  const root = document.documentElement;
  root.lang = language;
  root.dir = language === "ar" ? "rtl" : "ltr";
  root.dataset.theme = theme;
  root.dataset.senior = String(senior);
  const colors = ${JSON.stringify(themeColors)};
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = senior ? colors.seniorDark : colors.dark;
})();`;
