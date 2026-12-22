import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { RouteShell } from "@/components/app/RouteShell";
import { displayPreferenceScript } from "@/lib/app/display-preferences";
import "./globals.css";

// A fixed subset keeps the existing typeface and weights in one file per
// weight. Never send search queries or account text to the font provider.
const arabicGlyphs = " ءآأؤإئابةتثجحخدذرزسشصضطظعغـفقكلمنهوىيپچڤگ،؛؟٪٫٬٠١٢٣٤٥٦٧٨٩…—–·"
  + "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  + "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"
  + "\u064B\u064C\u064D\u064E\u064F\u0650\u0651\u0652";
const arabicFont = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap&text="
  + encodeURIComponent(arabicGlyphs);

export const metadata: Metadata = {
  title: "IronPulse AI",
  description: "Your intelligent, offline-first training companion.",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "IronPulse" },
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
};

// Request-time rendering lets middleware apply a fresh CSP nonce to Next scripts.
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: "#171A16",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    // The generic SSR document defaults to Arabic. The prepaint script owns
    // these display-only root attributes; AppProvider gates localized content
    // until it applies the same device snapshot on the client.
    <html lang="ar" dir="rtl" data-theme="dark" data-senior="false" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: displayPreferenceScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href={arabicFont} rel="stylesheet" />
        <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>
        <RouteShell>{children}</RouteShell>
      </body>
    </html>
  );
}
